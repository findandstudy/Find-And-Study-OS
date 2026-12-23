// Independent AST check for the staging CRM boundary. Run alongside BOTH strict
// inventories: a classification or a refreshed digest cannot by itself pass this check.
import { readFileSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const routes = "artifacts/api-server/src/routes/";
const registry = JSON.parse(read("security/legacy-role-gate-registry.json"));
const methods = new Set(["post", "put", "patch", "delete", "get", "all", "head", "route", "options"]);
const capabilities = new Set([...read("lib/db/src/schema/roles.ts")
  .matchAll(/"([a-z_]+\.[a-z_]+)"\s*:/g)].map(m => m[1]));
for (const key of ["session.self", "student.self", "inbox.member", "agency.commissions", "optional.catalog", "optional.editorial"])
  capabilities.add(key);

// These are exact method/path pairs. Tokens, signed media, public read models
// and the return from impersonation must not acquire an ambient CRM capability.
const separate = {
  "agentApplications": [
    "post /public/agent-applications/email-verification/request",
    "post /public/agent-applications/email-verification/confirm",
    "post /public/agent-applications/uploads/request-url",
    "put /public/agent-applications/uploads/local/:encoded",
    "get /public/agent-applications/options",
    "post /public/agent-applications",
    "get /public/agent-applications/:token",
    "post /public/agent-applications/:token/sign",
    "patch /public/agent-applications/:token"
  ],
  "agentOnboarding": [
    "post /agents/onboarding/verify-with-link",
    "post /agents/onboarding/resend-public"
  ],
  "agents": [
    "post /agents/me/return-to-agent"
  ],
  "catalog": [
    "get /public/countries",
    "get /catalog-options"
  ],
  "cms": [
    "get /cms/team-members",
    "get /cms/offices"
  ],
  "content": [
    "get /blog/:slug",
    "get /announcements"
  ],
  "documents": [
    "get /documents/:id/file"
  ],
  "embed": [
    "get /public/embed/:slug/website-token",
    "get /public/embed/:slug/token",
    "get /public/embed/:slug/agent-token",
    "get /public/embed/:slug/config",
    "get /public/embed/:slug/applicant-context",
    "get /public/embed/:slug/programs",
    "get /public/embed/:slug/filters",
    "post /public/embed/:slug/lead",
    "post /public/embed/:slug/lead-documents",
    "post /public/embed/:slug/apply",
    "post /public/embed/:slug/chat/session",
    "get /public/embed/:slug/chat/messages",
    "post /public/embed/:slug/chat/messages",
    "post /public/embed/:slug/chat/media",
    "get /public/embed/:slug/chat/media/:messageId/:index",
    "post /public/embed/:slug/chat/handoff",
    "get /public/embed/:slug/widget",
    "get /public/embed/embed.js"
  ],
  "health": [
    "get /healthz",
    "get /",
    "get /health"
  ],
  "leads": [
    "post /public/lead",
    "post /public/lead/:token"
  ],
  "passportRenewal": [
    "get /public/passport-renewal",
    "post /public/passport-renewal/ai-policy",
    "post /public/passport-renewal"
  ],
  "programDocumentRequirements": [
    "get /public/programs/:id/document-requirements"
  ],
  "settings": [
    "get /settings/branding",
    "get /settings/branding/logo"
  ],
  "storage": [
    "get /storage/public-branding/*filePath",
    "get /storage/public-website-assets/*filePath"
  ],
  "universities": [
    "get /universities/countries",
    "get /universities/cities",
    "get /universities/:id/logo"
  ],
  "universityOnboarding": [
    "get intakePath",
    "patch intakePath",
    "put intakePath + \"/documents\"",
    "get intakePath + \"/media/:documentId\"",
    "delete intakePath + \"/documents/:documentId\"",
    "get `${publicPath}/setup-preview`",
    "put `${publicPath}/setup-preview/documents`",
    "patch `${publicPath}/setup-preview`",
    "get intakePath + \"/ai/disclosure\"",
    "post intakePath + \"/documents/:documentId/read\"",
    "get publicPath",
    "patch publicPath",
    "put `${publicPath}/documents/:field`"
  ],
  "website": [
    "get /website/pages/:slug",
    "get /public/website/header-navigation",
    "get /public/website-forms/:slug/check",
    "post /public/website-forms/:slug/submit"
  ]
};

// These routers use independent entry points. Their full source, including mount
// guards for the isolated preview, is also covered by the inventory or tests below.
const separateRouters = new Set(["auth", "institutionAdmissions", "persona-local-panel",
  "persona-scoped-mock", "persona-team-preview", "destinations", "public-apply", "public-catalog",
  "public-web", "publicSigning", "studentRegistrationMatching", "webhooks"]);

function registrations(name, code) {
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true);
  assert.equal(source.parseDiagnostics.length, 0, name);
  const found = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "router" &&
        methods.has(node.expression.name.text)) {
      const [path, ...args] = node.arguments;
      const key = node.expression.name.text + " " + (ts.isStringLiteral(path) ? path.text : path.getText(source));
      // A comment, a call inside the handler or a middleware after a handler
      // must not satisfy the gate.
      let granted = false;
      for (const arg of args.slice(0, -1)) {
        if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) break;
        if (!ts.isCallExpression(arg) || !ts.isIdentifier(arg.expression)) continue;
        const gate = arg.expression.text;
        if (gate !== "crmAction" && gate !== "requirePermission") continue;
        assert.ok(arg.arguments.length, name + " empty guard " + key);
        if (gate === "crmAction") for (const item of arg.arguments) {
          assert.ok(ts.isStringLiteral(item) && capabilities.has(item.text), name + " unknown capability " + item.getText(source));
          if (item.text === "student.self") {
            assert.equal(name, routes + "students.ts");
            assert.ok(["get /students", "get /students/me", "get /students/:id", "get /students/:id/photo",
              "get /students/:id/photo/thumbnail", "get /students/:id/education", "get /students/:id/notes"].includes(key), key);
          }
          if (item.text.startsWith("optional.")) assert.equal(node.expression.name.text, "get");
        }
        granted = true;
      }
      found.push({ key, granted });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

