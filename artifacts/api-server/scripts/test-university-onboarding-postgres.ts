import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const [key, expected] of Object.entries({ ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false" })) {
  assert.equal(process.env[key], expected);
}

const { db, pool, usersTable, programsTable, universitiesTable, universityOnboardingTable, universityApplicationPeriodsTable, auditLogsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() as db, current_user as role")).rows[0], { db: "fasos_apply_local", role: "fas_migrator" });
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

async function actor(role: "super_admin" | "staff") {
  const [user] = await db.insert(usersTable).values({ email: `test-onboarding-${randomUUID()}@example.invalid`, role, firstName: "Synthetic", lastName: "Onboarding", isActive: true, emailVerified: true }).returning();
  const csrf = randomUUID();
  const sid = await createSession({ access_token: "synthetic", user: { ...user, replitId: `test-${user.id}`, language: "en" } }, user.id);
  return { id: user.id, cookie: `sid=${sid}; csrf_token=${csrf}`, csrf };
}

type Session = Awaited<ReturnType<typeof actor>>;
async function send(path: string, method = "GET", body?: unknown, security: { session?: Session; token?: string } = {}) {
  const headers = new Headers({ Origin: origin });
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
  assert.equal(response.status, status, label);
  checks.push(label);
  return response;
}

try {
  const admin = await actor("super_admin");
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

  await expect(await send(path), 401, "staff session is required");
  await expect(await send(path, "GET", undefined, { session: staff }), 200, "assigned staff can open the record");
  await expect(await send(path, "GET", undefined, { session: outsider }), 403, "unassigned staff cannot open the record");
  await expect(await send(`${path}/request`, "POST", { revision: 0, fields: [keys.discount] }, { session: staff }), 403, "assigned staff cannot issue public access");
  await expect(await send(`${path}/request`, "POST", { revision: 0, fields: [`discountedFee:${unrelated.id}`] }, { session: admin }), 409, "requests cannot select another university's programme");
  await expect(await send(`${path}/entry`, "POST", { revision: 0, answer: { key: keys.tuition, value: "5200", source: "Official test list" } }, { session: staff }), 204, "assigned staff creates a proposal in the shared draft");
  await expect(await send(`${path}/publish`, "POST", { revision: 1 }, { session: admin }), 409, "unapproved draft cannot publish");
  await expect(await send(`${path}/decision`, "POST", { revision: 1, fields: [keys.tuition], decision: "approve" }, { session: admin }), 204, "separate manager approves a staff proposal");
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
  assert.equal((await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.resourceId, university.id), eq(auditLogsTable.action, "university_onboarding_published")))).length, 1);
  console.log(`PASS ${checks.length} university onboarding HTTP checks and catalogue preservation assertions`);
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
}
