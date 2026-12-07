import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");

const { db, pool, usersTable, studentsTable, leadsTable, universitiesTable, applicationsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() db, current_user role")).rows[0], { db: "fasos_apply_local", role: "fas_migrator" });
const { default: app } = await import("../src/app");
const { createSession } = await import("../src/lib/replitAuth");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const origin = "http://127.0.0.1:" + address.port;
const tag = randomUUID().slice(0, 8);
const season = "2098";
try {
  const [owner, teammate] = await db.insert(usersTable).values(["super_admin", "staff"].map((role, i) => ({
    email: "filters-" + tag + "-" + i + "@example.test", role, isActive: true,
  }))).returning();
  const session = await createSession({ access_token: "synthetic", user: { ...owner, replitId: "filters-" + tag, language: "en" } }, owner.id);
  const cookie = "sid=" + session;
  const countries = ["Malta", "Latvia", "Turkey"];
  const nationalities = ["Egypt", "Pakistan", "Tunisia"];
  const people = [teammate.id, null, owner.id];
  const stages = ["inquiry", "submitted", "rejected"];
  const levels = ["Bachelor", "Master", "Ph.D"];
  const intakes = ["Feb, Sep", "Jan", "Dec"];
  const leadStatuses = ["new", "contacted", "lost"];
  const studentStatuses = ["active", "application_made", "rejected"];
  const sources = ["Website, partner", "WhatsApp", "Instagram"];
  const universities = await db.insert(universitiesTable).values(countries.map((country, i) => ({
    country, name: "Filter university " + tag + " " + i,
  }))).returning();
  const students = await db.insert(studentsTable).values(nationalities.map((nationality, i) => ({
    firstName: "Fixture", lastName: tag, season, nationality, status: studentStatuses[i], assignedToId: people[i],
  }))).returning();
  const leads = await db.insert(leadsTable).values(sources.map((source, i) => ({
    firstName: "Fixture", lastName: tag, season, source, status: leadStatuses[i], assignedToId: people[i],
    interestedCountry: i === 0 ? "Malta, Latvia" : countries[i],
  }))).returning();
  const applications = await db.insert(applicationsTable).values(students.map(({ id }, i) => ({
    studentId: id, universityId: universities[i].id, universityName: universities[i].name,
    country: countries[i], stage: stages[i], level: levels[i], intake: intakes[i], season,
    assignedToId: null, // Must use the existing inheritance from the linked student.
  }))).returning();

  async function get(area: string, filters: Record<string, string[]>, extra: Record<string, string> = {}, authenticated = true) {
    const params = new URLSearchParams({ season, search: tag, filterValues: JSON.stringify(filters), ...extra });
    const response = await fetch(origin + "/api/" + area + "?" + params, { headers: authenticated ? { cookie } : {} });
    return { status: response.status, body: await response.json() as { data: { id: number }[]; meta: { total: number; facets: Record<string, string[]> } } };
  }
  async function rows(area: string, filters: Record<string, string[]>, expected: number[], extra?: Record<string, string>) {
    const result = await get(area, filters, extra);
    assert.equal(result.status, 200, area + " status");
    assert.equal(result.body.meta.total, expected.length, area + " total");
    assert.deepEqual(result.body.data.map(item => item.id).sort(), expected.sort(), area + " rows");
    return result.body.meta.facets;
  }
  const appIds = applications.map(row => row.id);
  for (const [key, values] of Object.entries({
    stage: stages, level: levels, universityId: universities.map(row => String(row.id)), country: countries,
    intake: ["Sep", "Jan", "Dec"], assignment: [String(teammate.id), "unassigned", "mine"],
  })) {
    const facets = await rows("applications", { [key]: values.slice(0, 2) }, appIds.slice(0, 2));
    assert.ok(facets.intakes.includes("Feb") && facets.intakes.includes("Dec"));
  }
  await rows("applications", { stage: stages.slice(0, 2), country: ["Latvia", "Turkey"] }, [appIds[1]]);
  await rows("applications", { stage: stages.slice(0, 2) }, [appIds[0]], { stage: stages[0] });
  const paged = await get("applications", { stage: stages.slice(0, 2) }, { page: "2", limit: "1", includeFacets: "0" });
  assert.deepEqual([paged.status, paged.body.meta.total, paged.body.data.length], [200, 2, 1]);

  for (const [key, values] of Object.entries({ status: studentStatuses, nationality: nationalities, assignment: [String(teammate.id), "unassigned", "mine"] })) {
    const facets = await rows("students", { [key]: values.slice(0, 2) }, students.slice(0, 2).map(row => row.id));
    assert.ok(facets.nationalities.includes("Tunisia"));
  }
  for (const [key, values] of Object.entries({ status: leadStatuses, source: sources, country: ["Latvia", "Malta", "Turkey"], assignment: [String(teammate.id), "unassigned", "mine"] })) {
    const facets = await rows("leads", { [key]: values.slice(0, 2) }, leads.slice(0, 2).map(row => row.id));
    assert.ok(facets.countries.includes("Turkey"));
  }
  await rows("leads", {}, [leads[0].id], { source: sources[0] });
  assert.equal((await get("applications", { universityId: ["1x"] })).status, 400);
  assert.equal((await get("students", { status: ["", "active"] })).status, 400);
  assert.equal((await get("leads", { source: [sources[0]] }, {}, false)).status, 401);
  console.log("PASS record multi-filters, scoped facets, legacy queries and pagination");
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
}
process.exit(0);
