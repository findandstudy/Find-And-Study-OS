import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { fixtureSession } from "./privileged-write-fixture";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");

test("website translation leases, direct reviewers and atomic publication", async t => {
  const { pool, db, auditLogsTable, settingsTable, usersTable, branchesTable, countriesTable, websitePagesTable: pages,
    websitePageBlocksTable: blocks, websiteTranslationJobsTable: jobs } = await import("@workspace/db");
  assert.deepEqual((await pool.query("SELECT current_database() n, current_user u, inet_server_port() p")).rows[0],
    { n: "fasos_apply_local", u: "fas_migrator", p: 5433 });
  const { publicationReceipt } = await import("../src/lib/websiteTranslationAuthority");
  const { claimWebsiteTranslation, processWebsiteTranslation, enqueueWebsiteTranslations, reserveDirectWebsiteBudget } = await import("../src/lib/websiteTranslationQueue");
  const { detailContentSlug, readDetailContentDraft, publishDetailContentDraft } = await import("../src/lib/websiteDetailContent");
  const { parseDetailContent } = await import("../src/lib/websiteDetailContentContract");
  const run = randomUUID();
  const [branch] = await db.insert(branchesTable).values({ name: "TEST " + run }).returning();
  const [author, reviewer] = await db.insert(usersTable).values(["author","reviewer"].map(label => ({
    email: label + run + "@example.invalid", role: "admin", branchId: branch.id, isActive: true, emailVerified: true,
  }))).returning();
  const worker = "isolated-" + run;
  async function draft() {
    const [country] = await db.insert(countriesTable).values({ name: "TEST " + randomUUID(), code: randomUUID() }).returning();
    const value = parseDetailContent({ version: 1, kind: "destination", entityId: country.id, locale: "tr",
      sections: [{ key: "faq", title: "Test", reviewedOn: "2026-09-01",
        sources: [{ label: "Institution", url: "https://example.org/info" }], questions: [{ question: "When?", answer: "Test answer." }] }] });
    assert.ok(value);
    const [page] = await db.insert(pages).values({ slug: detailContentSlug("destination", country.id, "tr"),
      template: "detail-content:destination", locale: "tr", title: "Test", status: "draft", createdBy: author.id, updatedBy: author.id }).returning();
    await db.insert(blocks).values({ pageId: page.id, blockType: "detail_content", content: value, sortOrder: 0 });
    // Bind the same persisted snapshot the reviewer sees. jsonb may
    // re-order keys when storing the editor input.
    const review = await readDetailContentDraft("destination", country.id, "tr");
    assert.equal(review.pageId, page.id);
    assert.ok(review.digest);
    return { country, page, digest: review.digest };
  }
  async function queued(proof: "both" | "approve" | "publish" = "both", publisher = reviewer.id) {
    const info = await draft();
    const [row] = await db.insert(jobs).values({ batchId: randomUUID(), kind: "destination", entityId: info.country.id,
      locale: "tr", status: "publish_queued", createdBy: author.id, reviewedBy: reviewer.id, reviewedAt: new Date(),
      generatedPageId: info.page.id, generatedDigest: info.digest }).returning();
    if (proof !== "publish") await db.insert(auditLogsTable).values(publicationReceipt(row, "approve", reviewer.id));
    if (proof !== "approve") await db.insert(auditLogsTable).values(publicationReceipt(row, "publish", publisher));
    const claim = await claimWebsiteTranslation(worker);
    assert.ok(claim);
    assert.equal(claim.id, row.id);
    return { ...info, claim };
  }
  async function outcome(pageId: number, jobId: number) {
    return (await pool.query(`SELECT p.status AS page,j.status AS job,
      (SELECT count(*)::int FROM website_page_versions WHERE page_id=$1) AS versions,
      (SELECT count(*)::int FROM audit_logs WHERE resource_id=$1 AND action='website_detail_published') AS receipts
      FROM website_pages p JOIN website_translation_jobs j ON j.id=$2 WHERE p.id=$1`, [pageId, jobId])).rows[0];
  }
  const held = { page: "draft", job: "review_required", versions: 0, receipts: 0 };
  const live = { page: "published", job: "published", versions: 1, receipts: 1 };
  try {
    await t.test("legacy schedules and drafts without an admin receipt remain paused", async () => {
      const { readWebsiteAiSettings, parseWebsiteAiSettings } = await import("../src/lib/websiteAiContentPolicy");
      assert.equal(readWebsiteAiSettings({ aiContentTranslation: { automaticTranslationEnabled: true } }).automaticTranslationEnabled, false);
      assert.equal(parseWebsiteAiSettings({ automaticTranslationEnabled: true }), null);
      const { country } = await draft();
      const input = { kind: "destination" as const, entityIds: [country.id], locales: ["tr"], actorId: author.id };
      await assert.rejects(enqueueWebsiteTranslations(input as any));
      const [old] = await db.insert(jobs).values({ batchId: randomUUID(), kind: input.kind, entityId: country.id,
        locale: "tr", createdBy: author.id }).returning();
      assert.equal(await claimWebsiteTranslation(worker), null);
      const [saved] = await db.select().from(jobs).where(eq(jobs.id, old.id));
      assert.equal(saved.status, "queued");
      assert.equal(saved.attempts, 0);
    });
    await t.test("only the exact draft requested in a direct administrator session can run", async () => {
      const { lockTranslationLease } = await import("../src/lib/websiteTranslationAuthority");
      const { country } = await draft();
      const own = await fixtureSession(author);
      const request = { user: author, cookies: own.cookies, headers: {} } as any;
      const input = { request, kind: "destination" as const, entityIds: [country.id], locales: ["tr"], actorId: author.id };
      try {
        await assert.rejects(enqueueWebsiteTranslations({ ...input, actorId: reviewer.id }));
        const batch = await enqueueWebsiteTranslations(input);
        assert.equal(batch.queued, 1);
        const claim = await claimWebsiteTranslation(worker);
        assert.ok(claim && claim.phase === "translate" && claim.entityId === country.id);
        await db.transaction(tx => lockTranslationLease(tx, claim));
        await db.update(jobs).set({ batchId: randomUUID() }).where(eq(jobs.id, claim.id));
        await assert.rejects(db.transaction(tx => lockTranslationLease(tx, claim)), /TRANSLATION_LEASE_LOST/);
        const [changed] = await db.select().from(jobs).where(eq(jobs.id, claim.id));
        await assert.rejects(db.transaction(tx => lockTranslationLease(tx, { ...claim, batchId: changed.batchId })), /MANUAL_REQUEST_REQUIRED/);
      } finally {
        await db.update(jobs).set({ status: "cancelled", workerId: null, leasedAt: null, leaseExpiresAt: null }).where(eq(jobs.entityId, country.id));
        await own.close();
      }
    });
    for (const one of ["approve", "publish"] as const) {
      await t.test("a " + one + " receipt alone cannot publish", async () => {
        const { page, claim } = await queued(one);
        await processWebsiteTranslation(claim,worker);
        assert.deepEqual(await outcome(page.id,claim.id),held);
      });
    }
    await t.test("a removed publisher cannot use a still-active reviewer's approval", async () => {
      const { page, claim } = await queued("both", author.id);
      await db.update(usersTable).set({ isActive:false }).where(eq(usersTable.id, author.id));
      try {
        await processWebsiteTranslation(claim, worker);
        assert.deepEqual(await outcome(page.id, claim.id), held);
      } finally { await db.update(usersTable).set({ isActive:true }).where(eq(usersTable.id, author.id)); }
    });
    for (const change of ["suspended", "demoted", "archived branch", "changed content", "wrong entity", "review removed"]) {
      await t.test(change + " cannot publish", async () => {
        const { page, claim } = await queued();
        try {
          if (change === "suspended") await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id,reviewer.id));
          if (change === "demoted") await db.update(usersTable).set({ role: "staff" }).where(eq(usersTable.id,reviewer.id));
          if (change === "archived branch") await db.update(branchesTable).set({ archivedAt: new Date() }).where(eq(branchesTable.id,branch.id));
          if (change === "changed content") await db.update(pages).set({ updatedAt: new Date(page.updatedAt.getTime() + 60000) }).where(eq(pages.id, page.id));
          if (change === "wrong entity") {
            const other = await draft();
            await db.update(jobs).set({ generatedPageId: other.page.id, generatedDigest: other.digest }).where(eq(jobs.id,claim.id));
            claim.generatedPageId = other.page.id;
            claim.generatedDigest = other.digest;
          }
          if (change === "review removed") await db.update(jobs).set({ reviewedAt: null }).where(eq(jobs.id,claim.id));
          await processWebsiteTranslation(claim, worker);
          assert.deepEqual(await outcome(claim.generatedPageId!, claim.id), held);
        } finally {
          await db.update(usersTable).set({ role: "admin", isActive: true }).where(eq(usersTable.id,reviewer.id));
          await db.update(branchesTable).set({ archivedAt: null }).where(eq(branchesTable.id,branch.id));
        }
      });
    }
    await t.test("same worker cannot finish an expired or superseded lease", async () => {
      const { page, claim } = await queued();
      await db.update(jobs).set({leaseExpiresAt: new Date(Date.now()-1000)}).where(eq(jobs.id,claim.id));
      await processWebsiteTranslation(claim, worker);
      const retry = await claimWebsiteTranslation(worker);
      assert.ok(retry);
      assert.equal(retry.id,claim.id);
      assert.notEqual(retry.generation,claim.generation);
      await processWebsiteTranslation(claim,worker);
      assert.deepEqual(await outcome(page.id,claim.id),{ ...held, job:"publishing" });
      await processWebsiteTranslation(retry,worker);
      await processWebsiteTranslation(retry,worker);
      assert.deepEqual(await outcome(page.id,claim.id),live);
    });
    await t.test("a failed audit cannot leave a live page or partial version", async () => {
      const { page, claim } = await queued();
      await pool.query(`CREATE FUNCTION fail_test_translation_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.action='website_detail_published' THEN RAISE EXCEPTION 'test only'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_translation_receipt BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_test_translation_receipt()`);
      try {
        await processWebsiteTranslation(claim,worker);
        assert.deepEqual(await outcome(page.id,claim.id),held);
      } finally {
        await pool.query("DROP TRIGGER test_translation_receipt ON audit_logs; DROP FUNCTION fail_test_translation_receipt()");
      }
    });
    await t.test("direct publication enforces session, separate reviewer and exact version", async () => {
      const { page, digest } = await draft();
      const own = await fixtureSession(author);
      const other = await fixtureSession(reviewer);
      const request = (actor: typeof reviewer, auth: typeof own) =>
        ({ user: actor, cookies: auth.cookies, headers: {} }) as any;
      try {
        await assert.rejects(publishDetailContentDraft(page.id,digest,author.id,{ request:request(author,own) }), /REVIEWER_REQUIRED/);
        await assert.rejects(publishDetailContentDraft(page.id,digest,reviewer.id,{ request:request(reviewer,own) }));
        await assert.rejects(publishDetailContentDraft(page.id,"0".repeat(64),reviewer.id,{request:request(reviewer,other)}), /CONFLICT/);
        const approved = await publishDetailContentDraft(page.id,digest,reviewer.id,{request:request(reviewer,other)});
        assert.equal(approved.locale,"tr");
      } finally { await own.close(); await other.close(); }
    });
    await t.test("concurrent requests cannot reserve the same remaining allowance", async () => {
      const { readWebsiteAiSettings } = await import("../src/lib/websiteAiContentPolicy");
      const [row] = await db.select({ flags: settingsTable.featureFlags }).from(settingsTable).limit(1);
      const policy = readWebsiteAiSettings(row?.flags);
      const own = await fixtureSession(author);
      const req = { user: author, cookies: own.cookies, headers: {} } as any;
      const cost = { requests: 1, estimatedTokens: Math.floor(policy.dailyEstimatedTokenLimit * 0.6) };
      try {
        await assert.rejects(reserveDirectWebsiteBudget(req, { ...policy, enabled:false }, "translate", cost));
        const results = await Promise.allSettled([reserveDirectWebsiteBudget(req, policy, "translate", cost),
          reserveDirectWebsiteBudget(req, policy, "reapply", cost)]);
        assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
        const rejected = results.find(x => x.status === "rejected");
        assert.ok(rejected?.status === "rejected" && rejected.reason.message === "BUDGET_EXCEEDED");
      } finally { await own.close(); }
      await assert.rejects(reserveDirectWebsiteBudget(req, policy, "translate", { requests: 1, estimatedTokens: 1 }));
    });
  } finally { await pool.end(); }
});
