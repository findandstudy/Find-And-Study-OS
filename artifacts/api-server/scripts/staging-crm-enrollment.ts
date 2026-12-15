// Offline staging-only enrollment. Never export the issuer key, user data or a database URL.
// Run the same code with --preview first. Only the exact reviewed snapshot may commit.
import assert from "node:assert/strict";
import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, pool, rolesTable, usersTable, branchesTable, studentsTable, agentsTable, agentBranchesTable } from "@workspace/db";
import { canonicalJson } from "../src/lib/jsonCanonical";
import { adminMfaStagingAvailable } from "../src/lib/adminMfaPolicy";
import {
  tenant,organization,crmKeys,packageKey,packageBytes,packageCapabilities,packageDigest,
  bindCrmCeiling,revalidateCrmCeiling,crmActionAllowed,crmRequired,crmLoginAccess,pendingStudentProfile,pendingSelfRoute,
  signedPackage,readCrmCeiling,currentCrmScope,type CrmCeiling,
} from "../src/lib/crmCeiling";

function uuid() {
  const bytes=randomBytes(16);
  bytes.writeUIntBE(Date.now(),0,6);
  bytes[6]=(bytes[6]&15)|112;
  bytes[8]=(bytes[8]&63)|128;
  return bytes.toString("hex").replace(/^(........)(....)(....)(....)(............)$/,"$1-$2-$3-$4-$5");
}
const issuer="staging-crm-enrollment-v1";
const migration= "01a1c851-cdc5-7a1c-b716-f46b6636d428";
const operator=  "01a1c851-cdc5-7a1c-b716-f46b6636d429";
const action=process.argv[2];
const rollback=new Error("rollback preview");
let phase="environment";
let summary:Record<string,unknown>|undefined;
async function main() {
  assert.ok(["--preview","--commit","--verify","--fixture"].includes(action));
  const fixture=action==="--fixture";
  if (fixture) {
    assert.equal(process.env.NODE_ENV,"test");
    assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
    assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  } else { assert.ok(adminMfaStagingAvailable()); assert.ok(crmRequired()); }
  const key=action==="--verify" ? null : createPrivateKey(readFileSync(0));
  await db.transaction(async tx=>{
    await tx.execute(sql`set local statement_timeout='8s'`);
    await tx.execute(sql`set local lock_timeout='2s'`);
    const target=await tx.execute(sql`select current_database() as db, current_user as actor, inet_server_port() as port`);
    assert.deepEqual(target.rows[0],fixture?{db:"fasos_apply_local",actor:"fas_migrator",port:5433}:
      {db:"fasos_staging",actor:"fas_app",port:5432});
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${issuer},0))`);
    await tx.execute(sql`select set_config('app.tenant_id',${tenant},true)`);
    if (fixture) {
      phase="fixture";
      const [office,other]=await tx.insert(branchesTable).values([{name:uuid()},{name:uuid()}]).returning();
      const identity=()=>({firstName:"TEST",lastName:"Enrollment",email:uuid()+"@example.invalid"});
      const [student,agent]=await tx.insert(usersTable).values([
        {...identity(),role:"student",isActive:true,emailVerified:true},{...identity(),role:"agent",isActive:true},
        {...identity(),role:"staff",isActive:true,branchId:office.id,permissionOverrides:{"students.edit":false}},
        {...identity(),role:"super_admin",isActive:true},
      ]).returning();
      await tx.insert(studentsTable).values({...identity(),userId:student.id,email:student.email,branchId:office.id});
      const [agency]=await tx.insert(agentsTable).values({...identity(),companyName:"TEST",userId:agent.id,status:"active",accessTier:"full"}).returning();
      await tx.insert(agentBranchesTable).values({agentId:agency.id,branchId:other.id});
      await tx.insert(usersTable).values({...identity(),role:"agent_staff",isActive:true,
        managingAgentId:agency.id,agentStaffPermissions:["students","documents"],permissionOverrides:{documents:false}});
    }
    phase="scope";
    const existing=(await tx.execute(sql`select id from tenants where id=${tenant} for share`)).rows.length;
    assert.equal(existing,action==="--verify"?1:0);
    const branches=await tx.execute<{id:number}>(sql`select id from branches where archived_at is null order by id for share`);
    if (!fixture) assert.equal(branches.rows.length,2);
    if (!existing) {
      phase="organization";
      await tx.execute(sql`insert into tenants(id,slug,legal_name,display_name,status,home_region,default_timezone)
        values(${tenant},'find-and-study-crm-staging','Find & Study CRM','Find & Study CRM','ACTIVE','EU','Europe/Istanbul')`);
      await tx.execute(sql`insert into organizations(id,tenant_id,legal_name,display_name,organization_type,status)
        values(${organization},${tenant},'Find & Study CRM','Find & Study CRM','OPERATING_ENTITY','ACTIVE')`);
      for (const branch of branches.rows) {
        await tx.execute(sql`insert into tenant_organization_legacy_branches(tenant_id,organization_id,legacy_branch_id)
          values(${tenant},${organization},${branch.id})`);
      }
      // A non-interactive migration identity with no login, grant or role. It cannot impersonate a human.
      await tx.execute(sql`insert into principals(id,principal_type,issuer,subject,status)
        values(${migration},'SERVICE',${issuer},'enrollment-receipts','ACTIVE')`);
      await tx.execute(sql`insert into memberships(id,tenant_id,organization_id,principal_id,status)
        values(${operator},${tenant},${organization},${migration},'ACTIVE')`);
    }
    phase="accounts";
    const users=await tx.select({id:usersTable.id,role:usersTable.role,branchId:usersTable.branchId,
      managingAgentId:usersTable.managingAgentId,permissionOverrides:usersTable.permissionOverrides,
      agentStaffPermissions:usersTable.agentStaffPermissions}).from(usersTable)
      .where(and(eq(usersTable.isActive,true),isNull(usersTable.deletedAt))).orderBy(asc(usersTable.id)).for("share");
    if (!fixture) assert.equal(users.length,30);
    const facts:unknown[]=[];
    let accounts=0,staff=0,partners=0,self=0,overlay=0,grants=0,switches=0,existingPortal=0;
    for (const user of users) {
      phase="binding-"+user.role;
      if (fixture) {
        const profile=await pendingStudentProfile(tx,user);
        const pending=await crmLoginAccess(tx,user,false);
        assert.deepEqual(pending, user.role==="student" ?
          {accessMode:"self_read_only",permissions:[],agentStaffPermissions:[]} : null);
        assert.equal(await crmLoginAccess(tx,user,true),null);
        if (user.role==="student") {
          assert.ok(profile);
          assert.ok(!("passportNumber" in profile) && !("branchId" in profile) && !("agentId" in profile));
          assert.equal(pendingSelfRoute("GET","/api/students/me",false),true);
          for (const path of ["/api/students/1","/api/students","/api/students/me/journey","/api/documents"])
            assert.equal(pendingSelfRoute("GET",path,false),false);
          assert.equal(pendingSelfRoute("PUT","/api/students/me",false),false);
          assert.equal(pendingSelfRoute("GET","/api/students/me",true),false);
          await tx.execute(sql`update users set email_verified=false where id=${user.id}`);
          assert.equal(await pendingStudentProfile(tx,user),null);
          await tx.execute(sql`update users set email_verified=true where id=${user.id}`);
        } else assert.equal(profile,null);
      }
      const p=await tx.execute<{id:string; issuer:string}>(sql`select id,issuer from principals
        where legacy_user_id=${user.id} and status='ACTIVE' and risk_state='NORMAL' and principal_type='HUMAN' for share`);
      const prior=p.rows[0];
      if (user.role==="institution_user") {
        assert.ok(prior && prior.issuer!==issuer);existingPortal++;continue;
      }
      const scope=await currentCrmScope(tx,user);
      assert.ok(scope);
      const principal=prior?.id??uuid();
      const [role]=await tx.select({perms:rolesTable.permissions}).from(rolesTable)
        .where(eq(rolesTable.name,user.role)).for("share");
      const permissions=crmKeys(user,role?.perms);
      const known=!!prior && prior.issuer!==issuer;
      if (known) {assert.equal(scope.kind,"CENTRAL");overlay++;}
      else if (scope.kind==="AGENCY") partners++;
      else if (scope.kind==="STUDENT_SELF") self++;
      else staff++;
      const internal=!known && (scope.kind==="BRANCH"||scope.kind==="CENTRAL");
      const snapshot={user:user.id,role:user.role,branch:user.branchId,managingAgent:user.managingAgentId,scope,...permissions};
      facts.push(snapshot);
      if (!existing) {
        if (!prior) await tx.execute(sql`insert into principals(id,principal_type,issuer,subject,legacy_user_id,status)
          values(${principal},'HUMAN',${issuer},${principal},${user.id},'ACTIVE')`);
        const body:CrmCeiling={kind:"crm_ceiling_v1",tenant,organization,principal,packageId:uuid(),
          membership:internal?uuid():null,assignment:internal?uuid():null,...snapshot};
        const checksum=packageDigest(body);
        const signature=sign(null,packageBytes(body),key!).toString("base64url");
        assert.ok(signedPackage(body,signature));
        const roleId=uuid();
        const scopeType=scope.kind==="BRANCH"?"LEGACY_BRANCH":"ORGANIZATION";
        phase="ceiling-"+scope.kind;
        await tx.execute(sql`insert into role_definitions(id,key,display_name,purpose,principal_type,status)
          values(${roleId},${packageKey(principal)},'Staging CRM ceiling',${scope.kind},'HUMAN','ACTIVE')`);
        await tx.execute(sql`insert into role_package_versions
          (id,role_definition_id,version_number,status,default_scope_type,constraint_document,checksum,effective_at)
          values(${body.packageId},${roleId},1,'ACTIVE',${scopeType},${JSON.stringify({body,signature})}::jsonb,${checksum},now())`);
        const keys=JSON.stringify(packageCapabilities(body));
        await tx.execute(sql`insert into capability_definitions(key,description,risk_class,delegable,approval_required)
          select k,'Staging CRM upper bound only','CRITICAL',false,true from jsonb_array_elements_text(${keys}::jsonb) k
          on conflict(key) do nothing`);
        await tx.execute(sql`insert into role_package_capabilities(role_package_version_id,capability_key,effect)
          select ${body.packageId}::uuid,k,'ALLOW' from jsonb_array_elements_text(${keys}::jsonb) k`);
        const receipt=uuid(),resource=body.assignment??body.packageId;
        if (internal) await tx.execute(sql`insert into memberships(id,tenant_id,organization_id,legacy_branch_id,principal_id,status)
          values(${body.membership},${tenant},${organization},${user.branchId},${principal},'ACTIVE')`);
        phase="receipt-"+scope.kind;
        const evidence=JSON.stringify({checksum,purpose:scope.kind,issuer,ceilingOnly:true});
        await tx.execute(sql`insert into authorization_change_receipts
          (id,tenant_id,receipt_type,actor_principal_id,actor_membership_id,resource_type,resource_id,reason_code,correlation_id,evidence,receipt_hash)
          values(${receipt},${tenant},'GRANT',${migration},${operator},${internal?"access_assignment":"relationship_ceiling"},
          ${resource},'STAGING_CRM_CEILING_ONLY',${body.packageId},${evidence}::jsonb,
          ${createHash("sha256").update(receipt+resource+evidence).digest("hex")})`);
        if (internal) await tx.execute(sql`insert into access_assignments
          (id,tenant_id,membership_id,role_package_version_id,scope_type,organization_id,legacy_branch_id,
           constraint_document,status,granted_by_principal_id,granted_by_membership_id,grant_receipt_id)
          values(${body.assignment},${tenant},${body.membership},${body.packageId},${scopeType},${organization},${user.branchId},
            ${evidence}::jsonb,'ACTIVE',${migration},${operator},${receipt})`);
      }
      phase="verify-"+scope.kind;
      const actual=await readCrmCeiling(tx,user);
      assert.ok(actual);
      const access=await crmLoginAccess(tx,user,false);
      assert.equal(access?.accessMode,"approved");
      assert.deepEqual(access?.permissions,permissions.grants);
      assert.deepEqual(access?.agentStaffPermissions,[...permissions.grants,...permissions.switches]);
      assert.deepEqual(actual.grants,permissions.grants);
      assert.deepEqual(actual.switches,permissions.switches);
      assert.equal(!!actual.membership,internal);
      if (action==="--verify") {
        phase="request-"+scope.kind;
        const actor = {id:user.id,role:user.role,branchId:user.branchId,managingAgentId:user.managingAgentId};
        const live = new Set([...permissions.grants,"unapproved"]);
        const enabled = new Set([...permissions.switches,"unapproved"]);
        assert.equal(await bindCrmCeiling(actor,user,live,enabled),true);
        assert.deepEqual([...live],permissions.grants);
        assert.deepEqual([...enabled],permissions.switches);
        assert.equal(crmActionAllowed(actor,["session.self"]), true);
        assert.equal(crmActionAllowed(actor,["unapproved"]), false);
        assert.equal(crmActionAllowed({...actor},["session.self"]), false);
        assert.equal(crmActionAllowed(actor,["settings.edit"]),permissions.grants.includes("settings.edit"));
        actor.branchId = -1;
        assert.equal(crmActionAllowed(actor,["session.self"]),false);
        actor.branchId = user.branchId;
        assert.ok(await revalidateCrmCeiling(tx,actor,user));
        assert.equal(await revalidateCrmCeiling(tx,{},user),false);
        assert.equal(await revalidateCrmCeiling(tx,actor,{...user,branchId:-1}),false);
      }
      if (fixture) {
        phase="negative-"+scope.kind;
        if (user.role==="agent_staff") assert.deepEqual(actual.switches,["students"]);
        if (user.role==="staff") assert.ok(!actual.grants.includes("students.edit"));
        assert.equal(await readCrmCeiling(tx,{...user,role:"other"}),null);
        assert.equal(await readCrmCeiling(tx,{...user,branchId:-1}),null);
        await tx.execute(sql`savepoint tamper`);
        if (user.role==="student") {
          const next=branches.rows.find(r=>r.id!==scope.branches[0])!;
          await tx.execute(sql`update students set branch_id=${next.id} where user_id=${user.id}`);
          assert.equal(await readCrmCeiling(tx,user),null);
          assert.ok(await pendingStudentProfile(tx,user));
          assert.equal((await crmLoginAccess(tx,user,false))?.accessMode,"self_read_only");
          assert.equal(await crmLoginAccess(tx,user,true),null);
          await tx.execute(sql`update principals set status='SUSPENDED' where id=${actual.principal}`);
          assert.equal(await pendingStudentProfile(tx,user),null);
          await tx.execute(sql`rollback to savepoint tamper`);
        }
        await tx.execute(sql`update role_package_versions set constraint_document=jsonb_set(constraint_document,
          '{body,grants}', '["extra"]'::jsonb) where id=${actual.packageId}`);
        assert.equal(await readCrmCeiling(tx,user),null);
        assert.equal(await pendingStudentProfile(tx,user),null);
        await tx.execute(sql`rollback to savepoint tamper`);
        if (internal) {
          await tx.execute(sql`update access_assignments set status='REVOKED' where id=${actual.assignment}`);
          assert.equal(await readCrmCeiling(tx,user),null);
        } else {
          await tx.execute(sql`update principals set status='SUSPENDED' where id=${actual.principal}`);
          assert.equal(await readCrmCeiling(tx,user),null);
        }
        assert.equal(await crmLoginAccess(tx,user,false),null);
        await tx.execute(sql`rollback to savepoint tamper`);
        await tx.execute(sql`release savepoint tamper`);
      }
      grants+=actual.grants.length;switches+=actual.switches.length;accounts++;
    }
    phase="reconciliation";
    if (fixture) assert.deepEqual([accounts,staff,partners,self],[5,2,2,1]);
    if (!fixture) assert.deepEqual([accounts,staff,partners,self,overlay,existingPortal],[29,11,11,6,1,1]);
    const digest=createHash("sha256").update(canonicalJson({facts,branches:branches.rows})).digest("hex");
    summary={action,accounts,staff,partners,self,overlay,existingPortal,grants,switches,digest};
    if (action==="--commit") assert.equal(digest,process.argv[3]);
    if (action==="--preview" || fixture) throw rollback;
  },{isolationLevel:"serializable"});
}
main().catch(error=>{
  if(error!==rollback) {
    const code=error?.cause?.code || error?.code;
    console.error("Enrollment aborted",phase,/^[A-Z0-9_]+$/.test(code??"")?code:"invalid");
    process.exitCode=1;
  }
}).finally(async()=>{await pool.end();if(!process.exitCode) console.log(JSON.stringify(summary));});
