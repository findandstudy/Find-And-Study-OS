import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { once } from "node:events";
import { and, eq, inArray } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import XLSX from "xlsx";
import { initialPartnerIntakeProgress, partnerIntakeFields } from "@workspace/api-zod/university-partner-intake";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
import { GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { evaluateProgramEligibility } from "../src/lib/programEligibility";
import { assessStudentApplicationEligibility, readEligibilityCatalogs, readProgramEligibilityCandidate } from "../src/lib/applicationEligibilityRepository";
import { ObjectStorageService } from "../src/lib/objectStorage";
import { isStagingOnboardingDocumentAiEnabled, onboardingAiSuggestion, onboardingSetupSuggestions, type Field } from "../src/lib/universityOnboarding";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const [key, expected] of Object.entries({ ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false" })) {
  assert.equal(process.env[key], expected);
}

const { db, pool, branchesTable, adminMfaCredentialsTable, usersTable, studentsTable, documentsTable, programsTable, universitiesTable, universityOnboardingTable, universityApplicationPeriodsTable, auditLogsTable, countriesTable, catalogOptionsTable, universityContractsTable, aiExtractorsTable, integrationsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() as db, current_user as role, inet_server_port() as port")).rows[0], { db: "fasos_apply_local", role: "fas_migrator", port: 5433 });
const { createSession } = await import("../src/lib/replitAuth");
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
process.env.ALLOWED_ORIGINS = origin;
const publicPath = "/api/public/university-onboarding";
const tag = randomUUID();
const fixtureIp = `198.18.${parseInt(tag.slice(0, 2), 16)}.${parseInt(tag.slice(2, 4), 16)}`;

const [branch] = await db.insert(branchesTable).values({ name: "Onboarding " + tag }).returning();
const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 5);
async function actor(role: "super_admin" | "staff" | "student") {
  const [user] = await db.insert(usersTable).values({ branchId: branch.id, passwordHash, email: `test-onboarding-${randomUUID()}@example.invalid`, role, firstName: "Synthetic", lastName: "Onboarding", isActive: true, emailVerified: true }).returning();
  return sessionFor(user);
}

async function sessionFor(user: typeof usersTable.$inferSelect) {
  // The separate MFA suite exercises enrollment. This fixture represents its
  // completed, account-specific factor on the isolated test database only.
  let adminMfaVersion: string | undefined;
  if (user.role === "super_admin" && process.env.UNIVERSITY_ONBOARDING_AI_ENABLED === "true") {
    adminMfaVersion = randomUUID();
    await db.insert(adminMfaCredentialsTable).values({ userId: user.id, version: adminMfaVersion,
      secretEncrypted: "synthetic-unused", lastTotpCounter: 1, recoveryHashes: [] });
  }
  const csrf = randomUUID();
  const sid = await createSession({ adminMfaVersion, access_token: "synthetic", user: { ...user, replitId: `test-${user.id}`, language: "en" } }, user.id);
  return { id: user.id, cookie: `sid=${sid}; csrf_token=${csrf}`, csrf };
}

type Session = Awaited<ReturnType<typeof actor>>;
async function send(path: string, method = "GET", body?: unknown, security: { session?: Session; token?: string } = {}) {
  const headers = new Headers({ Origin: origin, "X-Forwarded-For": fixtureIp });
  if (security.session) {
    headers.set("Cookie", security.session.cookie);
    headers.set("X-CSRF-Token", security.session.csrf);
  }
  if (security.token) headers.set("X-University-Onboarding-Token", security.token);
  if (body) headers.set("Content-Type", "application/json");
  return fetch(origin + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

const checks: string[] = [];
async function expect(response: Response, status: number, label: string) {
  if (response.status !== status) {
    const error = await response.clone().json().catch(() => undefined);
    const code = typeof error?.code === "string" && /^[A-Z_]{1,80}$/.test(error.code) ? error.code : "unknown error";
    assert.equal(response.status, status, label + " (" + code + ")");
  }
  checks.push(label);
  return response;
}

try {
  const catalogueFixtures = [
    { category: "degree", value: "Bachelor" },
    { category: "degree", value: "Master" },
    { category: "language", value: "English" },
    { category: "fee_type", value: "per year" },
    { category: "currency", value: "EUR" },
    { category: "intake", value: "Autumn 2030" },
  ];
  const activeChoices = await db.select({ category: catalogOptionsTable.category, value: catalogOptionsTable.value })
    .from(catalogOptionsTable).where(and(eq(catalogOptionsTable.isActive, true),
      inArray(catalogOptionsTable.category, [...new Set(catalogueFixtures.map(option => option.category))])));
  const missingChoices = catalogueFixtures.filter(option =>
    !activeChoices.some(choice => choice.category === option.category && choice.value === option.value));
  if (missingChoices.length) await db.insert(catalogOptionsTable).values(missingChoices);

  let admin = await actor("super_admin");
  const staff = await actor("staff");
  const outsider = await actor("staff");
  const [university] = await db.insert(universitiesTable).values({ name: `Synthetic ${tag}`, country: "Türkiye", assignedStaffIds: [staff.id] }).returning();
  const [other] = await db.insert(universitiesTable).values({ name: `Other ${tag}`, country: "Türkiye" }).returning();
  const [program] = await db.insert(programsTable).values({ universityId: university.id, name: "Synthetic Program", currency: "EUR", tuitionFee: 5000, commissionRate: 8 }).returning();
  const [unrelated] = await db.insert(programsTable).values({ universityId: other.id, name: "Unrelated Program", currency: "EUR", tuitionFee: 2000 }).returning();
  const [period] = await db.insert(universityApplicationPeriodsTable).values({ universityId: university.id, academicYear: 2027, termName: "Autumn", applicationsOpenAt: "2027-03-01", sourceTimezone: "Europe/Istanbul", sourceUrl: "https://example.invalid/calendar", verifiedAt: new Date() }).returning();
  const path = `/api/universities/${university.id}/onboarding/2027`;
  const current = () => db.select().from(programsTable).where(eq(programsTable.id, program.id)).then(rows => rows[0]);
  const state = () => send(path, "GET", undefined, { session: admin }).then(response => response.json());
  const keys = { discount: `discountedFee:${program.id}`, deadline: `deadline:${period.id}`, tuition: `tuitionFee:${program.id}` };
  const feeTarget: Field = { key: keys.tuition, id: program.id, type: "tuitionFee", scope: program.name,
    currency: "EUR", current: "5000", boundary: null, source: null };
  const suggestion = { key: keys.tuition, value: "6200", page: 2 };
  assert.deepEqual(onboardingSetupSuggestions([feeTarget], JSON.stringify([suggestion, { ...suggestion, key: `tuitionFee:${unrelated.id}` }]), 2),
    [{ field: feeTarget, value: "6200", page: 2 }]);
  for (const invalid of [[{ ...suggestion, page: 3 }], [suggestion, suggestion], [{ ...suggestion, value: "6200 USD" }]]) {
    assert.deepEqual(onboardingSetupSuggestions([feeTarget], JSON.stringify(invalid), 2), []);
  }

  await expect(await send(path), 401, "staff session is required");
  await expect(await send(path, "GET", undefined, { session: staff }), 200, "assigned staff can open the record");
  await expect(await send(path, "GET", undefined, { session: outsider }), 403, "unassigned staff cannot open the record");
  await expect(await send(`${path}/request`, "POST", { revision: 0, fields: [keys.discount] }, { session: staff }), 403, "assigned staff cannot issue public access");
  await expect(await send(`${path}/request`, "POST", { revision: 0, fields: [`discountedFee:${unrelated.id}`] }, { session: admin }), 409, "requests cannot select another university's programme");
  await expect(await send(`${path}/entry`, "POST", { revision: 0, answer: { key: keys.tuition, value: "5200", source: "Official test list" } }, { session: staff }), 204, "assigned staff creates a proposal in the shared draft");
  await expect(await send(`${path}/publish`, "POST", { revision: 1 }, { session: admin }), 409, "unapproved draft cannot publish");
  await expect(await send(`${path}/decision`, "POST", { revision: 1, fields: [keys.tuition], decision: "approve" }, { session: admin }), 204, "separate manager approves a staff proposal");
  await db.update(usersTable).set({permissionOverrides: {"catalog.edit": false}}).where(eq(usersTable.id, admin.id));
  try {
    await expect(await send(`${path}/request`, "POST", {revision:2, fields:[keys.discount]}, {session:admin}),
      403, "a revoked catalogue write grant cannot issue a partner link from the same session");
    await expect(await send(path, "GET", undefined, {session:admin}), 200, "read-only catalogue access remains available");
  } finally {
    await db.update(usersTable).set({permissionOverrides: null}).where(eq(usersTable.id, admin.id));
  }
  const invite = await expect(await send(`${path}/request`, "POST", { revision: 2, fields: [keys.discount, keys.deadline] }, { session: admin }), 201, "manager issues the scoped public link");
  const { token } = await invite.json();
  const [stored] = await db.select().from(universityOnboardingTable).where(and(eq(universityOnboardingTable.universityId, university.id), eq(universityOnboardingTable.academicYear, 2027)));
  assert.match(stored.tokenHash!, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.tokenHash, token);
  await expect(await send(publicPath), 404, "invalid or missing links expose no catalogue data");
  const publicInvite = await expect(await send(publicPath, "GET", undefined, { token }), 200, "link opens without an account");
  assert.match(publicInvite.headers.get("cache-control") || "", /no-store/);
  const request = await publicInvite.json();
  assert.deepEqual(request.fields.map((field: { key: string }) => field.key).sort(), [keys.deadline, keys.discount].sort());
  assert.ok(!JSON.stringify(request).includes("commissionRate"));

  const answers = [
    { key: keys.discount, value: "4400", source: "" },
    { key: keys.deadline, value: "2027-07-30", source: "https://example.invalid/calendar" },
  ];
  await expect(await send(publicPath, "PATCH", { revision: 3, answers: [{ ...answers[0], value: "5500" }], submit: false }, { token }), 422, "discount above list tuition is rejected");
  await expect(await send(publicPath, "PATCH", { revision: 3, answers: [{ ...answers[1], value: "2027-02-31" }], submit: false }, { token }), 422, "impossible deadline is rejected");
  await expect(await send(publicPath, "PATCH", { revision: 3, answers: [{ ...answers[0], key: `discountedFee:${unrelated.id}` }], submit: false }, { token }), 409, "public link writes only requested fields");
  // Disposable database only. Simulate expiry after the PATCH acquired the
  // row, before it could commit any answers or a successful audit event.
  assert.ok(Number.isSafeInteger(stored.id));
  await pool.query(`CREATE FUNCTION test_expire_university_invite() RETURNS trigger LANGUAGE plpgsql AS $expire$
    BEGIN NEW.expires_at := clock_timestamp() - interval '1 second'; RETURN NEW; END; $expire$;
    CREATE TRIGGER test_expire_university_invite BEFORE UPDATE ON university_onboarding
    FOR EACH ROW WHEN (OLD.id = ${stored.id}) EXECUTE FUNCTION test_expire_university_invite()`);
  try {
    await expect(await send(publicPath, "PATCH", { revision: 3, answers, submit: false }, { token }), 404,
      "invitation expiry at commit discards all partner changes");
    const [unchanged] = await db.select().from(universityOnboardingTable).where(eq(universityOnboardingTable.id, stored.id));
    assert.equal(unchanged.revision, stored.revision);
    assert.deepEqual(unchanged.entries, stored.entries);
    assert.deepEqual(unchanged.expiresAt, stored.expiresAt);
  } finally {
    await pool.query("DROP TRIGGER test_expire_university_invite ON university_onboarding; DROP FUNCTION test_expire_university_invite()");
  }
  await expect(await send(publicPath, "PATCH", { revision: 3, answers, submit: false }, { token }), 200, "partner saves both answers as draft");
  await expect(await send(`${path}/documents/${encodeURIComponent(keys.discount)}`, "GET", undefined, { session: admin }), 404, "unsubmitted documents are not visible to the review queue");
  await expect(await send(publicPath, "PATCH", { revision: 4, answers: [], submit: true }, { token }), 422, "submission requires a source for each question");
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const file = new Uint8Array(await pdf.save());
  const upload = await fetch(origin + `${publicPath}/documents/${encodeURIComponent(keys.discount)}`, { method: "PUT", headers: { Origin: origin, "Content-Type": "application/octet-stream", "X-University-Onboarding-Token": token, "X-Onboarding-Revision": "4", "X-Onboarding-Filename": "test-fees.pdf" }, body: file });
  await expect(upload, 201, "supporting PDF persists as a private draft document");
  await expect(await send(publicPath, "PATCH", { revision: 5, answers: [], submit: true }, { token }), 200, "complete request moves all answers to review");
  await expect(await send(publicPath, "PATCH", { revision: 6, answers, submit: false }, { token }), 409, "submission prevents another write from the same link");
  await expect(await send(`${path}/documents/${encodeURIComponent(keys.discount)}`, "GET", undefined, { session: outsider }), 403, "other staff cannot download supporting document");
  const downloaded = await expect(await send(`${path}/documents/${encodeURIComponent(keys.discount)}`, "GET", undefined, { session: admin }), 200, "assigned reviewers can download submitted evidence");
  assert.equal((await downloaded.arrayBuffer()).byteLength, file.length);
  const aiPath = `${path}/document-ai/${encodeURIComponent(keys.discount)}`;
  await expect(await send(`${aiPath}?revision=6`, "GET", undefined, { session: admin }), 503, "disabled external processing does not read a provider credential or send evidence");
  // As in test-admin-mfa-postgres, the policy sees staging metadata only
  // after the open pool was pinned to the disposable loopback database.
  const testEnv = { NODE_ENV: "production", APP_BASE_URL: "https://staging.findandstudy.com",
    RELEASE_ID: "staging-20261214T000000Z-0123456789ab-guard", ADMIN_MFA_STAGING_PILOT: "false",
    ENCRYPTION_KEY: randomBytes(32).toString("hex"), DATABASE_URL: "postgresql://fas_app@db:5432/fasos_staging",
    WORK_PIPELINES_ENV: "staging", BASE_URL: "https://staging.findandstudy.com", ALLOW_LIVE_INTEGRATIONS: "false",
    EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false", UNIVERSITY_ONBOARDING_AI_ENABLED: "true" };
  // Check both mail modes without enabling an actual transport in the fixture.
  for (const disabled of ["true", "false"]) {
    const env = { ...testEnv, EMAIL_DELIVERY_DISABLED: disabled };
    assert.equal(isStagingOnboardingDocumentAiEnabled(env), true);
    for (const [key, value] of Object.entries({ UNIVERSITY_ONBOARDING_AI_ENABLED: "false", WORK_PIPELINES_ENV: "local",
      BASE_URL: origin, ALLOW_LIVE_INTEGRATIONS: "true", EMAIL_DELIVERY_DISABLED: "invalid", BACKGROUND_JOBS_ENABLED: "true" })) {
      assert.equal(isStagingOnboardingDocumentAiEnabled({ ...env, [key]: value }), false, key);
    }
  }
  for (const invalid of [{ APP_BASE_URL: origin }, { DATABASE_URL: "postgresql://fas_app@db/other" },
    { NODE_ENV: "test" }, { RELEASE_ID: "unverified" }]) {
    assert.equal(isStagingOnboardingDocumentAiEnabled({ ...testEnv, EMAIL_DELIVERY_DISABLED: "false", ...invalid }), false);
  }
  const [adminRow] = await db.select().from(usersTable).where(eq(usersTable.id, admin.id));
  const previousAiEnv = Object.fromEntries(Object.keys(testEnv).map(key => [key, process.env[key]]));
  const connectionKey = `openai:fixture-${tag}`;
  const [connection] = await db.insert(integrationsTable).values({ key: connectionKey, name: "Synthetic Onboarding", category: "ai",
    isEnabled: true, config: { apiKey: "synthetic-document-token" } }).returning();
  const [extractor] = await db.insert(aiExtractorsTable).values({ name: "Synthetic Onboarding", slug: `onboarding-${tag}`, provider: "openai",
    model: "onboarding-fixture", scopes: ["staff"], isActive: true, isDefault: true,
    rules: { documentAiConnectionKey: connectionKey } }).returning();
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  const studentProcess = "Gather the required documents and send them to your Find & Study adviser for review.";
  globalThis.fetch = async (url, init) => {
    if (new URL(String(url)).origin === origin) return originalFetch(url, init);
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.model, "onboarding-fixture");
    assert.equal(payload.store, false);
    const prompt = payload.input[0].content[0].text;
    if (prompt.startsWith("Draft two pieces of plain-text admissions guidance")) {
      const evidence: Record<string, string[]> = JSON.parse(payload.input[0].content[1].text);
      assert.ok(evidence.process[0].includes("Find & Study adviser"));
      providerCalls++;
      const draft = {
        student: { ...evidence, process: [studentProcess] },
        agent: { ...evidence, process: ["Check the documents before forwarding the application."] },
      };
      return Response.json({ status: "completed", output: [{ type: "message", role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify(draft) }] }] });
    }
    const mapping = prompt.includes("spreadsheet headers");
    if (mapping) {
      assert.match(payload.input[0].content[0].text, /Annual Charge/);
      assert.doesNotMatch(payload.input[0].content[0].text, /Synthetic Engineering/);
    } else assert.deepEqual(payload.input[0].content[1], { type: "input_file", filename: "student-document.pdf",
      file_data: `data:application/pdf;base64,${Buffer.from(file).toString("base64")}` });
    providerCalls++;
    const bulk = payload.input[0].content[0].text.includes("GENERAL university admissions rules");
    const value = mapping ? { columns: [] } :
      bulk ? { findings: [{ field: "languageScores", value: "IELTS Academic 6.5", location: "Page 1" }] } : { value: "4300", page: 1 };
    return Response.json({ status: "completed", output: [{ type: "message", role: "assistant",
      content: [{ type: "output_text", text: JSON.stringify(value) }] }] });
  };
  try {
    Object.assign(process.env, testEnv);
    await expect(await send(`${aiPath}?revision=6`, "GET", undefined, { session: admin }), 401, "pre-MFA session stops at the staging boundary");
    admin = await sessionFor(adminRow);
    await expect(await send(`${aiPath}?revision=6`, "GET", undefined, { session: staff }), 403, "staging policy preserves manager-only document reading");
    const policyResponse = await expect(await send(`${aiPath}?revision=6`, "GET", undefined, { session: admin }), 200, "staging Onboarding discloses the configured primary provider");
    const policy = await policyResponse.json();
    assert.deepEqual(policy.providers, [{ provider: "openai", model: "onboarding-fixture" }]);
    assert.match(policy.hash, /^[a-f0-9]{64}$/);
    assert.equal(providerCalls, 0);
    const otherAdmin = await actor("super_admin");
    await expect(await send(aiPath, "POST", { revision: 6, policyHash: policy.hash }, { session: otherAdmin }), 409, "another administrator cannot reuse the preview confirmation");
    await expect(await send(aiPath, "POST", { revision: 6, policyHash: "0".repeat(64) }, { session: admin }), 409, "staging denies provider calls without matching document confirmation");
    const { resolveDocumentAiPlan, executeDocumentAi } = await import("../src/lib/documentAiRuntime");
    const { plan } = await resolveDocumentAiPlan({ scope: "staff" });
    await assert.rejects(executeDocumentAi({ scope: "staff", plan, authorize: async () => undefined,
      blocks: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(file).toString("base64") } }] }), { code: "POLICY" });
    assert.equal(providerCalls, 0, "non-Onboarding staff document AI remains disabled");
    const before = await state();
    const result = await expect(await send(aiPath, "POST", { revision: 6, policyHash: policy.hash }, { session: admin }), 200, "confirmed Onboarding PDF produces a typed page-based suggestion");
    assert.deepEqual(await result.json(), { value: "4300", page: 1, document: "test-fees.pdf" });
    assert.equal(providerCalls, 1);
    assert.deepEqual(await state(), before, "AI extraction does not save, approve or publish a proposal");
    const bulk = publicPath + "/partner-intake";
    const bulkAdmin = "/api/universities/" + other.id + "/onboarding/2028/partner-intake";
    await expect(await send(bulkAdmin + "/request", "POST", { revision: 0 }, { session: outsider }), 403, "unassigned staff cannot open bulk intake");
    const invite = await expect(await send(bulkAdmin + "/request", "POST", { revision: 0 }, { session: admin }), 201, "manager creates document-first invitation");
    const bulkToken = (await invite.json()).token;
    const auth = { token: bulkToken };
    const intakeState = async () => (await expect(await send(bulk, "GET", undefined, auth), 200, "partner can load scoped draft")).json();
    await expect(await send(publicPath, "GET", undefined, auth), 404, "document-first token cannot open legacy questions");
    await expect(await send(bulk, "GET", undefined, { token }), 404, "legacy token cannot open document-first intake");
    const uploadBulk = (revision: number, bytes = file, name = "test-admissions.pdf", kind = "admissions") => fetch(origin + bulk + "/documents", {
      method: "PUT", headers: { Origin: origin, "Content-Type": "application/octet-stream", "X-University-Onboarding-Token": bulkToken,
        "X-Onboarding-Revision": String(revision), "X-Onboarding-Filename": name, "X-Onboarding-Document-Kind": kind }, body: Uint8Array.from(bytes).buffer,
    });
    const original = await intakeState();
    assert.deepEqual(original.documents, []);
    await expect(await uploadBulk(original.revision, file, "fake.xlsx"), 422, "mismatched Office payload rejected");
    const upload = await expect(await uploadBulk(original.revision), 201, "partner attaches PDF before answering any field");
    const uploadedRevision = (await upload.json()).revision;
    await expect(await uploadBulk(original.revision), 409, "stale upload cannot replace a current draft");
    await expect(await uploadBulk(uploadedRevision), 200, "re-uploading identical bytes is idempotent");
    const uploaded = await intakeState();
    const [document] = uploaded.documents;
    assert.equal(uploaded.documents.length, 1);
    assert.equal(document.state, "uploaded");
    assert.equal("key" in document, false);
    const read = bulk + "/documents/" + document.id + "/read";
    await expect(await send(read, "POST", { revision: uploaded.revision, policyHash: "0".repeat(64) }, auth), 403, "AI reading needs scoped disclosure");
    const disclosure = await expect(await send(bulk + "/ai/disclosure", "GET", undefined, auth), 200, "partner sees primary AI provider before sending");
    const readPolicy = await disclosure.json();
    assert.deepEqual([readPolicy.provider, readPolicy.model], ["openai", "onboarding-fixture"]);
    const readInput = { policyHash: readPolicy.hash };
    const analysis = await expect(await send(read, "POST", readInput, auth), 200, "AI places structured source-backed finding in the checklist");
    const readRevision = (await analysis.json()).revision;
    assert.equal(providerCalls, 2);
    await expect(await send(read, "POST", { ...readInput, revision: readRevision }, auth), 200, "reading the same completed file does not resend it");
    assert.equal(providerCalls, 2);
    const sheet = new TextEncoder().encode("Program,Degree,Language,Currency,Annual Charge,Unspecified extra cost\nSynthetic Engineering,Bachelor,English,EUR,4200,\nSynthetic Business,Master,English,EUR,4800,\nSynthetic Design,Master,English,,0,\nSynthetic Music,Bachelor,English,EUR,5100,100\n");
    await expect(await uploadBulk(readRevision, sheet, "programmes.csv"), 201, "CSV uses the shared admissions upload endpoint");
    const withProgramme = await intakeState();
    const programme = withProgramme.documents.find((entry: { name: string }) => entry.name === "programmes.csv");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r4sAAAAASUVORK5CYII=", "base64");
    await expect(await uploadBulk(withProgramme.revision, png, "campus.png", "gallery"), 201, "gallery media is staged as a private file");
    const [photo] = (await intakeState()).documents.filter((entry: { kind: string }) => entry.kind === "gallery");
    await expect(await send(bulk + "/media/" + photo.id, "GET", undefined, auth), 200, "scoped invitation can preview its gallery");
    await expect(await send(bulk + "/documents/" + photo.id + "/read", "POST", readInput, auth), 422, "gallery media does not reach the AI provider");
    const beforeBrochure = await intakeState();
    await expect(await uploadBulk(beforeBrochure.revision, file, "flyer.pdf", "brochure"), 201, "optional PDF flyer uses private media storage");
    const brochure = (await intakeState()).documents.find((entry: { kind: string }) => entry.kind === "brochure");
    const brochureDownload = await expect(await send(bulk + "/media/" + brochure.id, "GET", undefined, auth), 200, "the invite can download its own flyer");
    assert.match(brochureDownload.headers.get("content-disposition") ?? "", /^attachment/);
    await expect(await send(bulk + "/documents/" + brochure.id + "/read", "POST", readInput, auth), 422, "brochure media is separate from admissions reading");
    await expect(await send(bulk + "/documents/" + programme.id + "/read", "POST", readInput, auth), 200, "AI maps unknown workbook columns and values remain from the file");
    const parsed = await intakeState();
    assert.equal(parsed.programs.length, 4);
    assert.deepEqual(parsed.programs.map((entry: { values: { tuitionFee: string } }) => entry.values.tuitionFee), ["4200", "4800", "0", "5100"]);
    assert.equal(parsed.programs[0].values.feeType, "per year");
    assert.deepEqual(parsed.programs[2].issues, ["currency"]);
    assert.deepEqual(parsed.programs[3].issues, ["unmapped"]);
    assert.deepEqual(parsed.programs[3].unmappedColumns, ["Unspecified extra cost"]);
    assert.deepEqual(parsed.findings.languageScores, [{ value: "IELTS Academic 6.5", documentId: document.id }]);
    await expect(await send(bulk, "PATCH", { revision: parsed.revision, answers: {}, submit: true }, auth), 422, "incomplete university-wide checklist cannot submit");
    const answers = Object.fromEntries(partnerIntakeFields.map(field => [field, "Synthetic university-wide " + field]));
    answers.process = "Applicants send the required documents to their Find & Study adviser. The adviser checks and forwards the application.";
    const progress = { ...initialPartnerIntakeProgress, step: "review", documentsReady: true, programsReviewed: true,
      mediaLinks: [{ kind: "video", title: "Test tour", url: "https://example.invalid/tour" }],
      exceptions: [{ field: "calendar", value: "Starts in October", programIds: parsed.programs.slice(0, 2).map((entry: { id: string }) => entry.id) }] };
    await expect(await send(bulk, "PATCH", { revision: parsed.revision, answers: { ...answers, languageScores: undefined }, progress, submit: true }, auth), 422, "AI suggestions do not count as partner confirmation");
    const details = { calendar: [{ term: "Autumn 2030", opensOn: "2030-01-01", deadline: "2030-06-30", deadlineTime: "14:00", timeZone: "Europe/Riga" }],
      programEdits: { [parsed.programs[0].id]: { name: "Synthetic Engineering", degree: "Bachelor", language: "English", intakes: "Autumn 2030" } },
      approvedProgramIds: [parsed.programs[0].id] };
    await expect(await send(bulk, "PATCH", { revision: parsed.revision, answers, progress, details: { ...details, calendar: [{ ...details.calendar[0], deadline: "" }] }, submit: true }, auth), 422, "an incomplete structured intake cannot be submitted as a confirmed answer");
    await expect(await send(bulk, "PATCH", { revision: parsed.revision, answers, progress, details, submit: true }, auth), 200, "complete university package submits for review");
    assert.deepEqual((await intakeState()).answers, {}, "submitted public link only returns a receipt");
    await expect(await send(bulk + "/media/" + photo.id, "GET", undefined, auth), 404, "receipt cannot read private media");
    const staffReview = await expect(await send(bulkAdmin.replace(/\/partner-intake$/, ""), "GET", undefined, { session: admin }), 200, "staff can review the university package");
    const overview = await staffReview.json();
    assert.ok(overview.partnerIntake.submittedAt);
    const periods = "/api/universities/" + other.id + "/onboarding-periods";
    await expect(await send(periods, "GET", undefined, { session: outsider }), 403, "academic periods require access to the university");
    const pendingPeriods = await expect(await send(periods, "GET", undefined, { session: admin }), 200, "admin can discover the period awaiting review");
    assert.deepEqual(await pendingPeriods.json(), [{ year: 2028, pending: true }]);
    assert.equal(overview.partnerIntake.answers.process, answers.process);
    assert.equal(overview.partnerIntake.progress.exceptions[0].programIds.length, 2);
    await expect(await send(bulkAdmin + "/excel", "GET", undefined, { session: admin }), 409, "unapproved package cannot be exported for import");
    await expect(await send(bulkAdmin + "/publish", "POST", { revision: overview.revision }, { session: admin }), 409, "unapproved package cannot publish");
    await expect(await send(bulkAdmin + "/approve", "POST", { revision: overview.revision }, { session: staff }), 403, "staff cannot approve the package");
    const currentUniversity = () => db.select().from(universitiesTable).where(eq(universitiesTable.id, other.id)).then(rows => rows[0]);
    assert.equal((await currentUniversity()).admissionProcess, null, "partner submit does not write to the university catalogue");
    const draftPath = bulkAdmin + "/audience-draft";
    await expect(await send(draftPath, "POST", { revision: overview.revision, locale: "en" }, { session: admin }), 409,
      "an unapproved package cannot generate audience drafts");
    await expect(await send(bulkAdmin + "/approve", "POST", { revision: overview.revision }, { session: admin }), 204, "administrator records approval");
    assert.equal((await currentUniversity()).admissionProcess, null, "approval does not publish");
    await expect(await send(draftPath, "POST", { revision: overview.revision + 1, locale: "en" }, { session: admin }), 204,
      "administrator generates the student and agent drafts from approved intake evidence");
    assert.equal(providerCalls, 4);
    assert.equal((await currentUniversity()).admissionProcess, null, "draft generation does not publish");
    const drafted = await send(bulkAdmin.replace(/\/partner-intake$/, ""), "GET", undefined, { session: admin }).then(response => response.json());
    assert.deepEqual(drafted.audienceDrafts.en.student.process, [studentProcess]);
    const approved = await expect(await send(bulkAdmin + "/excel", "GET", undefined, { session: admin }), 200, "approved package has a downloadable workbook");
    const workbook = XLSX.read(Buffer.from(await approved.arrayBuffer()), { type: "buffer" });
    assert.deepEqual(workbook.SheetNames, [
      "Programs", "Catalogue matching", "Admissions", "Program review", "Exceptions", "Programme policies", "Media",
    ]);
    const mappingRows = XLSX.utils.sheet_to_json<{ field: string; scope: string; code: string; state: string; source: string }>(
      workbook.Sheets["Catalogue matching"],
    );
    assert.ok(mappingRows.some(row => row.field === "programme.degree" && row.scope === "Synthetic Engineering"
      && row.code === "Bachelor" && row.state === "matched" && row.source === "programmes.csv"));
    const policies = XLSX.utils.sheet_to_json<{ programme: string; field: string; mode: string; value: string }>(
      workbook.Sheets["Programme policies"],
    );
    assert.deepEqual(policies.map(({ programme, field, mode, value }) => [programme, field, mode, value]), [
      ["Synthetic Engineering", "calendar", "programme_source", "Starts in October"],
      ["Synthetic Business", "calendar", "programme_source", "Starts in October"],
    ]);
    const programmeRows = XLSX.utils.sheet_to_json(workbook.Sheets.Programs);
    assert.equal(programmeRows.length, 2);
    assert.deepEqual(programmeRows.map(row => (row as { tuitionFee: string }).tuitionFee), ["4200", "4800"]);
    const rejectedRows = XLSX.utils.sheet_to_json<{ issues: string; unmappedColumns: string }>(workbook.Sheets["Program review"]);
    assert.deepEqual(rejectedRows.map(row => row.issues), ["currency", "unmapped"]);
    assert.equal(rejectedRows[1].unmappedColumns, "Unspecified extra cost");
    const approvedPeriods = await expect(await send(periods, "GET", undefined, { session: admin }), 200, "approved package leaves the review queue");
    assert.deepEqual(await approvedPeriods.json(), [{ year: 2028, pending: false }]);
    const publishRevision = drafted.revision;
    await expect(await send(bulkAdmin + "/publish", "POST", { revision: publishRevision }, { session: admin }), 409,
      "publish requires the prepared audience locale");
    await expect(await send(bulkAdmin + "/publish", "POST", { revision: publishRevision, locale: "en" }, { session: admin }), 204,
      "explicit publication applies the student-facing text");
    assert.equal((await currentUniversity()).admissionProcess, studentProcess);
    assert.ok((await intakeState()).submittedAt, "receipt remains accessible after publication");
    await expect(await send(bulkAdmin + "/documents/" + document.id, "GET", undefined, { session: outsider }), 403, "unassigned staff cannot download bulk evidence");
    await expect(await send(bulkAdmin + "/documents/" + document.id, "GET", undefined, { session: admin }), 200, "manager can download submitted evidence");
    assert.equal((await db.select().from(programsTable).where(eq(programsTable.id, unrelated.id)))[0].tuitionFee, 2000);

  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousAiEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    admin = await sessionFor(adminRow);
    await db.delete(aiExtractorsTable).where(eq(aiExtractorsTable.id, extractor.id));
    await db.delete(integrationsTable).where(eq(integrationsTable.id, connection.id));
  }
  assert.equal((await current()).tuitionFee, 5000);
  assert.equal((await current()).discountedFee, null);

  await expect(await send(`${path}/decision`, "POST", { revision: 6, fields: [keys.discount, keys.deadline], decision: "approve" }, { session: admin }), 204, "approval and publication are distinct actions");
  assert.equal((await current()).discountedFee, null);
  const exported = await expect(await send(`${path}/excel`, "GET", undefined, { session: admin }), 200, "approved package can export Excel before publication");
  assert.ok((await exported.arrayBuffer()).byteLength > 1000);
  await expect(await send(`${path}/publish`, "POST", { revision: 7 }, { session: admin }), 204, "approved package publishes atomically");
  assert.equal((await current()).tuitionFee, 5200);
  assert.equal((await current()).discountedFee, 4400);
  assert.equal((await current()).commissionRate, 8);
  assert.equal((await db.select().from(universityApplicationPeriodsTable).where(eq(universityApplicationPeriodsTable.id, period.id)))[0].applicationDeadlineAt, "2027-07-30");
  assert.equal((await db.select().from(programsTable).where(eq(programsTable.id, unrelated.id)))[0].tuitionFee, 2000);
  assert.ok((await state()).publishedAt);
  await expect(await send(publicPath, "GET", undefined, { token }), 404, "publication closes external request access");

  const [largeUniversity] = await db.insert(universitiesTable).values({ name: `Bulk onboarding ${tag}`, country: "Türkiye" }).returning();
  const largePrograms = await db.insert(programsTable).values(Array.from({ length: 22 }, (_, index) => ({
    universityId: largeUniversity.id, name: `Synthetic Bulk Programme ${index + 1}`, currency: "EUR", tuitionFee: 5000,
  }))).returning({ id: programsTable.id });
  const largePath = `/api/universities/${largeUniversity.id}/onboarding/2027`;
  const source = "Synthetic fee schedule";
  const largeAnswers = largePrograms.flatMap(({ id }) => [
    { key: `tuitionFee:${id}`, value: "5100", source },
    { key: `discountedFee:${id}`, value: "none", source },
    { key: `applicationFee:${id}`, value: "0", source },
    { key: `refundProcess:${id}`, value: "Request a refund through the university before registration.", source },
  ]);
  const largeFields = largeAnswers.map(answer => answer.key);
  const largeInvite = await expect(await send(`${largePath}/request`, "POST", { revision: 0, fields: largeFields }, { session: admin }), 201, "manager can request more than 80 fields in one link");
  const { token: largeToken } = await largeInvite.json();
  const largeView = await expect(await send(publicPath, "GET", undefined, { token: largeToken }), 200, "large form opens anonymously with the scoped link");
  const largeForm = await largeView.json() as { revision: number; fields: { key: string }[] };
  assert.deepEqual(largeForm.fields.map(field => field.key).sort(), [...largeFields].sort());
  const largeSave = await expect(await send(publicPath, "PATCH", { revision: largeForm.revision, answers: largeAnswers, submit: false }, { token: largeToken }), 200, "large form saves all its answers");
  const { revision: largeDraftRevision } = await largeSave.json();
  const largeSubmit = await expect(await send(publicPath, "PATCH", { revision: largeDraftRevision, answers: [], submit: true }, { token: largeToken }), 200, "large form submits as one package");
  const { revision: largeSubmittedRevision } = await largeSubmit.json();
  await expect(await send(`${largePath}/decision`, "POST", { revision: largeSubmittedRevision, fields: largeFields, decision: "approve" }, { session: admin }), 204, "all approved fields fit in one review action");
  assert.equal((await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.resourceId, university.id), eq(auditLogsTable.action, "university_onboarding_published")))).length, 1);

  const reviewer = await actor("super_admin");
  const nextPath = `/api/universities/${university.id}/onboarding/2028`;
  const [contract] = await db.insert(universityContractsTable).values({ universityId: university.id, country: "Türkiye", effectiveDate: new Date("2026-01-01"), expiryDate: new Date("2028-12-31"), fileObjectKey: "/objects/tests/onboarding-contract", fileName: "test-agreement.pdf" }).returning();
  await db.insert(countriesTable).values({ name: "United Kingdom", code: "GB" }).onConflictDoNothing();
  await db.insert(countriesTable).values({ name: "Germany", code: "DE" }).onConflictDoNothing();
  if (!(await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category, "grading_systems"))).some(row => row.isActive))
    await db.insert(catalogOptionsTable).values(GRADE_DEFAULTS.map(option => ({ ...option, category: "grading_systems" })));
  if (!(await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category, "exams"))).some(row => row.isActive))
    await db.insert(catalogOptionsTable).values(EXAM_DEFAULTS.map(option => ({ ...option, category: "exams" })));
  const key = { academic: `academicAdmission:${program.id}`, sat: `sat:${program.id}`, nationality: `nationalityExclusions:${university.id}`, commission: `commission:${program.id}` };
  const official = "https://example.invalid/admissions";
  const academic = { education: "high_school", grade: 75, scale: "100", languages: [{ test: "IELTS_ACADEMIC", overall: 6.5 }], validUntil: "2028-10-01", conditional: false };
  const answers2028 = [
    { key: key.academic, value: JSON.stringify(academic), source: official },
    { key: key.sat, value: JSON.stringify({ minimum: 1200, validUntil: "2028-10-01" }), source: official },
    { key: key.nationality, value: JSON.stringify({ codes: ["GB"], validUntil: "2028-10-01" }), source: official },
    { key: key.commission, value: JSON.stringify({ contractId: contract.id, rate: 10, deduction: 10 }), source: "Clause 6, page 4" },
  ];
  const satPreview: Field = { key: key.sat, type: "sat", id: program.id, scope: "Synthetic Program", current: null, source: null, currency: null, boundary: null };
  assert.deepEqual(onboardingAiSuggestion(satPreview, JSON.stringify({ value: answers2028[1].value, page: 2 })), { value: answers2028[1].value, page: 2 });
  assert.deepEqual(onboardingAiSuggestion(satPreview, JSON.stringify({ value: answers2028[1].value, page: null })), { value: null, page: null });
  assert.deepEqual(onboardingAiSuggestion(satPreview, JSON.stringify({ value: "{\"minimum\":2500,\"validUntil\":\"2028-10-01\"}", page: 2 })), { value: null, page: null });
  await expect(await send(`${nextPath}/entry`, "POST", { revision: 0, answer: { ...answers2028[0], value: JSON.stringify({ ...academic, grade: 105 }) } }, { session: staff }), 422, "out-of-scale GPA is rejected");
  await expect(await send(`${nextPath}/entry`, "POST", { revision: 0, answer: { ...answers2028[0], value: JSON.stringify({ ...academic, languages: [{ test: "IELTS_ACADEMIC", overall: 7.3 }] }) } }, { session: staff }), 422, "language score must match the catalogue increment");
  await expect(await send(`${nextPath}/entry`, "POST", { revision: 0, answer: { ...answers2028[1], value: JSON.stringify({ minimum: 1205, validUntil: "2028-10-01" }) } }, { session: staff }), 422, "SAT score must match the official increment");
  await expect(await send(`${nextPath}/entry`, "POST", { revision: 0, answer: answers2028[3] }, { session: staff }), 403, "commission proposals require manager authority");
  await expect(await send(`${nextPath}/request`, "POST", { revision: 0, fields: [key.commission] }, { session: admin }), 409, "external request cannot include commission");
  const workbookResponse = await expect(await send(`${nextPath}/excel-workbook?fields=${encodeURIComponent(Object.values(key).join(","))}`, "GET", undefined, { session: admin }), 200, "scoped Excel template downloads");
  const workbook = XLSX.read(await workbookResponse.arrayBuffer());
  const sheet = workbook.Sheets["Onboarding review"];
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" });
  for (const row of rows.slice(1)) {
    const answer = answers2028.find(item => item.key === row[0])!;
    row[4] = answer.value;
    row[5] = answer.source;
  }
  workbook.Sheets["Onboarding review"] = XLSX.utils.aoa_to_sheet(rows);
  const uploadWorkbook = async (value: XLSX.WorkBook) => fetch(origin + nextPath + "/excel-import-preview", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/octet-stream", Cookie: admin.cookie, "X-CSRF-Token": admin.csrf },
    body: new Uint8Array(XLSX.write(value, { type: "buffer", bookType: "xlsx" })),
  });
  const originalScope = workbook.Sheets["Onboarding identity"].A2.v;
  workbook.Sheets["Onboarding identity"].A2.v = other.id;
  await expect(await uploadWorkbook(workbook), 409, "foreign workbook scope is rejected");
  workbook.Sheets["Onboarding identity"].A2.v = originalScope;
  const preview = await expect(await uploadWorkbook(workbook), 200, "edited workbook produces a read-only preview");
  const imported = await preview.json();
  assert.equal(imported.changes.length, 4);
  assert.equal((await current()).commissionRate, 8);
  await expect(await send(`${nextPath}/excel-import`, "POST", { revision: 0, answers: imported.changes.map((change: { answer: unknown }) => change.answer) }, { session: admin }), 204, "Excel changes enter the review queue");
  await expect(await send(`${nextPath}/decision`, "POST", { revision: 1, fields: Object.values(key), decision: "approve" }, { session: admin }), 409, "Excel importer cannot approve own proposals");
  await expect(await send(`${nextPath}/decision`, "POST", { revision: 1, fields: Object.values(key), decision: "approve" }, { session: reviewer }), 204, "independent manager approves all four rules");
  assert.equal((await current()).commissionRate, 8);
  await expect(await send(`${nextPath}/publish`, "POST", { revision: 2 }, { session: reviewer }), 204, "approved catalogue rules activate atomically");
  assert.equal((await current()).commissionRate, 9);
  assert.equal((await current()).satRequirement?.minimum, 1200);
  assert.equal((await current()).minGradeValue, 75);
  assert.deepEqual((await current()).languageRequirements, [{ test: "ielts_academic", overall: 6.5 }]);
  const candidate = await readProgramEligibilityCandidate(program.id);
  assert.ok(candidate);
  const { catalogs } = await readEligibilityCatalogs();
  assert.equal(evaluateProgramEligibility({ nationalityCode: "GB" }, candidate, catalogs).decision, "nationality_blocked");
  assert.notEqual(evaluateProgramEligibility({ nationalityCode: "DE" }, candidate, catalogs).decision, "nationality_blocked");
  assert.notEqual(evaluateProgramEligibility({ nationalityCode: "GB" }, { ...candidate, nationalityExclusions: { codes: ["GB"], sourceUrl: official, verifiedAt: "2025-01-01", validUntil: "2025-12-31" } }, catalogs).decision, "nationality_blocked");
  assert.ok(evaluateProgramEligibility({ nationalityCode: "DE", satTotal: 1100 }, candidate, catalogs).reasons.some(reason => reason.code === "sat_not_met"));
  assert.ok(evaluateProgramEligibility({ nationalityCode: "DE", satTotal: 1300 }, candidate, catalogs).reasons.some(reason => reason.code === "sat_met"));
  const studentActor = await actor("student");
  const [student] = await db.insert(studentsTable).values({ branchId: branch.id, userId: studentActor.id, firstName: "Synthetic", lastName: "SAT", nationality: "Germany", assignedToId: staff.id }).returning();
  const fileKey = `/objects/testing-sat/${randomUUID()}`;
  await new ObjectStorageService().overwriteObjectBuffer(fileKey, Buffer.from(file), "application/pdf");
  const [report] = await db.insert(documentsTable).values({ studentId: student.id, type: "sat_score_report", name: "Synthetic SAT.pdf", fileKey, mimeType: "application/pdf" }).returning();
  const proofPath = `/api/students/${student.id}/sat-score`;
  async function assessmentReason(code: string) {
    const result = await db.transaction(tx => assessStudentApplicationEligibility(student.id, program.id, tx, true));
    assert.ok(result.assessment.reasons.some(reason => reason.code === code));
    return result.answers.satTotal;
  }
  assert.equal(await assessmentReason("sat_missing"), undefined);
  const proof = await expect(await send(proofPath, "GET", undefined, { session: admin }), 200, "admin can read matching official document choices");
  const { documents } = await proof.json();
  assert.equal(documents.length, 1);
  const input = { documentId: report.id, documentVersion: documents[0].version, expectedVersion: null, total: 1290, confirmed: true };
  await expect(await send(proofPath, "PUT", input, { session: studentActor }), 403, "student cannot mark personal SAT score verified");
  await expect(await send(proofPath, "PUT", { ...input, total: 1293 }, { session: admin }), 422, "verified SAT score rejects unsupported increments");
  await expect(await send(proofPath, "PUT", { ...input, documentId: report.id + 1 }, { session: admin }), 409, "foreign or unknown reports cannot verify a student score");
  await expect(await send(proofPath, "PUT", input, { session: admin }), 204, "authorized reviewer verifies the exact report version");
  await expect(await send(proofPath, "PUT", input, { session: admin }), 409, "stale verification request cannot replace a current score");
  assert.equal(await assessmentReason("sat_met"), 1290);
  const self = await expect(await send("/api/students/me", "GET", undefined, { session: studentActor }), 200, "the student's own profile exposes the verified score");
  assert.equal((await self.json()).verifiedSat.total, 1290);
  await db.update(documentsTable).set({ status: "rejected" }).where(eq(documentsTable.id, report.id));
  assert.equal(await assessmentReason("sat_missing"), undefined);
  const staleProof = await send(proofPath, "GET", undefined, { session: admin }).then(response => response.json());
  assert.equal(staleProof.score, null);
  await expect(await send(`${proofPath}/revoke`, "POST", { expectedVersion: staleProof.version }, { session: admin }), 204, "staff can revoke superseded evidence");
  assert.equal(await assessmentReason("sat_missing"), undefined);
  console.log(`PASS ${checks.length} university onboarding HTTP checks and catalogue preservation assertions`);
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
}
