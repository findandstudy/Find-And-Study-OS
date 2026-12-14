import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { eq } from "drizzle-orm";
import {
  agentBranchesTable, agentsTable, applicationsTable, branchesTable, companyContractsTable,
  db, pool, portalSubmissionsTable, portalUniversitiesTable, studentsTable, usersTable,
} from "@workspace/db";
import { visibleNotifications } from "../src/lib/notifications/notificationScope.js";
import portal from "../src/routes/portalAutomation.js";
import management from "../src/routes/portalMgmt.js";
import contracts from "../src/routes/companyContracts.js";
import institution from "../src/routes/institutionAdmissions.js";
import { fixtureSession } from "./privileged-write-fixture";
import { assertDisposablePortalVerificationTarget } from "./portalVerificationFixture.js";

assertDisposablePortalVerificationTarget();
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.ENABLE_BACKGROUND_JOBS,"false");

test("private portals and contracts use the same scope for lists, counts, details and mutations", async t => {
  // Only the disposable fixture DB is ever used. No provider I/O or worker.
  const tag = "guard_" + Date.now();
  const [a,b] = await db.insert(branchesTable).values([{name:tag+"a"},{name:tag+"b"}]).returning();
  const [staff,foreign,agency,empty] = await db.insert(usersTable).values(
    ["manager","manager","agent","agent"].map((role,i)=>({
      firstName:"Access", lastName:"Fixture", role, email:tag+i+"@example.test", isActive:true,
      branchId:i===0?a.id:i===1?b.id:null,
    })),
  ).returning();
  const [owner] = await db.insert(agentsTable).values({firstName:"Agency",lastName:"Fixture",userId:agency.id}).returning();
  await db.insert(agentBranchesTable).values({agentId:owner.id,branchId:a.id});
  const [student] = await db.insert(studentsTable).values({firstName:"Synthetic",agentId:owner.id,branchId:a.id,assignedToId:staff.id,lastName:tag,email:tag+"@example.test"}).returning();
  const [own,other] = await db.insert(applicationsTable).values([
    {studentId:student.id, branchId:a.id, agentId:owner.id, assignedToId:staff.id},
    {studentId:student.id, branchId:b.id, assignedToId:foreign.id},
  ]).returning();
  const key = tag+"uni";
  await db.insert(portalUniversitiesTable).values({universityKey:key,universityName:tag,adapterKey:tag});
  const [local,remote,scoped] = await db.insert(portalSubmissionsTable).values(
    [own,other,own].map((record,i)=>({applicationId:record.id,studentId:student.id,
      universityKey:key,universityName:tag,organizationId:i===2?321:null,
      resultJson:{fixture:"not part of partner projection"},meta:{internal:tag}})),
  ).returning();
  const [mine,theirs] = await db.insert(companyContractsTable).values([
    {companyName:tag+"a", uploadedByUserId:staff.id},
    {companyName:tag+"b", uploadedByUserId:foreign.id,assignedUserIds:[staff.id]},
  ]).returning();
  const grants = ["applications.view","applications.edit","company_contracts.manage","company_contracts.view"];
  const staffSession = await fixtureSession(staff);
  let user = {id:staff.id,role:"manager",isActive:true,effectivePermissions:grants};
  let token = false, impersonating = false;
  const app = express();
  app.use(express.json());
  app.use((req,_res,next)=>{
    Object.assign(req, {
      user: user.id === staff.id && user.role === staff.role ? { ...user, branchId: a.id } : user,
      cookies: user.id === staff.id && user.role === staff.role && !token ? staffSession.cookies : {},
      apiTokenAuth: token, impersonatedSession: impersonating,
    });
    next();
  });
  app.use("/api",portal,management,contracts,institution);
  const server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{ server.close(); await staffSession.close(); await pool.end(); });
  const address=server.address();
  if(!address || typeof address==="string") throw new Error("missing listen address");
  const call=async(path:string,method="GET",body?:unknown)=>{
    const r=await fetch("http://127.0.0.1:"+address.port+"/api/"+path,
      {method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    const value=await r.text();
    if(r.ok) assert.match(r.headers.get("cache-control")??"",/no-store/);
    return {status:r.status,body:value ? JSON.parse(value) : null};
  };
  const list="portal-submissions";
  const filtered=list+"?applicationId="+own.id;
  const detail=list+"/"+local.id;
  assert.equal((await call(detail)).status,200);
  const page=await call(filtered);
  assert.deepEqual(page.body.data.map((r:any)=>r.id),[local.id]);
  assert.equal(page.body.data[0].studentName,null);
  assert.ok(!("meta" in page.body.data[0]) && !("resultJson" in page.body.data[0]));
  assert.deepEqual((await call(filtered+"&studentName=Synthetic")).body.data,[]);
  user={...user,effectivePermissions:[...grants,"students.view"]};
  const authorized = await call(filtered+"&studentName=Synthetic");
  assert.equal(authorized.body.data[0].studentName,"Synthetic "+tag);
  user={...user,effectivePermissions:grants};
  const notices = [mine,theirs].map(c=>({type:"company_contract.expiring",data:{contractId:c.id}}));
  await db.update(usersTable).set({permissionOverrides:{"company_contracts.view":true}}).where(eq(usersTable.id,staff.id));
  assert.deepEqual(await visibleNotifications(staff.id,notices),[notices[0]]);
  await db.update(usersTable).set({permissionOverrides:{"company_contracts.view":false}}).where(eq(usersTable.id,staff.id));
  assert.deepEqual(await visibleNotifications(staff.id,notices),[]);
  assert.deepEqual(await visibleNotifications(staff.id,[{type:"contract.verification_code"},{type:"contract.sent"}]),[]);
  await db.update(usersTable).set({permissionOverrides:{"company_contracts.manage":false}}).where(eq(usersTable.id,staff.id));
  assert.equal((await call("company-contracts/"+mine.id,"PATCH",{notes:"denied"})).status,403);
  await db.update(usersTable).set({permissionOverrides:{"company_contracts.manage":true}}).where(eq(usersTable.id,staff.id));
  assert.equal((await call("company-contracts/"+mine.id,"PATCH",{notes:"allowed"})).status,200);
  assert.equal((await call(list+"/"+scoped.id)).status,404);
  assert.equal((await call(list+"/"+remote.id)).status,404);
  assert.equal((await call(list+"/"+remote.id+"/cancel","POST",{})).status,404);
  assert.equal((await call("portal-automation/settings","PUT",{})).status,403);
  assert.equal((await call("company-contracts/"+mine.id)).status,200);
  const path="company-contracts/"+theirs.id;
  for (const method of ["GET","PATCH","DELETE"]) {
    assert.equal((await call(path,method,method==="PATCH"?{notes:"no"}:undefined)).status,404);
  }
  assert.equal((await call(path+"/file")).status,404);
  assert.deepEqual((await call("company-contracts?search="+tag)).body.data.map((v:any)=>v.id),[mine.id]);
  assert.ok(!(await call("company-contracts/companies")).body.data.includes(theirs.companyName));
  assert.equal((await call("company-contracts/"+mine.id,"PATCH",{assignedUserIds:[foreign.id]})).status,403);
  user={...user,effectivePermissions:["applications.view"]};
  assert.equal((await call(detail+"/cancel","POST",{})).status,403);
  user={...user,role:"student",effectivePermissions:grants};
  assert.equal((await call(list)).status,403);
  assert.equal((await call("company-contracts")).status,403);
  user={...user,id:empty.id,role:"agent"};
  assert.deepEqual((await call(list)).body.data,[]);
  assert.deepEqual((await call(list+"/universities")).body.data,[]);
  assert.equal((await call(detail)).status,404);
  user={...user,id:agency.id};
  const partner=await call(detail);
  assert.equal(partner.status,200);
  assert.ok(!("resultJson" in partner.body) && !("meta" in partner.body));
  assert.deepEqual((await call(list+"/universities")).body.data.map((v:any)=>v.key),[key]);
  await db.update(studentsTable).set({agentId:null}).where(eq(studentsTable.id,student.id));
  assert.equal((await call(detail)).status,404);
  await db.update(studentsTable).set({agentId:owner.id,branchId:b.id}).where(eq(studentsTable.id,student.id));
  assert.equal((await call(detail)).status,404);
  assert.deepEqual((await call(filtered)).body.data,[]);
  user={...user,id:staff.id,role:"manager"};
  assert.equal((await call(detail)).status,404);
  assert.equal((await call(detail+"/cancel","POST",{})).status,404);
  user={...user,id:agency.id,role:"agent"};
  await db.update(studentsTable).set({branchId:a.id}).where(eq(studentsTable.id,student.id));
  await db.update(agentBranchesTable).set({branchId:b.id}).where(eq(agentBranchesTable.agentId,owner.id));
  assert.equal((await call(detail)).status,404);
  assert.deepEqual((await call(list+"/universities")).body.data,[]);
  await db.update(agentBranchesTable).set({branchId:a.id}).where(eq(agentBranchesTable.agentId,owner.id));
  assert.equal((await call(detail)).status,200);
  await db.update(agentsTable).set({accessTier:"restricted"}).where(eq(agentsTable.id,owner.id));
  assert.equal((await call(detail)).status,404);
  user={...user,id:staff.id,role:"manager"};
  token=true;
  assert.equal((await call(list)).status,403);
  assert.equal((await call("company-contracts")).status,403);
  token=false;
  impersonating=true;
  assert.equal((await call(detail)).status,403);
  user={...user,role:"institution_user"};
  assert.equal((await call("institution/me/context")).status,403);
  impersonating=false;
  user={...user,role:"manager"};
  const result=await call(list+"/bulk-cancel","POST",{ids:[local.id,remote.id,scoped.id]});
  assert.deepEqual(result.body.ids,[local.id]);
  const [untouched]=await db.select().from(portalSubmissionsTable).where(eq(portalSubmissionsTable.id,remote.id));
  assert.equal(untouched.status,"queued");
});
