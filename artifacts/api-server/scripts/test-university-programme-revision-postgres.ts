import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { eq } from "drizzle-orm";
import { existingProgrammeRevisionScope, initialPartnerIntakeProgress } from "@workspace/api-zod/university-partner-intake";
import { partnerAudienceDraftKey } from "../src/lib/universityPartnerAudience";
import { partnerIntakeDocumentPrefix, partnerIntakeKey, partnerIntakeProgressKey, programmeCatalogueReceiptKey } from "../src/lib/universityPartnerIntake";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const key of ["ALLOW_LIVE_INTEGRATIONS", "BACKGROUND_JOBS_ENABLED"]) assert.equal(process.env[key], "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");

const { db, pool, usersTable, universitiesTable, programsTable, universityOnboardingTable, catalogOptionsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() as db, current_user as role")).rows[0], { db: "fasos_apply_local", role: "fas_migrator" });
const { createSession } = await import("../src/lib/replitAuth");
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
process.env.ALLOWED_ORIGINS = origin;

try {
  const [user] = await db.insert(usersTable).values({
    email: `programme-review-${randomUUID()}@example.invalid`, role: "super_admin",
    firstName: "Synthetic", lastName: "Reviewer", isActive: true, emailVerified: true,
  }).returning();
  const csrf = randomUUID();
  const session = await createSession({ access_token: "synthetic", user: { ...user, replitId: `test-${user.id}`, language: "en" } }, user.id);
  const [school] = await db.insert(universitiesTable).values({ name: "Synthetic programme review", country: "Türkiye" }).returning();
  const [existing] = await db.insert(programsTable).values({
    universityId: school.id, name: "Original Programme", degree: "Bachelor", tuitionFee: 2900, currency: "EUR", isActive: false,
  }).returning();
  for (const [category, value] of [["degree", "Bachelor"], ["language", "English"], ["currency", "EUR"]]) {
    const options = await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category, category));
    if (!options.some(option => option.value === value && option.isActive)) await db.insert(catalogOptionsTable).values({ category, value });
  }

  const docId = randomUUID();
  const revisedId = docId + ":0:2";
  const newId = docId + ":0:3";
  const partnerEntry = { source: "partner-intake", actor: "partner" as const, actorId: null, baseline: null };
  const staffEntry = { source: "staff-test", actor: "staff" as const, actorId: user.id, baseline: null };
  const [onboarding] = await db.insert(universityOnboardingTable).values({ universityId: school.id, academicYear: 2026, entries: {
    [partnerIntakeKey]: { ...partnerEntry, value: "{}" },
    [partnerIntakeProgressKey]: { ...partnerEntry, value: JSON.stringify(initialPartnerIntakeProgress) },
    [partnerIntakeDocumentPrefix + docId]: { ...partnerEntry, source: "partner-intake:admissions", value: "synthetic",
      document: { key: "synthetic.pdf", name: "synthetic.pdf", bytes: 20, type: "application/pdf" },
      baseline: JSON.stringify({ state: "read", findings: [], programs: [
        { id: revisedId, values: { name: existing.name, degree: "Bachelor", tuitionFee: "2900", currency: "EUR" }, issues: [] },
        { id: newId, values: { name: "New Programme", degree: "Bachelor", language: "English", tuitionFee: "3800", currency: "EUR" }, issues: [] },
      ] }) },
    [programmeCatalogueReceiptKey]: { ...staffEntry, value: JSON.stringify({ [revisedId]: existing.id }) },
    [partnerAudienceDraftKey]: { ...staffEntry, value: JSON.stringify({ en: {
      student: { process: ["Submit the synthetic application."] }, agent: {}, needsConfirmation: [],
    } }) },
  } }).returning();
  const path = `/api/universities/${school.id}/onboarding/2026`;
  async function request(operation: string, body?: object, status = 204) {
    const response = await fetch(origin + path + operation, {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, Cookie: `sid=${session}; csrf_token=${csrf}`, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(response.status, status, `${operation}: ${response.status === status ? "" : await response.text()}`);
    return response;
  }
  const read = () => request("", undefined, 200).then(response => response.json());
  const records = () => db.select().from(programsTable).where(eq(programsTable.universityId, school.id));
  const proposalIds = [revisedId, newId];
  await request("/partner-intake/catalog-review", {
    revision: (await read()).revision, action: "programme", id: revisedId,
    values: { name: "Revised Programme", degree: "Bachelor", language: "English", duration: "1 year", intakes: "", tuitionFee: "3100", currency: "EUR" },
  });
  const draft = await read();
  assert.equal(draft.programmeCatalogue.rows[revisedId].programId, existing.id);
  assert.ok(draft.programmeCatalogue.rows[revisedId].changes.some((change: { field: string }) => change.field === "language"));
  assert.deepEqual(draft.programmeCatalogue.suggestedIds, [revisedId]);
  assert.deepEqual(draft.programmeCatalogue.existingProgrammeIds, [revisedId]);
  assert.deepEqual((await records()).map(row => row.name), ["Original Programme"]);
  await request("/partner-intake/approve", { revision: draft.revision, proposalIds }, 409);
  await request("/partner-intake/programme-catalogue", { revision: draft.revision, action: "publish" }, 404);
  const scoped = { scope: existingProgrammeRevisionScope };
  await request("/partner-intake/publish", { ...scoped, revision: draft.revision }, 409);
  await request("/partner-intake/approve", { ...scoped, revision: draft.revision, proposalIds }, 409);
  await request("/partner-intake/approve", { ...scoped, revision: draft.revision, proposalIds: [revisedId] });
  const approvedRevision = await read();
  assert.deepEqual(approvedRevision.programmeCatalogue.approval, { proposalIds: [revisedId], current: true });
  assert.equal(approvedRevision.partnerIntake.submittedAt, null);
  assert.deepEqual((await records()).map(row => [row.id, row.language, row.duration, row.tuitionFee]), [[existing.id, null, null, 2900]]);
  await request("/partner-intake/publish", { revision: approvedRevision.revision, locale: "en" }, 409);
  await request("/partner-intake/publish", { ...scoped, revision: approvedRevision.revision });
  const savedRevision = await read();
  assert.equal(savedRevision.programmeCatalogue.approval, undefined);
  assert.equal(savedRevision.partnerIntake.submittedAt, null);
  assert.equal(savedRevision.publishedAt, null);
  assert.deepEqual((await records()).map(row => [row.id, row.language, row.duration, row.tuitionFee]), [[existing.id, "English", "1 year", 3100]]);
  const [unchangedUniversity] = await db.select().from(universitiesTable).where(eq(universitiesTable.id, school.id));
  assert.equal(unchangedUniversity.admissionProcess, null);
  await request("/partner-intake/catalog-review", {
    revision: savedRevision.revision, action: "programme", id: revisedId,
    values: { name: "Revised Programme", degree: "Bachelor", language: "English", intakes: "", tuitionFee: "3200", currency: "EUR" },
  });

  await db.update(universityOnboardingTable).set({ submittedAt: new Date() }).where(eq(universityOnboardingTable.id, onboarding.id));
  await request("/partner-intake/publish", { revision: (await read()).revision, locale: "en" }, 409);
  await request("/partner-intake/approve", { revision: (await read()).revision, proposalIds });
  const approved = await read();
  assert.deepEqual(approved.programmeCatalogue.approval, { proposalIds, current: true });
  assert.deepEqual((await records()).map(row => row.tuitionFee), [3100]);

  await db.update(programsTable).set({ tuitionFee: 2950 }).where(eq(programsTable.id, existing.id));
  await request("/partner-intake/publish", { revision: approved.revision, locale: "en" }, 409);
  assert.deepEqual((await records()).map(row => row.tuitionFee), [2950]);
  await request("/partner-intake/programme-revision", { revision: (await read()).revision });
  await request("/partner-intake/approve", { revision: (await read()).revision, proposalIds });
  await request("/partner-intake/publish", { revision: (await read()).revision, locale: "en" });
  const saved = await records();
  assert.equal(saved.length, 2);
  const revised = saved.find(row => row.id === existing.id);
  assert.deepEqual([revised?.name, revised?.tuitionFee, revised?.language, revised?.isActive],
    ["Revised Programme", 3200, "English", false]);
  assert.equal(saved.find(row => row.name === "New Programme")?.tuitionFee, 3800);
  assert.equal((await read()).programmeCatalogue.rows[revisedId].status, "saved");
  console.log("PASS: scoped approval preserves the catalogue and the university draft; only publication updates the existing programme; normal package review still rejects stale approvals and can create programmes");
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
}
