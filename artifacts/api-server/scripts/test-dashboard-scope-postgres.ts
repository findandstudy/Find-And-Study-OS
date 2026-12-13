import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const [key, value] of Object.entries({ ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false" })) {
  assert.equal(process.env[key], value);
}

const { db, pool, branchesTable, usersTable, agentsTable, leadsTable, studentsTable, applicationsTable, commissionsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() AS db, current_user AS role, inet_server_port() AS port")).rows[0], {
  db: "fasos_apply_local", role: "fas_migrator", port: 5433,
});
const { default: app } = await import("../src/app");
const { createSession } = await import("../src/lib/replitAuth");
const { feedBus } = await import("../src/lib/feedBus");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url, options) => {
  assert.equal(new URL(String(url)).origin, origin);
  return realFetch(url, options);
}) as typeof fetch;

const tag = randomUUID().slice(0, 8);
const season = String(5000 + Number.parseInt(tag.slice(0, 4), 16) % 4000);
const previousYear = String(Number(season) - 1);
const inSeason = new Date(`${season}-01-02T08:00:00Z`);
const priorYear = new Date(`${previousYear}-12-28T09:00:00Z`);

async function actor(role: string, branchId: number | null, permissionOverrides: Record<string, boolean> = {}) {
  const [user] = await db.insert(usersTable).values({
    role, branchId, permissionOverrides, firstName: "Test", lastName: "Dashboard",
    email: `dashboard-${role}-${randomUUID()}@example.invalid`, isActive: true, emailVerified: true,
  }).returning();
  const session = await createSession({
    access_token: "synthetic", user: { ...user, replitId: `test-${user.id}`, language: "en" },
  }, user.id);
  return { id: user.id, cookie: `sid=${session}` };
}

