import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const routeSource = readFileSync(
  fileURLToPath(new URL("../src/routes/applications.ts", import.meta.url)),
  "utf8",
);

test("staff application list applies branch scope with only super admin global", () => {
  const listStart = routeSource.indexOf('router.get("/applications"');
  const detailStart = routeSource.indexOf('router.get("/applications/:id"');
  assert.ok(listStart >= 0 && detailStart > listStart);
  const listRoute = routeSource.slice(listStart, detailStart);

  const staffScopeStart = listRoute.indexOf("if (isStaff)");
  const studentScopeStart = listRoute.indexOf('} else if (user.role === "student")');
  assert.ok(staffScopeStart >= 0 && studentScopeStart > staffScopeStart);
  const staffScope = listRoute.slice(staffScopeStart, studentScopeStart);

  assert.doesNotMatch(staffScope, /getAssignmentVisibility|records\.view_others|applicationsTable\.agentId/);
  assert.match(staffScope, /GLOBAL_APPLICATION_STAFF_ROLES/);
  assert.match(staffScope, /applicationInStaffBranchScope/);
  assert.match(listRoute, /if \(!isStaff && user\.role !== "student"\)/);
});

test("missing or conflicting branches cannot inherit an assignee's branch", () => {
  const source = readFileSync(new URL("../src/lib/recordReadScope.ts", import.meta.url), "utf8");
  const helperStart = source.indexOf("function applicationInStaffBranchScope");
  const helperEnd = source.indexOf("\n}", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = source.slice(helperStart, helperEnd);

  assert.match(source, /GLOBAL_APPLICATION_STAFF_ROLES: ReadonlySet<string> = new Set\(\["super_admin"\]\)/);
  assert.match(helper, /if \(!visibleBranchIds\.length\) return sql`false`/);
  assert.match(helper, /inArray\(applicationsTable\.branchId, visibleBranchIds\)/);
  assert.match(helper, /scoped_student\.deleted_at IS NULL/);
  assert.match(helper, /scoped_student\.branch_id = \$\{applicationsTable\.branchId\}/);
  assert.doesNotMatch(helper, /isNull\(applicationsTable\.branchId\)|application_assignee|student_assignee|branch_staff/);
});

test("staff application detail uses the same branch visibility policy", () => {
  const detailStart = routeSource.indexOf('router.get("/applications/:id"');
  const patchStart = routeSource.indexOf('router.patch("/applications/:id"');
  assert.ok(detailStart >= 0 && patchStart > detailStart);
  const detailRoute = routeSource.slice(detailStart, patchStart);

  assert.doesNotMatch(detailRoute, /isAgentSourcedAndBlockedForStaff|records\.view_others/);
  assert.match(detailRoute, /applicationInStaffBranchScope/);
  assert.match(detailRoute, /if \(!isStaff\)/);
});

test("staff application notes use the same branch read visibility", () => {
  const notesStart = routeSource.indexOf('async function lockNoteApplication(');
  const notesEnd = routeSource.indexOf('router.post("/applications/:id/notes"');
  assert.ok(notesStart >= 0 && notesEnd > notesStart);
  const notesRoute = routeSource.slice(notesStart, notesEnd);

  assert.doesNotMatch(notesRoute, /isAgentSourcedAndBlockedForStaff|records\.view_others/);
  assert.match(notesRoute, /eq\(studentsTable\.branchId, applicationsTable\.branchId\)/);
  assert.match(notesRoute, /user\.branchId !== app\.branchId/);
  assert.match(notesRoute, /currentApplicationAgencyAuthority/);
  assert.match(notesRoute, /lockNoteApplication\(tx, req, id\)/);
  assert.match(notesRoute, /Application not found/);
});
