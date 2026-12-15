// Run last in the network-isolated staging PostgreSQL test container.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";

const local = "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local";
assert.equal(process.env.DATABASE_URL, local);
for (const [key,value] of Object.entries({STAGING_AUDIT_DISPOSABLE:"1",NODE_ENV:"test",
  EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false",ALLOW_LIVE_INTEGRATIONS:"false"})) {
  assert.equal(process.env[key],value);
}
const {db,pool,usersTable,studentsTable,leadsTable,applicationsTable,branchesTable,documentsTable,
  universitiesTable,programsTable,studentRegistrationProfilesTable}=await import("@workspace/db");
const confirmFixture=async()=>{
  assert.equal(pool.options.connectionString,local);
  assert.deepEqual((await pool.query("select current_database() db,current_user u,inet_server_port() p")).rows[0],
    {db:"fasos_apply_local",u:"fas_migrator",p:5433});
};
await confirmFixture();
process.env.SESSION_SECRET ||= randomUUID()+randomUUID();
process.env.RELEASE_ID="staging-20261215T000000Z-000000000000-guard";
const {crmRequired,tenant,organization,crmLoginAccess,crmStudentTarget,bindCrmCeiling,revalidateCrmCeiling} =
  await import("../src/lib/crmCeiling");
const {default:app}=await import("../src/app");
const {feedBus}=await import("../src/lib/feedBus");

test("direct verified student uses the portal without a human grant",async t=>{
  assert.ok(crmRequired());
  const server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  const config={...process.env};
  t.after(async()=>{
    for(const k of Object.keys(process.env))if(!(k in config))delete process.env[k];
    Object.assign(process.env,config);
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
    await feedBus.shutdown();
    await pool.end();
  });
  const addr=server.address();
  assert.ok(addr && typeof addr==="object");
  const origin="http://127.0.0.1:"+addr.port;
  const [home,away]=await db.insert(branchesTable).values([{name:randomUUID()},{name:randomUUID()}]).returning();
  await db.transaction(async tx=>{
    await tx.execute(sql`select set_config('app.tenant_id',${tenant},true)`);
    await tx.execute(sql`insert into tenants(id,slug,legal_name,display_name,status,home_region,default_timezone)
      values(${tenant},'portal-fixture','TEST','TEST','ACTIVE','EU','Europe/Istanbul')`);
    await tx.execute(sql`insert into organizations(id,tenant_id,legal_name,display_name,organization_type,status)
      values(${organization},${tenant},'TEST','TEST','OPERATING_ENTITY','ACTIVE')`);
    await tx.execute(sql`insert into tenant_organization_legacy_branches(tenant_id,organization_id,legacy_branch_id)
      values(${tenant},${organization},${home.id})`);
  });
  const [university]=await db.insert(universitiesTable).values({name:randomUUID(),country:"Türkiye",
    universityType:"Private",isActive:true,status:"open"}).returning();
  const [program]=await db.insert(programsTable).values({name:"TEST",degree:"Bachelor",language:"English",
    currency:"USD",tuitionFee:1000,universityId:university.id}).returning();
  const person={firstName:"Test",lastName:"Portal",email:randomUUID()+"@example.invalid",branchId:home.id};
  const password=randomUUID()+"A!9";
  const [user]=await db.insert(usersTable).values({...person,role:"student",createdFromSource:"student_registration",
    emailVerified:true,isActive:true,passwordHash:await bcrypt.hash(password,10),permissionOverrides:{"students.edit":true}}).returning();
  const [lead]=await db.insert(leadsTable).values({...person,source:"student_registration"}).returning();
  const [student,other]=await db.insert(studentsTable).values([
    {...person,userId:user.id,originLeadId:lead.id},{...person,branchId:away.id}]).returning();
  await db.update(leadsTable).set({status:"converted",convertedStudentId:student.id}).where(eq(leadsTable.id,lead.id));
  await db.insert(studentRegistrationProfilesTable).values({userId:user.id,selectedProgramId:program.id});
  const [own,foreign]=await db.insert(applicationsTable).values([
    {studentId:student.id,branchId:home.id,programId:program.id,universityId:university.id,leadId:lead.id},
    {studentId:other.id,branchId:away.id,programId:program.id,universityId:university.id}]).returning();
  await db.insert(documentsTable).values([student,other].map(s=>({studentId:s.id,name:"TEST",type:"cv"})));
  // Exercise the exact policy inputs only after the DB pool and HTTP server
  // have been initialized on loopback. No production or staging DB connection.
  const staging="https://staging.findandstudy.com";
  Object.assign(process.env,{NODE_ENV:"production",APP_BASE_URL:staging,BASE_URL:staging,
    DATABASE_URL:"postgresql://fas_app@db/fasos_staging",ALLOWED_ORIGINS:origin});
  await confirmFixture();
  const csrf=randomUUID();
  let sid="";
  const call=async(path:string,method="GET",data?:unknown)=>fetch(origin+"/api"+path,{
    method,redirect:"error",headers:{"content-type":"application/json",origin,"x-csrf-token":csrf,
      cookie:(sid?"sid="+sid+"; ":"")+"csrf_token="+csrf},body:data?JSON.stringify(data):undefined});
  const get=async(path:string)=>{
    const res=await call(path);
    assert.equal(res.status,200,path);
    return res.json();
  };
  await t.test("no delegation or cross-student authority, including a duplicate contact address",async()=>{
    assert.equal(await db.transaction(tx=>crmLoginAccess(tx,user,true)),null);
    const login=await call("/auth/login","POST",{email:person.email,password});
    assert.equal(login.status,200);
    sid=login.headers.get("set-cookie")?.match(/(?:^|, )sid=([^;]+)/)?.[1]??"";
    assert.ok(sid);
    const auth=(await login.json()).user;
    assert.equal(auth.accessMode,"approved");
    assert.ok(auth.permissions.includes("documents.upload"));
    assert.ok(!auth.permissions.includes("students.edit"));
    const me=await get("/auth/me");
    assert.equal(me.role,"student");
    assert.notEqual(me.accessMode,"self_read_only");
    assert.deepEqual((await get("/applications")).data.map((a:{id:number})=>a.id),[own.id]);
    assert.deepEqual((await get("/documents")).map((d:{studentId:number})=>d.studentId),[student.id]);
    assert.equal((await call("/students/"+other.id)).status,403);
    assert.ok([403,404].includes((await call("/applications/"+foreign.id)).status));
    assert.deepEqual((await get("/students")).data.map((s:{id:number})=>s.id),[student.id]);
    assert.equal((await call("/leads")).status,403);
  });
  await t.test("self edit is allowed, changing branch or approving a file is not",async()=>{
    const profile=await get("/students/me");
    assert.equal(profile.id,student.id);
    const saved=await call("/students/me","PUT",{expectedProfileVersion:profile.profileVersion,address:"TEST PORTAL",branchId:away.id});
    assert.equal(saved.status,200);
    const updated=await get("/students/me");
    assert.equal(updated.address,"TEST PORTAL");
    assert.equal(updated.branchId,home.id);
    const [file]=await get("/documents");
    assert.equal(file.status,"pending");
    assert.equal((await call("/documents/"+file.id,"PATCH",{status:"approved"})).status,403);
    assert.equal((await get("/documents"))[0].status,"pending");
  });
  const portrait = "/students/me?view=avatar";
  const thumbnail = "/students/" + student.id + "/photo/thumbnail";
  await t.test("private PDF portrait belongs only to its student and does not approve or publish the file",async()=>{
    const { PDFDocument, rgb } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([120,150]).drawRectangle({x:0,y:0,width:120,height:150,color:rgb(0.1,0.4,0.8)});
    const file = {name:"Sample",type:"photo",mimeType:"application/pdf",fileData:Buffer.from(await pdf.save()).toString("base64")};
    await db.insert(documentsTable).values({...file,studentId:other.id,applicationId:foreign.id});
    assert.deepEqual(await get(portrait),{userId:user.id,thumbnail:null});
    const [photo]=await db.insert(documentsTable).values({...file,studentId:student.id,applicationId:own.id}).returning({id:documentsTable.id});
    const preview=await call(portrait+"&studentId="+other.id);
    assert.equal(preview.status,200);
    assert.equal(preview.headers.get("cache-control"),"private, no-store");
    assert.deepEqual(await preview.json(),{userId:user.id,thumbnail:"/api"+thumbnail});
    const response=await call(thumbnail);
    assert.equal(response.status,200);
    assert.equal(response.headers.get("content-type"),"image/jpeg");
    assert.match(response.headers.get("cache-control")??"",/private, no-cache/);
    const {default:sharp}=await import("sharp");
    const image=sharp(Buffer.from(await response.arrayBuffer()));
    const metadata=await image.metadata();
    assert.deepEqual([metadata.width,metadata.height],[128,128]);
    assert.ok((await image.stats()).channels[2].mean>170);
    assert.equal((await call("/students/"+other.id+"/photo/thumbnail")).status,403);
    assert.equal((await get("/auth/me")).avatarUrl,null);
    assert.equal((await get("/documents")).find((d:{id:number})=>d.id===photo.id).status,"pending");
    await db.update(documentsTable).set({deletedAt:new Date()}).where(eq(documentsTable.id,photo.id));
    assert.deepEqual(await get(portrait),{userId:user.id,thumbnail:null});
    assert.equal((await call(thumbnail)).status,404);
    await db.insert(documentsTable).values({...file,studentId:student.id,type:"photograph"});
    assert.deepEqual(await get(portrait),{userId:user.id,thumbnail:"/api"+thumbnail});
  });
  await t.test("live denials apply without renewing the session",async()=>{
    await db.update(usersTable).set({permissionOverrides:{"documents.download":false}}).where(eq(usersTable.id,user.id));
    assert.deepEqual(await get(portrait),{userId:user.id,thumbnail:null});
    assert.equal((await call(thumbnail)).status,403);
    await db.update(usersTable).set({permissionOverrides:{"documents.view":false}}).where(eq(usersTable.id,user.id));
    assert.deepEqual(await get(portrait),{userId:user.id,thumbnail:null});
    assert.equal((await call(thumbnail)).status,403);
    assert.equal((await call("/documents")).status,403);
    assert.equal((await get("/students/me")).id,student.id);
    const actor={id:user.id,role:user.role,branchId:home.id,managingAgentId:null};
    assert.ok(await bindCrmCeiling(actor,user,new Set(),new Set(),true));
    assert.equal(crmStudentTarget(actor)?.id,student.id);
    await db.update(applicationsTable).set({branchId:away.id}).where(eq(applicationsTable.id,own.id));
    assert.equal(await db.transaction(tx=>revalidateCrmCeiling(tx,actor,user)),false);
    assert.equal((await call("/applications")).status,403);
    await db.update(applicationsTable).set({branchId:home.id}).where(eq(applicationsTable.id,own.id));
    await db.update(usersTable).set({emailVerified:false}).where(eq(usersTable.id,user.id));
    assert.equal(await db.transaction(tx=>crmLoginAccess(tx,user,false)),null);
    assert.equal((await call("/applications")).status,403);
  });
});
