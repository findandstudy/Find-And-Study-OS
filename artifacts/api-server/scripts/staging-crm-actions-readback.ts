// Staging-only readback. No issuer key, grant, session, PII export or fixture writes.
// The production validators acquire shared row locks, hence ordinary short transactions.
import assert from "node:assert/strict";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, pool, usersTable, rolesTable } from "@workspace/db";
import { adminMfaStagingAvailable } from "../src/lib/adminMfaPolicy";
import {
  bindCrmCeiling, crmActionAllowed, crmStudentTarget, crmKeys, crmLoginAccess, crmRequired, readCrmCeiling, revalidateCrmCeiling
} from "../src/lib/crmCeiling";

async function readback() {
  assert.ok(adminMfaStagingAvailable() && crmRequired());
  const active = await db.select({
    id: usersTable.id, role: usersTable.role, branchId: usersTable.branchId,
    managingAgentId: usersTable.managingAgentId, permissionOverrides: usersTable.permissionOverrides,
    agentStaffPermissions: usersTable.agentStaffPermissions, permissions: rolesTable.permissions,
    roleName: rolesTable.name,
  }).from(usersTable).leftJoin(rolesTable, eq(rolesTable.name, usersTable.role))
    .where(and(eq(usersTable.isActive, true), isNull(usersTable.deletedAt)))
    .orderBy(asc(usersTable.id)).limit(501);
  assert.ok(active.length > 0 && active.length <= 500);
  const totals = { approved: 0, central: 0, branch: 0, agency: 0, self: 0, separateInstitution: 0, submittedSelf: 0, pendingStudent: 0, pendingInternalOrAgency: 0 };
  for (const user of active) {
    const actor = { id: user.id, role: user.role, branchId: user.branchId, managingAgentId: user.managingAgentId };
    assert.equal(crmActionAllowed(actor, ["session.self"]), false);
    assert.equal(crmStudentTarget(actor), null);
    const body = await db.transaction(tx => readCrmCeiling(tx, user));
    const live = crmKeys(user, user.roleName == null ? undefined : user.permissions);
    const grants = new Set([...live.grants, "no.such.grant"]);
    const switches = new Set([...live.switches, "no-such-switch"]);
    const bound = await bindCrmCeiling(actor, user, grants, switches);
    if (!body) {
      if (user.role !== "institution_user") assert.equal(bound, false);
      assert.equal(crmActionAllowed(actor, ["session.self"]), false);
      if (user.role === "institution_user") totals.separateInstitution++;
      else if (user.role === "student") {
        const direct = await db.transaction(tx => crmLoginAccess(tx,user,false));
        assert.equal(await db.transaction(tx => crmLoginAccess(tx,user,true)),null);
        const self = { ...actor };
        const keys = new Set([...live.grants, "users.manage_roles", "students.edit", "documents.verify"]);
        const bits = new Set(["messages"]);
        const allowed = await bindCrmCeiling(self,user,keys,bits,true);
        assert.equal(allowed,direct?.accessMode==="approved");
        if (!allowed) { totals.pendingStudent++; continue; }
        assert.deepEqual([...keys].sort(),direct?.permissions);
        assert.ok([...keys].every(k => ["dashboard.view","applications.view","documents.view","documents.upload",
          "documents.download","course_finder.access"].includes(k)));
        assert.equal(bits.size,0);
        assert.equal(crmActionAllowed(self,["student.self"]),true);
        assert.equal(crmActionAllowed(self,["users.manage_roles","students.edit","documents.verify"]),false);
        const target = crmStudentTarget(self);
        assert.ok(target && target.branch===user.branchId);
        assert.equal(crmStudentTarget(self,String(target.id+1)),null);
        assert.equal(crmStudentTarget({...self}),null);
        assert.ok(await db.transaction(tx=>revalidateCrmCeiling(tx,self,user)));
        assert.equal(await db.transaction(tx=>revalidateCrmCeiling(tx,self,{...user,branchId:null})),false);
        totals.submittedSelf++;
      }
      else totals.pendingInternalOrAgency++;
      continue;
    }
    assert.ok(bound);
    assert.deepEqual([...grants], live.grants.filter(key => body.grants.includes(key)));
    assert.deepEqual([...switches], live.switches.filter(key => body.switches.includes(key)));
    assert.equal(crmActionAllowed(actor, ["session.self"]), true);
    assert.equal(crmActionAllowed(actor, ["student.self"]), body.scope.kind === "STUDENT_SELF");
    assert.equal(crmStudentTarget({ ...actor }), null);
    if (body.scope.kind === "STUDENT_SELF") {
      const id = String(body.scope.subject);
      assert.deepEqual(crmStudentTarget(actor, id), { id: body.scope.subject, branch: body.scope.branches[0] });
      assert.equal(crmStudentTarget(actor, String(body.scope.subject + 1)), null);
      assert.equal(crmStudentTarget(actor, id + "extra"), null);
      assert.equal(crmStudentTarget(actor, [id]), null);
    } else {
      assert.equal(crmStudentTarget(actor), null);
    }
    assert.equal(crmActionAllowed(actor, ["no.such.grant"]), false);
    assert.equal(crmActionAllowed({ ...actor }, ["session.self"]), false);
    for (const key of ["dashboard.view", "settings.edit", "users.manage_roles", "finance.commissions_manage"]) {
      assert.equal(crmActionAllowed(actor, [key]), grants.has(key));
    }
    assert.ok(await db.transaction(tx => revalidateCrmCeiling(tx, actor, user)));
    actor.branchId = -1;
    assert.equal(crmStudentTarget(actor), null);
    assert.equal(crmActionAllowed(actor, ["session.self"]), false);
    actor.branchId = user.branchId;
    actor.role = "changed";
    assert.equal(crmStudentTarget(actor), null);
    assert.equal(crmActionAllowed(actor, ["session.self"]), false);
    totals.approved++;
    switch (body.scope.kind) {
      case "CENTRAL": totals.central++; break;
      case "BRANCH": totals.branch++; break;
      case "AGENCY": totals.agency++; break;
      case "STUDENT_SELF": totals.self++; break;
    }
  }
  assert.ok(totals.central && totals.branch && totals.agency && totals.self);
  console.log(JSON.stringify(totals));
}
readback().catch(() => {
  console.error("Staging action readback failed");
  process.exitCode = 1;
}).finally(() => pool.end());