async function get(path: string, cookie: string, expectedStatus = 200) {
  const response = await fetch(origin + path, { headers: { cookie } });
  const data = await response.json();
  assert.equal(response.status, expectedStatus, path);
  if (path.startsWith("/api/stats/") && expectedStatus === 200) {
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  return data;
}

try {
  const [localBranch, foreignBranch] = await db.insert(branchesTable).values([
    { name: `Dashboard local ${tag}` }, { name: `Dashboard foreign ${tag}` },
  ]).returning({ id: branchesTable.id });
  const staff = await actor("staff", localBranch.id, { "records.view_others": false, "records.view_unassigned": false });
  const manager = await actor("manager", localBranch.id);
  const otherStaff = await actor("staff", foreignBranch.id);
  const admin = await actor("super_admin", null);
  const revoked = await actor("admin", localBranch.id, { "finance.view": false, "finance.commissions_view": false });
  const [sourceAgency] = await db.insert(agentsTable).values({
    firstName: "Test", lastName: "Agency", country: "Turkey", status: "active",
  }).returning({ id: agentsTable.id });

  const lead = { firstName: "Dashboard", lastName: tag, season, branchId: localBranch.id, createdAt: inSeason };
  await db.insert(leadsTable).values([
    { ...lead, assignedToId: staff.id },
    { ...lead, assignedToId: staff.id, createdAt: priorYear },
    { ...lead, assignedToId: null },
    { ...lead, branchId: foreignBranch.id, assignedToId: otherStaff.id },
    { ...lead, assignedToId: staff.id, agentId: sourceAgency.id },
    { ...lead, assignedToId: staff.id, season: previousYear },
    { ...lead, assignedToId: staff.id, deletedAt: inSeason },
  ]);
  const [ownedStudent, foreignStudent] = await db.insert(studentsTable).values([
    { firstName: "Local", lastName: tag, season, branchId: localBranch.id, assignedToId: staff.id, createdAt: inSeason },
    { firstName: "Foreign", lastName: tag, season, branchId: foreignBranch.id, assignedToId: otherStaff.id, createdAt: inSeason },
  ]).returning({ id: studentsTable.id });
  const application = { studentId: ownedStudent.id, season, branchId: localBranch.id, createdAt: inSeason };
  await db.insert(applicationsTable).values([
    { ...application, assignedToId: staff.id },
    { ...application, createdAt: priorYear },
    { ...application, branchId: foreignBranch.id, studentId: foreignStudent.id, assignedToId: otherStaff.id },
    { ...application, season: previousYear },
  ]);
  await db.insert(commissionsTable).values({
    season, status: "confirmed", currency: "USD", universityCommissionAmount: "7432", agentCommissionAmount: "432",
  });

  const overview = (cookie: string) => get(`/api/stats/overview?season=${season}`, cookie);
  const trends = (cookie: string, filter: string) => get(`/api/stats/growth/trends?season=${season}&${filter}`, cookie);
  const staffOverview = await overview(staff.cookie);
  const managerOverview = await overview(manager.cookie);
  for (const result of [staffOverview, managerOverview, await overview(revoked.cookie)]) {
    assert.equal(Object.hasOwn(result, "monthlyRevenue"), false);
    assert.equal(Object.hasOwn(result, "monthlyRevenueByCurrency"), false);
  }
  assert.deepEqual((await overview(admin.cookie)).monthlyRevenueByCurrency, { USD: 7000 });

  for (const [viewer, expected] of [[staff, [2, 2, 1]], [manager, [4, 2, 1]]] as const) {
    const [leads, applications, students] = await Promise.all([
      get(`/api/leads?season=${season}&limit=1`, viewer.cookie),
      get(`/api/applications?season=${season}&limit=1&includeFacets=0`, viewer.cookie),
      get(`/api/students?season=${season}&limit=1&includeFacets=0`, viewer.cookie),
    ]);
    const visible = await overview(viewer.cookie);
    assert.deepEqual([leads.meta.total, applications.meta.total, students.meta.total], expected);
    assert.deepEqual([visible.totalLeads, visible.totalApplications, visible.totalStudents], expected);
    const year = await trends(viewer.cookie, "range=yearly");
    const total = year.buckets.reduce((sum: { leads: number; applications: number }, row: { leads: number; applications: number }) => ({
      leads: sum.leads + row.leads, applications: sum.applications + row.applications,
    }), { leads: 0, applications: 0 });
    assert.deepEqual([total.leads, total.applications], expected.slice(0, 2));
    assert.deepEqual(year.buckets[0], { start: `${previousYear}-12-01T00:00:00`, leads: 1, applications: 1 });
  }

  const daily = await trends(staff.cookie, `range=daily&date=${season}-01-02`);
  assert.deepEqual(daily.buckets.find((row: { leads: number }) => row.leads > 0), { start: `${season}-01-02T11:00:00`, leads: 1, applications: 1 });
  const monthly = await trends(staff.cookie, `range=monthly&date=${previousYear}-12-28`);
  assert.equal(monthly.buckets.find((row: { leads: number }) => row.leads > 0).start, `${previousYear}-12-28T00:00:00`);
  const weekly = await trends(staff.cookie, `range=weekly&date=${season}-01-02`);
  assert.equal(weekly.from, `${previousYear}-12-27`);
  assert.equal(weekly.buckets.filter((row: { leads: number }) => row.leads > 0).length, 2);
  const selected = await trends(manager.cookie, `range=yearly&staffId=${staff.id}`);
  assert.equal(selected.buckets.filter((row: { applications: number }) => row.applications > 0).length, 2);
  const outside = await trends(manager.cookie, `range=yearly&staffId=${otherStaff.id}`);
  assert.ok(outside.buckets.every((row: { leads: number; applications: number }) => row.leads === 0 && row.applications === 0));
  await get(`/api/stats/growth/trends?season=${season}&staffId=${otherStaff.id}`, staff.cookie, 403);
  const legacy = await get(`/api/stats/growth?season=${season}`, staff.cookie);
  assert.deepEqual(legacy[0], { name: `Dec ${previousYear}`, leads: 1, students: 0, applications: 1 });
  console.log("PASS dashboard financial grants, list counts, staff filters, season and reporting calendar.");
} finally {
  globalThis.fetch = realFetch;
  await new Promise<void>(resolve => server.close(() => resolve()));
  await feedBus.shutdown();
  await pool.end();
}
