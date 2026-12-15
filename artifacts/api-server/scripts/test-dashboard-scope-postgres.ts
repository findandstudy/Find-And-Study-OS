import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const [key, value] of Object.entries({ ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false" })) {
  assert.equal(process.env[key], value);
}

const { db, pool, branchesTable, agentBranchesTable, usersTable, agentsTable, leadsTable, studentsTable, applicationsTable, commissionsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() AS db, current_user AS role, inet_server_port() AS port")).rows[0], {
  db: "fasos_apply_local", role: "fas_migrator", port: 5433,
});
const { default: app } = await import("../src/app");
const { activityWindow } = await import("@workspace/i18n");
const { readDashboardRevenue } = await import("../src/lib/dashboardRevenue");
const { GetOverviewStatsResponse } = await import("@workspace/api-zod");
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
  if ((path.startsWith("/api/stats/") || path.startsWith("/api/v1/activity/")) && expectedStatus === 200) {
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
  const parent = await actor("agent", null);
  const child = await actor("sub_agent", null);
  const [sourceAgency] = await db.insert(agentsTable).values({
    userId: parent.id, firstName: "Test", lastName: "Agency", country: "Turkey", status: "active",
  }).returning({ id: agentsTable.id });
  const [childAgency] = await db.insert(agentsTable).values({
    userId: child.id, parentAgentId: sourceAgency.id, firstName: "Test", lastName: "Child", country: "Turkey", status: "active",
  }).returning({ id: agentsTable.id });
  await db.insert(agentBranchesTable).values([sourceAgency,childAgency].map(a=>({agentId:a.id,branchId:localBranch.id})));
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
  await pool.query(`INSERT INTO audit_logs (user_id, action, resource, resource_id)
    VALUES ($1, 'update', 'student', $2), ($1, 'update', 'student', $3)`,
    [admin.id, ownedStudent.id, foreignStudent.id]);
  const events = await get("/api/audit/dashboard?limit=20", staff.cookie);
  const studentEvents = events.data.filter((event: { resource: string }) => event.resource === "student");
  assert.deepEqual(studentEvents.map((event: { resourceId: number }) => event.resourceId), [ownedStudent.id]);

  const application = { studentId: ownedStudent.id, season, branchId: localBranch.id, createdAt: inSeason };
  await db.insert(applicationsTable).values([
    { ...application, assignedToId: staff.id },
    { ...application, createdAt: priorYear },
    { ...application, branchId: foreignBranch.id, studentId: foreignStudent.id, assignedToId: otherStaff.id },
    { ...application, season: previousYear },
  ]);
  await db.insert(commissionsTable).values({
    season, status: "confirmed", currency: "USD", universityCommissionAmount: "7432", agentCommissionAmount: "432", confirmedAt: new Date(),
  });

  const overview = (cookie: string) => get(`/api/stats/overview?season=${season}`, cookie);
  const trends = (cookie: string, filter: string) => get(`/api/stats/growth/trends?season=${season}&${filter}`, cookie);
  const staffOverview = await overview(staff.cookie);
  const managerOverview = await overview(manager.cookie);
  for (const result of [staffOverview, managerOverview, await overview(revoked.cookie)]) {
    GetOverviewStatsResponse.strict().parse(result);
    assert.equal(Object.keys(result).some(key => /revenue/i.test(key)), false);
  }
  const authorized = GetOverviewStatsResponse.strict().parse(await overview(admin.cookie));
  assert.deepEqual(authorized.monthlyRevenueByCurrency, { USD: 7000 });
  assert.equal(authorized.monthlyRevenue, 7000);
  await db.insert(commissionsTable).values([
    { season, status: "confirmed", currency: "CAD", universityCommissionAmount: "15", confirmedAt: new Date() },
    { season, status: "confirmed", currency: "EUR", universityCommissionAmount: "80", confirmedAt: priorYear },
  ]);
  const mixed = GetOverviewStatsResponse.strict().parse(await overview(admin.cookie));
  assert.deepEqual(mixed.monthlyRevenueByCurrency, { USD: 7000, CAD: 15 });
  assert.deepEqual(mixed.seasonRevenueByCurrency, { USD: 7000, CAD: 15, EUR: 80 });
  assert.equal(mixed.monthlyRevenue, null);
  const monthlyOnly = GetOverviewStatsResponse.strict().parse(await get("/api/stats/overview", admin.cookie));
  assert.deepEqual(monthlyOnly.monthlyRevenueByCurrency, mixed.monthlyRevenueByCurrency);
  assert.equal("seasonRevenueByCurrency" in monthlyOnly, false);
  assert.equal("seasonRevenueNeedsReview" in monthlyOnly, false);
  assert.deepEqual((await overview(parent.cookie)).monthlyRevenueByCurrency, {});

  const fixture = { season: previousYear, status: "confirmed", confirmedAt: new Date("2026-12-05T12:00Z") };
  const asOf = new Date("2026-12-13T12:00Z");
  const read = () => readDashboardRevenue({ kind: "company", viewer: { id: admin.id, role: "super_admin" } }, previousYear, asOf);
  await db.insert(commissionsTable).values([
    { ...fixture, currency: "USD", universityCommissionAmount: "100", confirmedAt: new Date("2026-01-05T12:00Z") },
    { ...fixture, currency: "EUR", universityCommissionAmount: "80", confirmedAt: new Date("2026-11-30T21:00Z") },
    { ...fixture, currency: " cad ", universityCommissionAmount: "14.90" },
    { ...fixture, currency: "CAD", universityCommissionAmount: "0.10" },
    { ...fixture, currency: "TRY", universityCommissionAmount: "50", confirmedAt: new Date("2026-12-31T21:00Z") },
    { ...fixture, currency: "USD", universityCommissionAmount: "999", status: "potential" },
  ]);
  const december = await read();
  assert.equal(december.revenueMonth, "2026-12");
  assert.deepEqual(december.monthlyRevenueByCurrency, { EUR: 80, CAD: 15 });
  assert.deepEqual(december.seasonRevenueByCurrency, { USD: 100, EUR: 80, CAD: 15, TRY: 50 });
  assert.equal(december.monthlyRevenue, null);
  await db.insert(commissionsTable).values({
    ...fixture, currency: "EUR", universityCommissionAmount: "50", agentCommissionAmount: "20",
    studentId: ownedStudent.id, agentId: sourceAgency.id, subAgentId: childAgency.id, subAgentCommissionAmount: "5",
    staffCommissionCurrency: "GBP", staffCommissionAmount: "3.25",
  });
  assert.deepEqual((await read()).monthlyRevenueByCurrency, { EUR: 105, CAD: 15, GBP: -3.25 });
  const agency = await readDashboardRevenue({ kind: "agent", agentIds: [sourceAgency.id] }, previousYear, asOf);
  assert.deepEqual(agency.monthlyRevenueByCurrency, { EUR: 15 });
  const agentOverview = (cookie: string) => get(`/api/stats/overview?season=${previousYear}`, cookie);
  assert.deepEqual((await agentOverview(parent.cookie)).seasonRevenueByCurrency, { EUR: 15 });
  assert.deepEqual((await agentOverview(child.cookie)).seasonRevenueByCurrency, { EUR: 5 });
  const january = await readDashboardRevenue({ kind: "company", viewer: { id: admin.id, role: "super_admin" } }, previousYear, new Date("2026-12-31T21:00Z"));
  assert.equal(january.revenueMonth, "2027-01");
  assert.deepEqual(january.monthlyRevenueByCurrency, { TRY: 50 });
  assert.deepEqual((await readDashboardRevenue({ kind: "agent", agentIds: [] }, previousYear, asOf)).monthlyRevenueByCurrency, {});
  await db.insert(commissionsTable).values({ ...fixture, currency: " ", universityCommissionAmount: "500" });
  const invalid = await read();
  assert.equal(invalid.monthlyRevenueNeedsReview, true);
  assert.equal(invalid.seasonRevenueNeedsReview, true);
  assert.equal(invalid.monthlyRevenue, null);
  assert.equal(invalid.monthlyRevenueByCurrency.USD, undefined);
  const nextJanuary = await readDashboardRevenue({ kind: "company", viewer: { id: admin.id, role: "super_admin" } }, previousYear, new Date("2027-01-05T00:00Z"));
  assert.equal(nextJanuary.monthlyRevenueNeedsReview, false);
  assert.equal(nextJanuary.seasonRevenueNeedsReview, true);
  assert.equal(nextJanuary.monthlyRevenue, 50);
  await db.insert(commissionsTable).values({
    ...fixture, confirmedAt: new Date("2027-01-06T00:00Z"), currency: "NZD", universityCommissionAmount: "NaN",
  });
  const badAmount = await readDashboardRevenue({ kind: "company", viewer: { id: admin.id, role: "super_admin" } }, previousYear, new Date("2027-01-07T00:00Z"));
  assert.equal(badAmount.monthlyRevenueNeedsReview, true);
  assert.equal(badAmount.monthlyRevenue, null);
  assert.equal(badAmount.monthlyRevenueByCurrency.NZD, undefined);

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
  for (const [range, expected] of [
    ["daily", "2024-02-28"], ["weekly", "2024-02-22"],
    ["monthly", "2024-01-31"], ["yearly", "2023-12-31"],
  ] as const) {
    const dates = activityWindow(range, "2024-02-29");
    assert.equal(dates.from.toISOString(), expected + "T21:00:00.000Z");
    assert.equal(dates.to.toISOString(), "2024-02-29T21:00:00.000Z");
  }

  // Adjacent Istanbul reporting windows must account for a midnight event exactly once.
  const window = activityWindow("monthly", "2026-12-13");
  const query = new URLSearchParams({
    from: window.from.toISOString(), to: window.to.toISOString(), staffId: String(otherStaff.id),
  });
  await pool.query(`INSERT INTO entity_view_events (user_id, entity_type, entity_id, viewed_at)
    VALUES ($1, 'lead', 1, $2), ($1, 'lead', 2, $3), ($4, 'lead', 3, $2),
           ($1, 'message_thread', 4, $2), ($1, 'lead', 5, $2::timestamptz - interval '1 ms')`,
    [staff.id, window.from, window.to, otherStaff.id]);
  const { rows: [conversation, outsideBranch, unowned] } = await pool.query(
    "INSERT INTO conversations (assigned_to_id) VALUES ($1), ($2), (NULL) RETURNING id", [staff.id, otherStaff.id]);
  // Even when authored by the selected user, neither a different branch nor
  // a conversation with no attributable owner belongs to the staff report.
  await pool.query(`INSERT INTO messages (conversation_id, content, direction, sender_id, created_at)
    VALUES ($1, 'outside', 'outbound', $3, $4), ($2, 'unknown', 'outbound', $3, $4)`,
    [outsideBranch.id, unowned.id, staff.id, window.from]);
  await pool.query(`INSERT INTO messages (conversation_id, content, direction, sender_id, created_at)
    VALUES ($1, 'start', 'outbound', $2, $3), ($1, 'end', 'outbound', $2, $4),
           ($1, 'other', 'outbound', $5, $3), ($1, 'before', 'outbound', $2, $3::timestamptz - interval '1 ms')`,
    [conversation.id, staff.id, window.from, window.to, otherStaff.id]);
  const activity = await get("/api/v1/activity/summary?range=monthly&" + query, staff.cookie);
  assert.equal(activity.leadsViewed, 1);
  assert.equal(activity.messagesViewed, 1);
  const work = await get("/api/stats/kommo-summary?" + query, staff.cookie);
  assert.equal(work.outgoingMessages, 1);
  assert.equal(work.incomingMessages, 0);
  query.set("from", window.to.toISOString());
  query.set("to", activityWindow("daily", "2026-12-14").to.toISOString());
  const nextDay = await get("/api/v1/activity/summary?range=daily&" + query, staff.cookie);
  assert.equal(nextDay.leadsViewed, 1);
  assert.equal(nextDay.messagesViewed, 0);
  assert.equal((await get("/api/stats/kommo-summary?" + query, staff.cookie)).outgoingMessages, 1);
  console.log("PASS activity and message counts, leap day, exclusive period end and staff scope");

  const legacy = await get(`/api/stats/growth?season=${season}`, staff.cookie);
  assert.deepEqual(legacy[0], { name: `Dec ${previousYear}`, leads: 1, students: 0, applications: 1 });
  console.log("PASS dashboard financial grants, list counts, staff filters, season and reporting calendar.");
} finally {
  globalThis.fetch = realFetch;
  await new Promise<void>(resolve => server.close(() => resolve()));
  await feedBus.shutdown();
  await pool.end();
}
