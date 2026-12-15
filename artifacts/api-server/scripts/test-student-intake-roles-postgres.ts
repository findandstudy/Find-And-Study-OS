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
process.env.SESSION_SECRET ||= randomUUID()+randomUUID();
const { db, pool, agentsTable, branchesTable, agentBranchesTable, usersTable, leadsTable,
  studentsTable, emailVerificationCodesTable, universitiesTable, programsTable, countriesTable, applicationsTable,
  documentsTable, programDocumentRequirementsTable, catalogOptionsTable } = await import("@workspace/db");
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
  async function post(url:string, body:unknown, as?:{sid?:string;draft?:string;intent?:string}) {
    const csrf=randomUUID();
    const resp=await fetch(origin+"/api"+url,{method:"POST",redirect:"error",headers:{
      "content-type":"application/json",origin,"x-csrf-token":csrf,
      ...(as?.intent?{"x-registration-intent":as.intent}:{}),
      cookie:(as?.sid?"sid="+as.sid+"; ":"")+(as?.draft?"student_intake="+as.draft+"; ":"")+"csrf_token="+csrf
    },body:JSON.stringify(body)});
    const data=await resp.json().catch(()=>({}));
    return { status:resp.status, data, draft:resp.headers.get("set-cookie")?.match(/(?:^|, )student_intake=([^;]+)/)?.[1], sid:resp.headers.get("set-cookie")?.match(/(?:^|, )sid=([^;]+)/)?.[1] };
  }
  const admin=await actor("admin"), staff=await actor("staff");
  const main=await agency("agent"), sub=await agency("sub_agent",main.id);
  const memberWithoutLeads=await actor("agent_staff",main.id,["students"]);
  const denied=await actor("staff");
  await db.update(usersTable).set({permissionOverrides:{"students.create":false}}).where(eq(usersTable.id,denied.id));
  const read=async(id:number)=>(await db.select().from(studentsTable).where(eq(studentsTable.id,id)))[0];

  await t.test("registration verifies into a lead only and never claims an archived dossier by address", async () => {
    const form={ ...person(), password:randomUUID()+"Ok9!", matchingProfile:{targetEducationLevel:"Bachelor"} };
    const [archived]=await db.insert(studentsTable).values({...person(),email:form.email,deletedAt:new Date()}).returning();
    const created=await post("/auth/register",form);
    assert.equal(created.status,201);
    assert.equal(created.data.requiresVerification,true);
    const [account]=await db.select().from(usersTable).where(eq(usersTable.email,form.email));
    assert.equal(account.isActive,false);
    const [initial]=await db.select().from(leadsTable).where(eq(leadsTable.email,form.email));
    assert.equal(initial.source,"student_registration_pending");
    assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.userId,account.id))).length,0);
    const [receipt]=await db.select().from(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.email,form.email));
    const verify=()=>post("/auth/verify-email",{email:form.email,code:receipt.code});
    assert.equal((await verify()).status,200);
    assert.equal((await verify()).status,400);
    const rows=await db.select().from(studentsTable).where(eq(studentsTable.userId,account.id));
    assert.equal(rows.length,0);
    const leads=await db.select().from(leadsTable).where(eq(leadsTable.email,form.email));
    assert.equal(leads.length,1);
    assert.equal(leads[0].id,initial.id);
    assert.equal(leads[0].source,"student_registration");
    assert.equal(leads[0].branchId,local.id);
    assert.equal(leads[0].interestedLevel,"Bachelor");
    assert.equal(leads[0].originType,"direct");
    assert.equal(leads[0].convertedStudentId,null);
    assert.equal((await read(archived.id)).userId,null);
    assert.ok((await read(archived.id)).deletedAt);
  });
  await t.test("a verification link creates the same single owned lead as a code and invalidates all stale proofs", async ()=>{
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
    assert.equal(rows.length,0);
    const leads=await db.select().from(leadsTable).where(eq(leadsTable.email,form.email));
    assert.equal(leads.length,1);
    assert.equal(leads[0].branchId,local.id);
    assert.equal(leads[0].convertedStudentId,null);
    assert.equal((await post("/auth/verify-email",{email:form.email,code:code.code})).status,400);
    assert.ok((await db.select().from(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.email,form.email))).every(row=>row.used));
  });
  await t.test("first contact saves one lead, submit atomically converts it, verification only opens portal",async()=>{
    let [country]=await db.select().from(countriesTable).where(eq(countriesTable.code,"TR"));
    if(!country)[country]=await db.insert(countriesTable).values({name:"Türkiye",code:"TR"}).returning();
    const [currency]=await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"currency"));
    if(!currency)await db.insert(catalogOptionsTable).values({category:"currency",value:"USD",isActive:true});
    const [uni]=await db.insert(universitiesTable).values({name:"TEST "+randomUUID(),country:country.name,universityType:"Private",isActive:true,status:"open"}).returning();
    const [prog]=await db.insert(programsTable).values({universityId:uni.id,name:"TEST Candidate",degree:"Bachelor",language:"English",currency:"USD",tuitionFee:1000}).returning();
    await db.insert(programDocumentRequirementsTable).values({programId:prog.id,documentType:"cv",mandatory:true});
    const form={...person(),phone:"+12025550146",password:randomUUID()+"Aa3!",registrationStep:"start"};
    const matchingProfile={targetEducationLevel:"bachelor",completedEducationLevel:"high_school",nationalityCode:country.code,selectedProgramId:prog.id};
    const [foreign]=await db.insert(leadsTable).values({...person(),email:form.email,branchId:away.id,source:"website"}).returning();
    const registered=await post("/auth/register",form);
    assert.equal(registered.status,201,registered.data.error);
    assert.equal(registered.data.requiresVerification,false);
    assert.ok(registered.draft && registered.data.registrationIntent);
    assert.equal(registered.sid,undefined);
    assert.equal(registered.data.leadId,undefined);
    const accounts=()=>db.select().from(usersTable).where(eq(usersTable.email,form.email));
    const proofs=()=>db.select().from(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.email,form.email));
    assert.equal((await accounts()).length,0);
    assert.equal((await proofs()).length,0);
    const candidate={draft:registered.draft,intent:registered.data.registrationIntent};
    const [lead]=(await db.select().from(leadsTable).where(eq(leadsTable.email,form.email))).filter(l=>l.id!==foreign.id);
    assert.equal(lead.branchId,local.id);
    assert.equal(lead.convertedStudentId,null);
    const {PDFDocument}=await import("pdf-lib");
    const pdf=await PDFDocument.create();pdf.addPage();
    const doc={label:"cv",mediaType:"application/pdf",data:Buffer.from(await pdf.save()).toString("base64")};
    const payload={programId:prog.id,matchingProfile,documents:[doc],details:{firstName:"Corrected",highSchool:"EDITED"},confirmed:true};
    assert.equal((await post("/auth/registration/submit",payload)).status,403);
    assert.equal((await post("/auth/registration/submit",payload,{...candidate,intent:"0".repeat(64)})).status,403);
    assert.equal((await post("/auth/registration/submit",payload,{...candidate,draft:"invalid"})).status,403);
    const submit=(input:unknown)=>post("/auth/registration/submit",input,candidate);
    assert.equal((await submit({...payload,documents:[]})).status,422);
    assert.equal((await submit({...payload,documents:[{...doc,label:"other"}]})).status,422);
    assert.equal((await submit({...payload,programId:prog.id+1})).status,409);
    assert.equal((await accounts()).length,0);
    assert.equal((await db.select().from(applicationsTable).where(eq(applicationsTable.leadId,lead.id))).length,0);
    const results=await Promise.all([submit(payload),submit(payload)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409],JSON.stringify(results.map(r=>r.data?.error)));
    const success=results.find(r=>r.status===201)!;
    assert.deepEqual(success.data,{submitted:true,requiresVerification:true,verificationSent:false});
    const [account]=await accounts();
    assert.equal(account.isActive,false);
    assert.equal(account.emailVerified,false);
    assert.equal(success.sid,undefined);
    assert.equal((await proofs()).length,1);
    const pendingLogin=await post("/auth/login",{email:form.email,password:form.password});
    assert.equal(pendingLogin.status,403);
    assert.equal(pendingLogin.data.code,"REGISTRATION_VERIFY_EMAIL");
    assert.match(pendingLogin.data.mailReceipt,/^[0-9a-f]{64}$/);
    assert.notEqual(pendingLogin.data.mailReceipt,candidate.intent);
    assert.equal(pendingLogin.sid,undefined);
    assert.equal(pendingLogin.draft,undefined);
    assert.equal((await proofs()).length,1);
    const profiles=await db.select().from(studentsTable).where(eq(studentsTable.userId,account.id));
    assert.equal(profiles.length,1);
    assert.equal(profiles[0].originLeadId,lead.id);
    assert.equal(profiles[0].highSchool,"EDITED");
    assert.equal(profiles[0].firstName,"CORRECTED");
    const apps=await db.select().from(applicationsTable).where(eq(applicationsTable.leadId,lead.id));
    assert.equal(apps.length,1);
    assert.equal(apps[0].branchId,local.id);
    assert.equal(apps[0].studentId,profiles[0].id);
    const docs=await db.select().from(documentsTable).where(eq(documentsTable.studentId,profiles[0].id));
    assert.equal(docs.length,2);
    assert.ok(docs.every(d=>d.status==="pending"));
    assert.equal(docs.filter(d=>d.applicationId===apps[0].id).length,1);
    const allLeads=await db.select().from(leadsTable).where(eq(leadsTable.email,form.email));
    assert.equal(allLeads.find(l=>l.id===foreign.id)?.convertedStudentId,null);
    assert.equal(allLeads.find(l=>l.id===lead.id)?.convertedStudentId,profiles[0].id);
    const {issueEmailVerificationToken}=await import("../src/lib/emailVerificationToken");
    const token=await issueEmailVerificationToken(form.email);
    const verify=()=>fetch(origin+"/api/auth/verify-email-token/"+token,{redirect:"manual"});
    assert.equal((await verify()).headers.get("location"),"/login?verified=true");
    assert.equal((await verify()).headers.get("location"),"/login?verifyError=invalid");
    const [verified]=await accounts();
    assert.equal(verified.emailVerified,true);assert.equal(verified.isActive,true);
    const login=await post("/auth/login",{email:form.email,password:form.password});
    assert.equal(login.status,200,login.data.code);
    assert.ok(login.sid);
    const me=await fetch(origin+"/api/auth/me",{headers:{cookie:"sid="+login.sid}});
    assert.equal(me.status,200);
    const sessionUser=await me.json();
    assert.equal(sessionUser.role,"student");
    assert.equal(sessionUser.id,verified.id);
    assert.notEqual(login.data.user.accessMode,"self_read_only");
    assert.notEqual(sessionUser.accessMode,"self_read_only");
    const portal=async(path:string)=>{
      const res=await fetch(origin+"/api"+path,{headers:{cookie:"sid="+login.sid}});
      assert.equal(res.status,200,path);
      return res.json();
    };
    const profile=await portal("/students/me");
    assert.equal(profile.id,profiles[0].id);
    const list=await portal("/applications");
    assert.deepEqual(list.data.map((item:{id:number})=>item.id),[apps[0].id]);
    assert.equal(list.data[0].commissionAmount,null);
    const files=await portal("/documents");
    assert.ok(files.length && files.every((file:{id:number})=>docs.some(d=>d.id===file.id)));
    const csrf=randomUUID();
    const saved=await fetch(origin+"/api/students/me",{method:"PUT",headers:{
      "content-type":"application/json",origin,"x-csrf-token":csrf,cookie:"sid="+login.sid+"; csrf_token="+csrf
    },body:JSON.stringify({expectedProfileVersion:profile.profileVersion,address:"TEST PORTAL",branchId:away.id})});
    assert.equal(saved.status,200);
    const updated=await portal("/students/me");
    assert.equal(updated.address,"TEST PORTAL");
    assert.equal(updated.branchId,local.id);
    assert.ok((await db.select().from(documentsTable).where(eq(documentsTable.studentId,profile.id))).every(d=>d.status==="pending"));
    assert.equal((await db.select().from(leadsTable).where(eq(leadsTable.email,form.email))).length,2);
    assert.equal((await db.select().from(applicationsTable).where(eq(applicationsTable.leadId,lead.id))).length,1);
    assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.userId,account.id))).length,1);

    const [masters]=await db.insert(programsTable).values({universityId:uni.id,name:"TEST Master",degree:"Master",
      language:"English",currency:"USD",tuitionFee:1000}).returning();
    await db.insert(programDocumentRequirementsTable).values({programId:masters.id,documentType:"cv",mandatory:true});
    const graduateForm={...form,...person(),phone:"+12025550147"};
    const grad=await post("/auth/register",graduateForm);
    assert.equal(grad.status,201,grad.data.error);
    const ctx={draft:grad.draft,intent:grad.data.registrationIntent};
    const graduatePayload={...payload,programId:masters.id,matchingProfile:{...matchingProfile,targetEducationLevel:"master",
      completedEducationLevel:"bachelor",selectedProgramId:masters.id}};
    assert.equal((await post("/auth/registration/submit",graduatePayload,ctx)).status,422);
    assert.equal((await post("/auth/registration/submit",{...graduatePayload,details:{universityMaster:"Wrong degree"}},ctx)).status,422);
    assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.email,graduateForm.email))).length,0);
    const graduateResult=await post("/auth/registration/submit",{...graduatePayload,details:{universityBachelor:"TEST UNIVERSITY"}},ctx);
    assert.equal(graduateResult.status,201,graduateResult.data.error);
    const students=await db.select().from(studentsTable).where(eq(studentsTable.email,graduateForm.email));
    assert.equal(students.length,1);
    assert.equal(students[0].universityBachelor,"TEST UNIVERSITY");
    assert.equal(students[0].highSchool,null);
    assert.equal((await db.select().from(applicationsTable).where(eq(applicationsTable.studentId,students[0].id))).length,1);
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