test("every medium writer has independent evidence, pilot isolation and a reviewed enforcement boundary", () => {
  const writers = JSON.parse(read("security/tenant-writer-registry.json")).files;
  const medium = writers.filter(file => file.risk === "medium");
  assert.ok(medium.length > 0);
  for (const file of medium) {
    assert.notEqual(file.enforcement, "quarantine_required", file.path);
    assert.equal(file.externalPilot, "quarantine", file.path);
    assert.match(file.reviewSha256 ?? "", /^[a-f0-9]{64}$/, file.path);
    assert.ok(file.note?.length > 50, file.path);
  }
  const api = "artifacts/api-server/src/";
  assert.doesNotMatch(read(api + "lib/dataCleanup.ts"), /\b(?:import|require|truncate|delete|drop|execute|query)\b/i);
  assert.doesNotMatch(read(api + "lib/pgRateLimiter.ts"), /resetAll\s*\(/);
  assert.doesNotMatch(read(api + "routes/course-finder.ts"), /\.insert\(studentsTable\)/);
  assert.doesNotMatch(read(api + "lib/aiExtractorService.ts"), /extractedPayload:\s*\(?input\./);
});

test("a removed or ineffective action guard fails independently of source hashes", () => {
  const sample = (guard) => registrations("fixture.ts", 'router.post("/saved", ' + guard + ', handler)')[0].granted;
  assert.equal(sample('requireAuth, requireRole("admin")'), false);
  assert.equal(sample('requireAuth /* crmAction("settings.edit") */'), false);
  assert.equal(sample('() => crmAction("settings.edit")'), false);
  assert.equal(sample('crmAction("settings.edit"), requireAuth'), true);
  assert.throws(() => sample('crmAction("settings.typo")'));
  assert.throws(() => sample('crmAction("optional.catalog")'));
  assert.throws(() => sample('crmAction("student.self")'));
  assert.throws(() => registrations(routes + "students.ts", 'router.patch("/students/:id", crmAction("student.self"), handler)'));
  assert.throws(() => registrations(routes + "students.ts", 'router.get("/students/:id/follow-ups", crmAction("student.self"), handler)'));
});

test("all CRM routes use signed action guards or exact, separately reviewed entry points", t => {
  const actual = readdirSync(new URL("../" + routes, import.meta.url), {recursive:true})
    .filter(x => x.endsWith(".ts")).map(x => routes + x.replaceAll("\\","/")).sort();
  assert.deepEqual(actual, registry.files.map(x=>x.path).sort());
  let protectedCount = 0, independentCount = 0;
  for (const file of registry.files) {
    const name = basename(file.path, ".ts");
    const all = registrations(file.path, read(file.path));
    assert.equal(all.length, file.routeRegistrations, file.path);
    if (separateRouters.has(name)) {
      independentCount += all.length;
      continue;
    }
    const other = all.filter(r => !r.granted).map(r => r.key);
    assert.deepEqual(other, separate[name] ?? [], file.path);
    protectedCount += all.length - other.length;
    independentCount += other.length;
  }
  assert.equal(protectedCount + independentCount, registry.totals.routeRegistrations);
  t.diagnostic(JSON.stringify({ protectedCount, independentCount }));
});

test("legacy role, shared permission and preview middleware require bound authority on staging", () => {
  const auth = read("artifacts/api-server/src/lib/auth.ts");
  assert.match(auth, /!roles\.includes\(req\.user\.role\) \|\| \(crmRequired\(\) && !crmActionAllowed/);
  assert.match(auth, /!crmRequired\(\) \|\| crmActionAllowed\(req\.user!, \[p\]\)/);
  assert.match(read("artifacts/api-server/src/app.ts"), /createPersonaTeamPreviewAccess\(\), createPersonaTeamPreview\(\)/);
  assert.match(read("artifacts/api-server/src/lib/personaTeamPreviewAccess.ts"), /crmAction\("settings.view"\)/);
  assert.match(read(routes+"persona-scoped-mock.ts"), /await resolveSession\(req\)/);
  assert.match(read(routes+"documents.ts"), /verifyDocumentSignature\(id, exp, sig\)/);
});
