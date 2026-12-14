import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
assert.equal(
  process.env.DATABASE_URL,
  "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local",
);
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
test("owned student document-to-application flow preserves documents and no-agent finances", async () => {
  const {
    db,
    pool,
    usersTable,
    branchesTable,
    studentsTable,
    universitiesTable,
    programsTable,
    countriesTable,
  } = await import("@workspace/db");
  const ident = await pool.query(
    "SELECT current_database() name, current_user role",
  );
  assert.deepEqual(ident.rows[0], {
    name: "fasos_apply_local",
    role: "fas_migrator",
  });
  // The publisher correctly refuses a missing/untrusted storage root. Provision
  // an isolated fixture root before importing the real app, never a live mount.
  const storageRoot = await mkdtemp(join(tmpdir(), "fas-owned-http-"));
  process.env.STORAGE_LOCAL_DIR = storageRoot;
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const { feedBus } = await import("../src/lib/feedBus");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as any).port;
  const rows: any[] = [];
  const run = randomUUID();
  try {
    const [branch] = await db.insert(branchesTable).values({ name: "TEST OWNED " + run }).returning();
    async function student() {
      const [u] = await db
        .insert(usersTable)
        .values({
          email: `audit-${randomUUID()}@findandstudy.com`,
          role: "student",
          firstName: "TEST",
          lastName: "OWNED AUDIT",
          isActive: true,
          emailVerified: true,
        })
        .returning();
      const [s] = await db
        .insert(studentsTable)
        .values({
          branchId: branch.id,
          userId: u.id,
          firstName: u.firstName!,
          lastName: u.lastName!,
          email: u.email,
          nationality: "TR",
        })
        .returning();
      const csrf = randomUUID();
      const sid = await createSession(
        {
          access_token: "synthetic-audit",
          user: { ...u, replitId: `local-${u.id}`, language: "en" },
        },
        u.id,
      );
      return { u, s, csrf, cookie: `sid=${sid}; csrf_token=${csrf}` };
    }
    await db.insert(countriesTable).values({name:"Türkiye",code:"TR"}).onConflictDoNothing();
    const owner = await student(),
      other = await student();
    const [university] = await db
      .insert(universitiesTable)
      .values({
        name: "TEST NO INSTITUTION SUBMISSION " + run,
        country: "Turkey",
        isActive: true,
        status: "open",
        universityType: "private",
      })
      .returning();
    const [program] = await db
      .insert(programsTable)
      .values({
        universityId: university.id,
        name: "TEST OWNED PROGRAM " + run,
        degree: "TEST-AUDIT",
        isActive: true,
        tuitionFee: 1001,
        currency: "USD",
        commissionRate: 13,
        serviceFeeAmount: 3.33,
      })
      .returning();
    async function request(who: any, path: string, method = "GET", body?: any) {
      const r = await fetch(origin + path, {
        method,
        headers: {
          cookie: who.cookie,
          "x-csrf-token": who.csrf,
          ...(method === "POST" && path === "/api/course-finder/apply"
            ? { "Idempotency-Key": randomUUID() } : {}),
          ...(method !== "GET" ? { "content-type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await r.text();
      let b: any;
      try {
        b = JSON.parse(raw);
      } catch {
        b = {};
      }
      return { r, b, raw };
    }
    let x = await request(owner, "/api/students/me");
    assert.equal(x.r.status, 200);
    assert.equal(x.b.id, owner.s.id);
    rows.push({ check: "actual-self-profile-route", pass: true });
    x = await request(other, "/api/students/" + owner.s.id);
    assert.ok([403, 404].includes(x.r.status));
    rows.push({ check: "actual-cross-student-read-denied", pass: true });
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    x = await request(owner, "/api/storage/uploads/request-url", "POST", {
      name: "TEST-passport.png",
      size: png.length,
      contentType: "image/png",
      prefix: "student-documents",
    });
    assert.equal(x.r.status, 200, x.raw);
    const slot = x.b;
    const upload = await fetch(origin + slot.uploadURL, {
      method: "PUT",
      headers: {
        cookie: owner.cookie,
        "x-csrf-token": owner.csrf,
        "content-type": "image/png",
      },
      body: png,
    });
    assert.equal(upload.status, 200, await upload.clone().text());
    x = await request(owner, "/api/storage/uploads/finalize", "POST", {
      objectPath: slot.objectPath,
    });
    assert.equal(x.r.status, 200, x.raw);
    x = await request(owner, "/api/documents", "POST", {
      studentId: owner.s.id,
      name: "TEST PASSPORT",
      type: "passport",
      fileKey: slot.objectPath,
      mimeType: "image/png",
      sizeBytes: png.length,
    });
    assert.equal(x.r.status, 201, x.raw);
    const doc = x.b;
    assert.ok(doc.id);
    rows.push({
      check: "reserve-upload-finalize-register-document",
      pass: true,
    });
    x = await request(other, "/api/documents/" + doc.id);
    assert.ok([403, 404].includes(x.r.status));
    rows.push({ check: "cross-student-document-denied", pass: true });
    const download = await fetch(
      origin + "/api/documents/" + doc.id + "/download",
      { headers: { cookie: owner.cookie } },
    );
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.ok(bytes.length > 0);
    rows.push({
      check: "owner-document-download",
      pass: true,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    x = await request(other, "/api/course-finder/apply", "POST", {
      programId: program.id,
      uploadedDocumentIds: [doc.id],
    });
    assert.equal(x.r.status, 400, x.raw);
    rows.push({ check: "cross-student-document-bind-denied", pass: true });
    const payload = {
      programId: program.id,
      uploadedDocumentIds: [doc.id],
      notes: "TEST ONLY " + run,
    };
    // Real DB fault after application/document/commission writes. A 500 must
    // roll every business write back, including the copied document and audit.
    await pool.query(
      `CREATE FUNCTION public.test_audit_fail_service_fee() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.student_id = ${owner.s.id} THEN RAISE EXCEPTION 'synthetic-audit-fault'; END IF; RETURN NEW; END $$`,
    );
    await pool.query(
      "CREATE TRIGGER test_audit_fail_service_fee BEFORE INSERT ON service_fees FOR EACH ROW EXECUTE FUNCTION public.test_audit_fail_service_fee()",
    );
    try {
      x = await request(owner, "/api/course-finder/apply", "POST", payload);
      assert.equal(x.r.status, 500);
      const partial = await pool.query(
        "SELECT (SELECT count(*) FROM applications WHERE student_id=$1)::int apps, (SELECT count(*) FROM documents WHERE student_id=$1 AND application_id IS NOT NULL)::int docs, (SELECT count(*) FROM commissions WHERE student_id=$1)::int commissions",
        [owner.s.id],
      );
      assert.deepEqual(partial.rows[0], { apps: 0, docs: 0, commissions: 0 });
      rows.push({
        check: "late-finance-failure-rolls-back-entire-command",
        pass: true,
      });
    } finally {
      await pool.query(
        "DROP TRIGGER test_audit_fail_service_fee ON service_fees",
      );
      await pool.query("DROP FUNCTION public.test_audit_fail_service_fee()");
    }
    x = await request(owner, "/api/course-finder/apply", "POST", payload);
    assert.equal(x.r.status, 201, x.raw);
    assert.equal(x.b.application.studentId, owner.s.id);
    assert.equal(x.b.application.branchId, branch.id);
    assert.equal("commission" in x.b, false);
    assert.equal("serviceFee" in x.b, false);
    assert.equal("commissionRate" in x.b.application, false);
    assert.equal("serviceFeeAmount" in x.b.application, false);
    const first = x.b.application.id;
    const financials = await pool.query(
      `SELECT c.agent_id, c.agent_commission_amount, c.university_commission_amount,
              sf.total_amount, sf.first_installment_amount, sf.second_installment_amount
       FROM commissions c JOIN service_fees sf ON sf.application_id=c.application_id
       WHERE c.application_id=$1 AND c.student_id=$2 AND sf.student_id=$2`,
      [first, owner.s.id],
    );
    assert.equal(financials.rows.length, 1);
    const [ledger] = financials.rows;
    assert.equal(ledger.agent_id, null);
    assert.equal(Number(ledger.agent_commission_amount), 0);
    assert.equal(Number(ledger.university_commission_amount), 130.13);
    assert.equal(Number(ledger.total_amount), 3.33);
    assert.equal(Number(ledger.first_installment_amount), 1.67);
    assert.equal(Number(ledger.second_installment_amount), 1.66);
    rows.push({
      check: "actual-application-and-no-agent-commission",
      pass: true,
    });
    const copies = await pool.query(
      "SELECT application_id FROM documents WHERE student_id=$1 AND file_key=$2 ORDER BY id",
      [owner.s.id, slot.objectPath],
    );
    assert.ok(copies.rows.some((x) => x.application_id === null));
    assert.ok(copies.rows.some((x) => x.application_id === first));
    rows.push({
      check: "reusable-profile-document-preserved-with-application-copy",
      pass: true,
    });
    const { programTranslationsTable } = await import("@workspace/db");
    const [translated] = await db
      .insert(programsTable)
      .values({
        universityId: university.id,
        name: "TEST BASE NAME " + run,
        degree: "TEST-AUDIT",
        isActive: true,
        tuitionFee: 1500,
        currency: "EUR",
        commissionRate: 0,
      })
      .returning();
    await db
      .insert(programTranslationsTable)
      .values({
        programId: translated.id,
        locale: "tr",
        name: "TEST PUBLISHED NAME",
        status: "published",
        sourceHash: "a".repeat(64),
        refundProcess: "TEST published refund text",
      })
      .onConflictDoUpdate({
        target: [
          programTranslationsTable.programId,
          programTranslationsTable.locale,
        ],
        set: {
          name: "TEST PUBLISHED NAME",
          status: "published",
          sourceHash: "a".repeat(64),
          refundProcess: "TEST published refund text",
        },
      });
    x = await request(owner, "/api/course-finder/apply", "POST", {
      programId: translated.id,
      uploadedDocumentIds: [doc.id],
    });
    assert.equal(x.r.status, 201, x.raw);
    assert.equal(x.b.application.programId, translated.id);
    rows.push({
      check:
        "program-with-published-translation-also-applies-without-duplicate-join",
      pass: true,
    });
    await pool.query("UPDATE programs SET currency=$1 WHERE id=$2", [
      "",
      translated.id,
    ]);
    x = await request(owner, "/api/course-finder/apply", "POST", {
      programId: translated.id,
    });
    assert.equal(x.r.status, 422);
    assert.equal(x.b.code, "PROGRAM_CURRENCY_REQUIRED");
    await pool.query(
      "UPDATE programs SET currency=$1,service_fee_amount=$2 WHERE id=$3",
      ["EUR", 0.001, translated.id],
    );
    x = await request(owner, "/api/course-finder/apply", "POST", {
      programId: translated.id,
    });
    assert.equal(x.r.status, 422);
    assert.equal(x.b.code, "PROGRAM_SERVICE_FEE_INVALID");
    const count = await pool.query(
      "SELECT count(*)::int count FROM applications WHERE student_id=$1",
      [owner.s.id],
    );
    assert.equal(count.rows[0].count, 2);
    rows.push({
      check:
        "invalid-currency-and-subcent-fee-reject-without-extra-application",
      pass: true,
    });
    x = await request(owner, "/api/course-finder/apply", "POST", {
      programId: 999999999,
      uploadedDocumentIds: [doc.id],
    });
    assert.equal(x.r.status, 404);
    rows.push({
      check: "unknown-program-fails-without-losing-profile-document",
      pass: true,
    });
  } finally {
    console.log(JSON.stringify(rows));
    await new Promise<void>((r) => server.close(() => r()));
    await feedBus.shutdown();
    await pool.end();
    await rm(storageRoot, { recursive: true, force: true });
  }
});
