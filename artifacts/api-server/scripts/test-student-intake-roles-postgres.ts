import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
for (const [name, value] of Object.entries({
  STAGING_AUDIT_DISPOSABLE: "1", ALLOW_LIVE_INTEGRATIONS: "false", NODE_ENV: "test",
  EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false",
})) assert.equal(process.env[name], value);
const { db, pool, agentsTable, branchesTable, agentBranchesTable, usersTable, leadsTable,
  studentsTable, emailVerificationCodesTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() db, current_user u, inet_server_port() p")).rows[0],
  { db: "fasos_apply_local", u: "fas_migrator", p: 5433 });
const { createSession } = await import("../src/lib/replitAuth");
const { default: app } = await import("../src/app");
const { feedBus } = await import("../src/lib/feedBus");

test("student intake through real HTTP and disposable accounts", async t => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await feedBus.shutdown();
    await pool.end();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  process.env.ALLOWED_ORIGINS = origin;
  const [local, away] = await db.insert(branchesTable).values([{name:"TEST INTAKE"}, {name:"TEST AWAY"}]).returning();
  process.env.PUBLIC_INTAKE_BRANCH_ID = String(local.id);
  const person = () => ({ firstName:"Test", lastName:"Intake", email:randomUUID()+"@example.invalid" });
  async function actor(role:string, managingAgentId?:number, switches = ["students","leads"]) {
    const [u] = await db.insert(usersTable).values({ ...person(), role, isActive:true, emailVerified:true,
      managingAgentId, branchId:local.id, agentStaffPermissions: role === "agent_staff" ? switches : [] }).returning();
    const sid = await createSession({ user: { ...u, replitId: "synthetic-"+u.id, language:"en" }, access_token:"test" }, u.id);
    return { id:u.id, sid, role };
  }
  async function agency(role:string, parentAgentId?:number) {
    const owner=await actor(role);
    const [agency]=await db.insert(agentsTable).values({ ...person(), userId:owner.id, parentAgentId, companyName:"TEST INTAKE" }).returning();
    await db.insert(agentBranchesTable).values({agentId:agency.id,branchId:local.id});
    return { owner, id:agency.id, member:await actor("agent_staff", agency.id) };
  }
  async function post(url:string, body:unknown, as?:{sid:string}) {
    const csrf=randomUUID();
    const resp=await fetch(origin+"/api"+url,{method:"POST",redirect:"error",headers:{
      "content-type":"application/json",origin,"x-csrf-token":csrf,
      cookie:(as?"sid="+as.sid+"; ":"")+"csrf_token="+csrf
    },body:JSON.stringify(body)});
    const data=await resp.json().catch(()=>({}));
    return { status:resp.status, data };
  }
  const admin=await actor("admin"), staff=await actor("staff");
  const main=await agency("agent"), sub=await agency("sub_agent",main.id);
  const memberWithoutLeads=await actor("agent_staff",main.id,["students"]);
  const denied=await actor("staff");
  await db.update(usersTable).set({permissionOverrides:{"students.create":false}}).where(eq(usersTable.id,denied.id));
  const read=async(id:number)=>(await db.select().from(studentsTable).where(eq(studentsTable.id,id)))[0];

  await t.test("registration verifies before creating a profile and never claims an archived dossier by address", async () => {
    const form={ ...person(), password:randomUUID()+"Ok9!", matchingProfile:{targetEducationLevel:"Bachelor"} };
    const [archived]=await db.insert(studentsTable).values({...person(),email:form.email,deletedAt:new Date()}).returning();
    const created=await post("/auth/register",form);
    assert.equal(created.status,201);
    assert.equal(created.data.requiresVerification,true);
    const [account]=await db.select().from(usersTable).where(eq(usersTable.email,form.email));
    assert.equal(account.isActive,false);
    assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.userId,account.id))).length,0);
    const [receipt]=await db.select().from(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.email,form.email));
    const verify=()=>post("/auth/verify-email",{email:form.email,code:receipt.code});
    assert.equal((await verify()).status,200);
    assert.equal((await verify()).status,400);
    const rows=await db.select().from(studentsTable).where(eq(studentsTable.userId,account.id));
    assert.equal(rows.length,1);
    assert.equal(rows[0].branchId,local.id);
    assert.equal(rows[0].interestedLevel,"Bachelor");
    assert.equal(rows[0].originType,"direct");
    assert.equal((await read(archived.id)).userId,null);
    assert.ok((await read(archived.id)).deletedAt);
  });
  await t.test("a verification link creates the same single owned student as a code and invalidates all stale proofs", async ()=>{
    const { issueEmailVerificationToken }=await import("../src/lib/emailVerificationToken");
    const form={...person(),password:randomUUID()+"Aa1!",matchingProfile:{targetEducationLevel:"Bachelor"}};
    assert.equal((await post("/auth/register",form)).status,201);
    const [user]=await db.select().from(usersTable).where(eq(usersTable.email,form.email));
    const [code]=await db.select().from(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.email,form.email));
    const open=async (value:string)=>{
      const response=await fetch(origin+"/api/auth/verify-email-token/"+value,{redirect:"manual"});
      assert.equal(response.status,302);
      assert.equal(response.headers.get("referrer-policy"),"no-referrer");
      assert.match(response.headers.get("cache-control")??"",/no-store/);
      return response.headers.get("location");
    };
    const raw=randomUUID();
    await db.update(usersTable).set({emailVerificationToken:raw}).where(eq(usersTable.id,user.id));
    assert.equal(await open(raw),"/login?verifyError=invalid");
    const token=await issueEmailVerificationToken(form.email);
    const locations=await Promise.all([open(token),open(token)]);
    assert.deepEqual(locations.sort(),["/login?verified=true","/login?verifyError=invalid"].sort());
    const rows=await db.select().from(studentsTable).where(eq(studentsTable.userId,user.id));
    assert.equal(rows.length,1);
    assert.equal(rows[0].branchId,local.id);
    assert.equal(rows[0].email,form.email);
    assert.equal((await db.select().from(leadsTable).where(eq(leadsTable.email,form.email))).length,1);
    assert.equal((await post("/auth/verify-email",{email:form.email,code:code.code})).status,400);
    assert.ok((await db.select().from(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.email,form.email))).every(row=>row.used));
  });
  await t.test("a new registration cannot pick an archived profile from another branch",async()=>{
    const form={...person(),password:randomUUID()+"Aa9!"};
    const bcrypt=(await import("bcryptjs")).default;
    const [account]=await db.insert(usersTable).values({...person(),email:form.email,role:"student",branchId:local.id,
      passwordHash:await bcrypt.hash(form.password,10),isActive:true,emailVerified:true}).returning();
    const [archived]=await db.insert(studentsTable).values({...person(),email:form.email,userId:account.id,branchId:away.id,deletedAt:new Date()}).returning();
    assert.equal((await post("/auth/register",form)).status,409);
    assert.ok((await read(archived.id)).deletedAt);
    assert.ok((await db.select().from(usersTable).where(eq(usersTable.id,account.id)))[0].emailVerified);
  });
  for(const [who,agencyId,kind] of [[admin,null,"direct"],[staff,null,"direct"],[main.owner,main.id,"agent"],
    [sub.owner,sub.id,"sub_agent"],[main.member,main.id,"agent"],[sub.member,sub.id,"sub_agent"]] as const){
    await t.test(who.role+" creates a "+kind+" record with correct ownership",async()=>{
      const result=await post("/students",person(),who);
      assert.equal(result.status,201,result.data.code);
      const row=await read(result.data.id);
      assert.equal(row.agentId,agencyId);
      assert.equal(row.userId,null);
      assert.equal(row.branchId,local.id);
      assert.equal(row.originType,kind);
      assert.equal(row.originEntityId,agencyId);
    });
  }
  await t.test("super admin selects an active branch for each manual creation", async()=>{
    const central=await actor("super_admin");
    const fields=person();
    assert.equal((await post("/students",fields,central)).status,422);
    assert.equal((await post("/students",{...fields,branchId:2147483647},central)).status,403);
    const saved=await post("/students",{...fields,branchId:away.id},central);
    assert.equal(saved.status,201);
    assert.equal((await read(saved.data.id)).branchId,away.id);
  });
  await t.test("new leads cannot cross an agency's branch when created by a central administrator", async()=>{
    const central = await actor("super_admin");
    const fields = { ...person(), phone: "+12025550143", agentId: main.id };
    assert.equal((await post("/leads",{...fields,branchId:away.id},central)).status,422);
    assert.equal((await db.select().from(leadsTable).where(eq(leadsTable.email,fields.email))).length,0);
    assert.equal((await post("/leads",{...fields,branchId:local.id},central)).status,201);
    const [created] = await db.select().from(leadsTable).where(eq(leadsTable.email,fields.email));
    assert.equal(created.agentId,main.id);
    assert.equal(created.branchId,local.id);
  });
  await t.test("cross-branch, wrong agency, arbitrary login and revoked create grant never write", async()=>{
    const fields=person();
    assert.equal((await post("/students",{...fields,branchId:away.id},admin)).status,403);
    assert.equal((await post("/students",{...fields,agentId:main.id},sub.owner)).status,403);
    assert.equal((await post("/students",{...fields,userId:admin.id},staff)).status,400);
    assert.equal((await post("/students",fields,denied)).status,403);
    assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.email,fields.email))).length,0);
  });
  await t.test("staff switches and actual sub-agency ownership survive lead conversion and concurrent retries",async()=>{
    const [lead]=await db.insert(leadsTable).values({...person(),agentId:sub.id,branchId:local.id,
      originType:"sub_agent",originEntityId:sub.id,originEntityType:"sub_agent"}).returning();
    const create=(as:typeof admin)=>post("/students",{...person(),sourceLeadId:lead.id},as);
    assert.equal((await create(memberWithoutLeads)).status,403);
    const results=await Promise.all([create(main.owner),create(main.owner)]);
    assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
    const rows=await db.select().from(studentsTable).where(eq(studentsTable.originLeadId,lead.id));
    assert.equal(rows.length,1);
    assert.equal(rows[0].agentId,sub.id);
    const [converted]=await db.select().from(leadsTable).where(eq(leadsTable.id,lead.id));
    assert.equal(converted.convertedStudentId, rows[0].id);
    assert.equal(converted.status,"converted");
  });
  await t.test("single and bulk creation race on one identity and preserve agency and branch",async()=>{
    const fields=person();
    const [normal,bulk]=await Promise.all([post("/students",fields,main.owner),
      post("/students/bulk",{students:[fields,person()]},main.owner)]);
    assert.equal(bulk.status,201);
    assert.ok([201,409].includes(normal.status));
    assert.equal(bulk.data.success + Number(normal.status===201),2);
    assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.email,fields.email))).length,1);
    for(const row of bulk.data.inserted){
      assert.equal(row.agentId,main.id);
      assert.equal(row.branchId,local.id);
      assert.equal(row.originType,"agent");
    }
  });
  await t.test("suspended parent prevents child and employee intake",async()=>{
    await db.update(agentsTable).set({status:"restricted"}).where(eq(agentsTable.id,main.id));
    for (const who of [sub.owner,sub.member]) assert.equal((await post("/students",person(),who)).status,403);
  });
});
