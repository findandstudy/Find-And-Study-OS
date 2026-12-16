import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Script } from "node:vm";
import { randomUUID, createHmac } from "node:crypto";
import { once } from "node:events";
import { eq } from "drizzle-orm";
assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const [key, value] of Object.entries({ ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false" })) assert.equal(process.env[key], value);
const { db, pool, countriesTable, universitiesTable, programsTable, studentsTable, usersTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() db,current_user role")).rows[0], { db: "fasos_apply_local", role: "fas_migrator" });
process.env.EMBED_TOKEN_SECRET ??= "SYNTHETIC_NATIONALITY_" + randomUUID();
const { default: app } = await import("../src/app");
const { createSession } = await import("../src/lib/replitAuth");
const { feedBus } = await import("../src/lib/feedBus");
const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
const origin = `http://127.0.0.1:${(server.address() as any).port}`;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url, options) => { assert.equal(new URL(String(url)).origin, origin); return realFetch(url, options); }) as typeof fetch;
const checks: string[] = [], tag = randomUUID().slice(0, 8);
const check = (name: string, actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected, name); checks.push(name); };
async function get(path: string, cookie?: string, headers: Record<string, string> = {}) {
  const response = await fetch(origin + path, { headers: { ...headers, ...(cookie ? { cookie } : {}) } });
  return { status: response.status, body: await response.json() as any, cache: response.headers.get("cache-control") };
}
try {
  for (const [name, code] of [["Türkiye", "TR"], ["Pakistan", "PK"]]) await db.insert(countriesTable).values({ name, code }).onConflictDoNothing();
  const past = new Date(Date.now() - 86400000), future = new Date(Date.now() + 86400000);
  const candidates: Array<{ kind: string; accepted: unknown; expiry: Date; policy: string }> = [
    { kind: "reject", accepted: ["TR"], expiry: future, policy: "restricted" },
    { kind: "accept", accepted: ["PK"], expiry: future, policy: "restricted" },
    { kind: "unknown", accepted: [], expiry: future, policy: "unknown" },
    { kind: "stale", accepted: ["TR"], expiry: past, policy: "restricted" },
    { kind: "malformed", accepted: ["INVALID"], expiry: future, policy: "restricted" },
  ];
  const ids: Record<string, number> = {};
  const legacyTypes: Record<string, string> = { reject: "private", unknown: "Özel" };
  for (const candidate of candidates) {
    const [uni] = await db.insert(universitiesTable).values({ name: `TEST Nat ${candidate.kind} ${tag}`, country: "Türkiye", city: "TEST City", universityType: legacyTypes[candidate.kind] ?? "Private", isActive: true, status: "open", nationalityPolicy: candidate.policy, acceptedNationalityCodes: candidate.accepted as string[], admissionSourceUrl: "https://example.org/admissions", admissionVerifiedAt: past, admissionValidUntil: candidate.expiry }).returning();
    ids[candidate.kind] = uni.id;
    await db.insert(programsTable).values({ universityId: uni.id, name: `TEST Nat ${tag}`, degree: `TEST-NAT-${tag}`, language: "English", tuitionFee: candidate.kind === "reject" ? 999999 : 100, currency: "USD", isActive: true });
  }
  const base = `/api/course-finder?scope=public&search=${tag}`;
  let x = await get(base + "&applicationSearch=1");
  check("mandatory nationality", [x.status, x.body.error], [422, "NATIONALITY_REQUIRED"]);
  x = await get(base + "&applicationSearch=0&nationalityCode=PK"); check("ambiguous search mode rejected", x.status, 400);
  x = await get(base + "&applicationSearch=1&nationalityCode=XX"); check("unknown catalog code rejected", x.status, 400);
  x = await get(base + "&applicationSearch=1&nationalityCode=PK&nationalityCode=TR"); check("array query rejected", x.status, 400);
  x = await get(base); check("informational catalog preserved", [x.status, x.body.meta.total], [200, 5]);
  check("course finder cards use the catalogue type for legacy spellings", [...new Set(x.body.data.map((program: { universityType: string }) => program.universityType))], ["Private"]);
  x = await get(base + "&universityType=Private");
  check("selecting Private includes legacy and canonical records", [x.status, x.body.meta.total], [200, 5]);
  x = await get(`/api/course-finder/filters?scope=public&search=${tag}`);
  check("course finder lists the catalogue type once", [x.status, x.body.universityTypes], [200, ["Private"]]);
  x = await get(`/api/universities/${ids.reject}`);
  check("university detail resolves the legacy type to the catalogue option", [x.status, x.body.universityType], [200, "Private"]);
  x = await get(base + "&applicationSearch=1&nationalityCode=PK");
  check("only current verified exclusion hidden before count", [x.status, x.body.meta.total], [200, 4]);
  check("unknown stale malformed remain reviewable", x.body.data.map((p: any) => p.universityId).sort((a: number, b: number) => a - b), [ids.accept, ids.unknown, ids.stale, ids.malformed].sort((a, b) => a - b));
  x = await get(base + "&applicationSearch=1&nationalityCode=TR&limit=1"); check("nationality-specific pagination", [x.body.meta.total, x.body.data.length], [4, 1]);
  x = await get(`/api/course-finder/filters?scope=public&level=TEST-NAT-${tag}&applicationSearch=1&nationalityCode=PK`);
  check("facets share exclusion", x.body.universities.map((u: any) => u.id).sort((a: number, b: number) => a - b), [ids.accept, ids.unknown, ids.stale, ids.malformed].sort((a, b) => a - b));
  check("blocked tuition cannot inflate fee facet", x.body.feeRange.max, 100);
  await db.update(universitiesTable).set({ admissionValidUntil: past }).where(eq(universitiesTable.id, ids.reject));
  x = await get(base + "&applicationSearch=1&nationalityCode=PK"); check("policy expiry invalidates old exclusion before cache", x.body.meta.total, 5);
  await db.update(universitiesTable).set({ admissionValidUntil: future }).where(eq(universitiesTable.id, ids.reject));
  x = await get(base + "&applicationSearch=1&nationalityCode=PK"); check("current exclusion restored without cache mixing", x.body.meta.total, 4);
  const [user] = await db.insert(usersTable).values({ email: `nationality-${tag}@findandstudy.com`, role: "student", firstName: "TEST", lastName: "Nationality", isActive: true, emailVerified: true }).returning();
  const [student] = await db.insert(studentsTable).values({ userId: user.id, firstName: "TEST", lastName: "Nationality", nationality: "Pakistani" }).returning();
  const sid = await createSession({ access_token: "synthetic", user: { ...user, replitId: `test-${user.id}`, language: "en" } }, user.id);
  const cookie = `sid=${sid}`;
  x = await get("/api/course-finder/applicant-context", cookie);
  check("actual student's own nationality reused", [x.status, x.body.nationalityCode, x.body.source, x.body.authorizationEffect], [200, "PK", "student", "NONE"]);
  check("private context never cached", x.cache, "private, no-store");
  check("context excludes personal record fields", Object.keys(x.body).sort(), ["schemaVersion", "authorizationEffect", "nationalityCode", "source", "countries"].sort());
  x = await get(base + "&applicationSearch=1&nationalityCode=TR", cookie); check("declaration cannot override current profile", x.body.meta.total, 4);
  check("known profile specifically filters TR-only institution", x.body.data.some((p: any) => p.universityId === ids.reject), false);
  x = await get(`/api/course-finder/applicant-context?studentId=${student.id}`); check("anonymous student id forbidden", x.status, 401);
  const [other] = await db.insert(studentsTable).values({ firstName: "TEST", lastName: "Other", nationality: "Turkish" }).returning();
  x = await get(`/api/course-finder/applicant-context?studentId=${other.id}`, cookie); check("student cannot read another student", x.status, 404);
  await db.update(studentsTable).set({ nationality: null }).where(eq(studentsTable.id, student.id));
  x = await get(base + "&applicationSearch=1", cookie); check("cleared nationality not resurrected", x.status, 422);
  x = await get(base + "&applicationSearch=1&nationalityCode=PK", cookie); check("new declaration is preview only", x.status, 200);
  check("search never writes declaration to profile", (await db.select({ nationality: studentsTable.nationality }).from(studentsTable).where(eq(studentsTable.id, student.id)))[0].nationality, null);
  await db.update(universitiesTable).set({ isActive: false }).where(eq(universitiesTable.id, ids.reject));
  x = await get(base + "&applicationSearch=1&nationalityCode=PK"); check("catalogue visibility cannot bypass a verified restriction on an inactive institution", x.body.data.some((p: any) => p.universityId === ids.reject), false);
  await db.update(universitiesTable).set({ isActive: true }).where(eq(universitiesTable.id, ids.reject));
  const { agentsTable, leadsTable, embedWidgetsTable,branchesTable,agentBranchesTable } = await import("@workspace/db");
  async function actor(role: string, extra: Record<string, unknown> = {}) {
    const [u] = await db.insert(usersTable).values({ email: `nat-${role}-${randomUUID()}@findandstudy.com`, role, firstName: "TEST", lastName: "SCOPE", isActive: true, emailVerified: true, ...extra }).returning();
    const session = await createSession({ access_token: "synthetic", user: { ...u, replitId: `test-${u.id}`, language: "en" } }, u.id);
    return { user: u, cookie: `sid=${session}` };
  }
  const agent = await actor("agent");
  const [agency] = await db.insert(agentsTable).values({ userId: agent.user.id, firstName: "TEST", lastName: "AGENCY", status: "active", country: "Türkiye" }).returning();
  const [branch] = await db.insert(branchesTable).values({ name:"TEST applicant branch "+tag }).returning();
  await db.insert(agentBranchesTable).values({ branchId:branch.id,agentId:agency.id });
  const [owned] = await db.insert(studentsTable).values({ branchId:branch.id, firstName: "TEST", lastName: "AGENCY", agentId: agency.id, nationality: "Pakistani" }).returning();
  x = await get(`/api/course-finder/applicant-context?studentId=${owned.id}`, agent.cookie); check("agent uses applicant nationality not agency country", [x.status, x.body.nationalityCode], [200, "PK"]);
  x = await get(`/api/course-finder/applicant-context?studentId=${other.id}`, agent.cookie); check("agent outside student denied", x.status, 404);
  await db.update(studentsTable).set({ agentId: null }).where(eq(studentsTable.id, owned.id));
  x = await get(`/api/course-finder/applicant-context?studentId=${owned.id}`, agent.cookie); check("detached agency access immediately denied", x.status, 404);
  await db.update(studentsTable).set({ agentId: agency.id }).where(eq(studentsTable.id, owned.id));
  await db.update(agentsTable).set({ status: "inactive" }).where(eq(agentsTable.id, agency.id));
  x = await get(`/api/course-finder/applicant-context?studentId=${owned.id}`, agent.cookie);
  check("inactive agency denied at membership check before applicant lookup", x.status, 403);
  check("inactive agency cannot borrow cached visibility", Object.hasOwn(x.body, "nationalityCode"), false);
  await db.update(agentsTable).set({ status: "active" }).where(eq(agentsTable.id, agency.id));
  const agencyStaff = await actor("agent_staff", { managingAgentId: agency.id, agentStaffPermissions: ["course_finder"] });
  x = await get(`/api/course-finder/applicant-context?studentId=${owned.id}`, agencyStaff.cookie); check("agency staff needs subject read permission", x.status, 403);
  await db.update(usersTable).set({ agentStaffPermissions: ["course_finder", "students", "leads"] }).where(eq(usersTable.id, agencyStaff.user.id));
  x = await get(`/api/course-finder/applicant-context?studentId=${owned.id}`, agencyStaff.cookie); check("authorized agency staff uses current subject", [x.status, x.body.nationalityCode], [200, "PK"]);
  const [lead] = await db.insert(leadsTable).values({ branchId:branch.id, firstName: "TEST", lastName: "LEAD", nationality: "Pakistani", country: "Türkiye", agentId: agency.id }).returning();
  x = await get(`/api/course-finder/applicant-context?leadId=${lead.id}`, agent.cookie); check("authorized lead uses nationality distinct from residence", [x.status, x.body.nationalityCode, x.body.source], [200, "PK", "lead"]);
  x = await get(`/api/course-finder/applicant-context?leadId=${lead.id}`, cookie); check("student cannot claim a lead context", x.status, 403);
  x = await get(`/api/course-finder/applicant-context?leadId=${lead.id}&studentId=${owned.id}`, agent.cookie); check("ambiguous actual subjects rejected", x.status, 400);
  const { getEmbedSigningSecret } = await import("../src/lib/embedSigningSecret");
  const { createEmbedLeadDocumentSessionToken } = await import("../src/lib/embedLeadDocumentSession");
  const [widget] = await db.insert(embedWidgetsTable).values({ name: `TEST Nat ${tag}`, slug: `test-nat-${tag}`, mode: "course_finder", isActive: true, allowedDomains: ["example.invalid"], presetFilters: { universityIds: Object.values(ids) } }).returning();
  const payload = Buffer.from(JSON.stringify({ slug: widget.slug, exp: Date.now() + 600000, jti: randomUUID() })).toString("base64url");
  const token = payload + "." + createHmac("sha256", getEmbedSigningSecret()).update(payload).digest("base64url");
  const embed = `/api/public/embed/${widget.slug}`;
  const previewAdmin = await actor("super_admin");
  const previewPath = `/api/embed/widgets/${widget.id}/preview`;
  const previewHeaders = { "Sec-Fetch-Site": "same-origin" };
  const previewHtml = await fetch(origin + previewPath, { headers: { Cookie: previewAdmin.cookie } });
  check("staff can open the restricted widget preview", previewHtml.status, 200);
  check("widget preview is never cached", previewHtml.headers.get("cache-control"), "private, no-store");
  assert.match(await previewHtml.text(), /Read-only preview.*Applications and form submissions are disabled/);
  check("anonymous users cannot open the panel preview", (await fetch(origin + previewPath)).status, 401);
  x = await get(embed + "/programs?catalogue=1&panelPreview=1", undefined, previewHeaders);
  check("preview flag without staff session is forbidden", x.status, 403);
  x = await get(embed + "/programs?catalogue=1&panelPreview=1", previewAdmin.cookie, { "Sec-Fetch-Site": "cross-site" });
  check("panel preview cannot disclose read results to cross-site callers", x.status, 403);
  x = await get(embed + "/programs?catalogue=1&panelPreview=1", previewAdmin.cookie, previewHeaders);
  check("same-origin staff preview preserves the widget preset scope", [x.status, x.body.meta?.total], [200, 5]);
  x = await get(embed + "/filters?catalogue=1&panelPreview=1", previewAdmin.cookie, previewHeaders);
  check("staff preview can read the same search facets", [x.status, x.body.universities?.some((u: any) => u.id === ids.reject)], [200, true]);
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true });
    try {
      const context = await browser.newContext();
      await context.addCookies([{ name: "sid", value: previewAdmin.cookie.slice("sid=".length), url: origin }]);
      await context.route("**/*", route => {
        if (new URL(route.request().url()).origin !== origin) return route.abort();
        return route.continue();
      });
      const page = await context.newPage();
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() !== "GET") writes.push(request.method());
      });
      await page.goto(origin + previewPath);
      const search = page.getByPlaceholder("Search programs...");
      await page.getByText("5 programs found", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: /Apply Now/ }).first().isEnabled(), false);
      await search.fill("no-such-synthetic-preview-programme");
      await page.getByText("No programs match your search criteria", { exact: true }).waitFor();
      check("real browser preview searches the restricted catalogue without sending forms", writes, []);
    } finally {
      await browser.close();
    }
  }
  x = await get(embed + "/programs?nationalityCode=PK"); check("embed search token gate retained", x.status, 403);
  x = await get(embed + "/programs?catalogue=1"); check("embed catalogue also requires a token", x.status, 403);
  x = await get(embed + `/programs?t=${token}`); check("embed search must declare catalogue or applicant nationality", x.status, 422);
  x = await get(embed + `/programs?t=${token}&catalogue=1`); check("embed catalogue is available within widget presets", [x.status, x.body.meta?.total], [200, 5]);
  x = await get(embed + `/filters?t=${token}&catalogue=1`); check("embed catalogue facets include unfiltered widget programmes", [x.status, x.body.universities?.some((u: any) => u.id === ids.reject)], [200, true]);
  x = await get(embed + `/programs?t=${token}&catalogue=1&applicationSearch=1`); check("ambiguous embed catalogue mode is rejected", x.status, 400);
  x = await get(embed + `/filters?t=${token}&catalogue=1&nationalityCode=PK`); check("embed catalogue mode rejects a simultaneous nationality", x.status, 400);
  x = await get(embed + `/programs?t=${token}&nationalityCode=PK`); check("embed search shares current exclusion", [x.status, x.body.meta.total], [200, 4]);
  x = await get(embed + `/filters?t=${token}&nationalityCode=PK`); check("embed facets share current exclusion", x.body.universities.some((u: any) => u.id === ids.reject), false);
  x = await get(embed + `/applicant-context?t=${token}&studentId=${owned.id}`); check("embed cannot select arbitrary student context", x.status, 400);
  await db.update(leadsTable).set({ source: `embed:${widget.slug}` }).where(eq(leadsTable.id, lead.id));
  const documentSession = createEmbedLeadDocumentSessionToken(getEmbedSigningSecret(), widget.slug, lead.id);
  x = await get(embed + `/applicant-context?t=${token}`, undefined, { "x-embed-document-session": documentSession }); check("signed widget lead nationality reused", [x.status, x.body.nationalityCode, x.body.source], [200, "PK", "lead"]);
  x = await get(embed + `/programs?t=${token}&nationalityCode=TR`, undefined, { "x-embed-document-session": documentSession }); check("widget declaration cannot override signed lead", x.body.data.some((p: any) => p.universityId === ids.reject), false);
  x = await get(embed + `/programs?t=${token}&catalogue=1`, undefined, { "x-embed-document-session": documentSession }); check("catalogue cannot broaden a verified lead search", [x.status, x.body.meta?.total], [200, 4]);
  await db.update(leadsTable).set({ source: "different-source" }).where(eq(leadsTable.id, lead.id));
  x = await get(embed + `/applicant-context?t=${token}`, undefined, { "x-embed-document-session": documentSession }); check("signed session still binds current widget source", x.status, 403);
  x = await get(embed + `/programs?t=${token}&catalogue=1`, undefined, { "x-embed-document-session": documentSession }); check("catalogue still rejects stale lead bindings", x.status, 403);
  const htmlResponse = await fetch(origin + embed + `/widget?t=${token}`);
  check("actual widget renders", htmlResponse.status, 200);
  const html = await htmlResponse.text();
  const fixtures = process.env.NATIONALITY_FIXTURE_DIR ?? "/tmp";
  await writeFile(join(fixtures, "nationality-search-widget.html"), html);
  for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1]);
  check("generated widget has first nationality control", html.includes('id="ew-f-nationality"') && html.includes("NS.nationality"), true);
  const catalogResponse = await get("/api/course-finder/applicant-context");
  await writeFile(join(fixtures, "nationality-search-catalog.json"), JSON.stringify(catalogResponse.body.countries));
  for (const mode of ["course_finder", "combined", "lead_form", "application_only"] as const) {
    await db.update(embedWidgetsTable).set({ mode }).where(eq(embedWidgetsTable.id, widget.id));
    const response = await fetch(origin + embed + `/widget?t=${token}`);
    check(`${mode} generated successfully`, response.status, 200);
    const generated = await response.text();
    for (const script of generated.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1]);
    await writeFile(join(fixtures, `nationality-search-widget-${mode}.html`), generated);
    if(mode === "course_finder" || mode === "combined") {
      const arabic = await fetch(origin + embed + `/widget?t=${token}&lang=ar`);
      check(`${mode} Arabic generated successfully`, arabic.status, 200);
      const arabicHtml = await arabic.text();
      for (const script of arabicHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script[1]);
      await writeFile(join(fixtures, `nationality-search-widget-${mode}-ar.html`), arabicHtml);
    }
  }
  console.log(JSON.stringify({ passed: checks.length, checks, externalRequests: 0 }));
} finally {
  globalThis.fetch = realFetch;
  await new Promise<void>(resolve => server.close(() => resolve()));
  await feedBus.shutdown(); await pool.end();
}
