import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { resolve } from "node:path";
import { eq, and } from "drizzle-orm";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"})) assert.equal(process.env[key],value);
const {db,pool,usersTable,studentsTable,studentRegistrationProfilesTable,applicationsTable,applicationEligibilityReceiptsTable:offers,applicationAlternativeDecisionsTable:decisions,universitiesTable,programsTable,countriesTable,catalogOptionsTable,agentsTable}=await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() db,current_user role")).rows[0],{db:"fasos_apply_local",role:"fas_migrator"});
const {default:app}=await import("../src/app");
const {createSession}=await import("../src/lib/replitAuth");
const {feedBus}=await import("../src/lib/feedBus");
const {notificationBus}=await import("../src/lib/notificationBus");
const {publicCatalogInvalidationBus}=await import("../src/lib/publicCatalogInvalidationBus");
const {inboxBus}=await import("../src/lib/inbox/eventBus");
const tag=randomUUID().slice(0,8),checks:string[]=[], fault=`alternative_${tag}`, ip=`198.19.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
const check=(name:string,a:unknown,b:unknown)=>{assert.deepEqual(a,b,name);checks.push(name);};
const web=express();web.use(app);
if(process.env.RUN_ALTERNATIVE_BROWSER==="1"){
  const dist=resolve("../edcons/dist/public");web.use(express.static(dist));web.use((_req,res)=>res.sendFile(resolve(dist,"index.html")));
}
const server=web.listen(0,"127.0.0.1"); await once(server,"listening");
const origin=`http://127.0.0.1:${(server.address() as any).port}`,realFetch=globalThis.fetch;
globalThis.fetch=(async(url,options)=>{assert.equal(new URL(String(url)).origin,origin,"external IO forbidden");return realFetch(url,options);}) as typeof fetch;
let faultInstalled=false;
try{
  await db.insert(countriesTable).values({name:"Türkiye",code:"TR"}).onConflictDoNothing();
  for(const [category,value,metadata] of [["grading_systems","TEST 100",{schemaVersion:1,scale:100,min:0,max:100,step:.01}],["currency","USD",null]] as const){
    const rows=await db.select().from(catalogOptionsTable).where(and(eq(catalogOptionsTable.category,category),eq(catalogOptionsTable.isActive,true)));
    if(!rows.some(row=>category==="currency"?row.value===value:(row.metadata as any)?.scale===100)) await db.insert(catalogOptionsTable).values({category,value,metadata,isActive:true});
  }
  const examDefault=EXAM_DEFAULTS.find(row=>row.metadata.code==="IELTS_ACADEMIC")!;
  const examRows=await db.select().from(catalogOptionsTable).where(and(eq(catalogOptionsTable.category,"exams"),eq(catalogOptionsTable.isActive,true)));
  if(!examRows.some(row=>(row.metadata as any)?.code==="IELTS_ACADEMIC"))await db.insert(catalogOptionsTable).values({category:"exams",...examDefault,isActive:true});
  async function user(role:string){return (await db.insert(usersTable).values({email:`alternative-${role}-${randomUUID()}@findandstudy.com`,role,firstName:"TEST",lastName:"ALTERNATIVES",isActive:true,emailVerified:true}).returning())[0];}
  const studentUser=await user("student"),staff=await user("super_admin"),foreign=await user("student");
  async function cookie(actor:typeof staff,extra: { originalSid?:string }={}) {
    const csrf=randomUUID();
    const sid=await createSession({access_token:"synthetic",user:{...actor,replitId:`test-${actor.id}`,language:"en"}},actor.id);
    // Seed the inconsistent historical row explicitly. The issuer now rejects this binding.
    if (extra.originalSid) await pool.query("UPDATE sessions SET sess=sess || $1::jsonb WHERE sid=$2", [JSON.stringify(extra),sid]);
    return `sid=${sid}; csrf_token=${csrf}`;
  }
  const staffCookie=await cookie(staff),studentCookie=await cookie(studentUser),foreignCookie=await cookie(foreign);
  const [student]=await db.insert(studentsTable).values({userId:studentUser.id,firstName:"TEST",lastName:"ALTERNATIVES",nationality:"TR",gpa:"64 / 100",languageScore:"IELTS_ACADEMIC 7",email:studentUser.email}).returning();
  await db.insert(studentRegistrationProfilesTable).values({userId:studentUser.id,completedEducationLevel:"high_school"});
  const now=Date.now(),base={country:"Türkiye",city:`TEST City ${tag}`,status:"open",universityType:"Private",isActive:true,nationalityPolicy:"restricted",acceptedNationalityCodes:["TR"],defaultRequiredEducationLevel:"high_school",defaultGradeScale:"100",defaultLanguageRequirements:[{test:"IELTS_ACADEMIC",overall:6.5}],admissionSourceUrl:"https://example.org/admissions",admissionVerifiedAt:new Date(now-86400000),admissionValidUntil:new Date(now+86400000)};
  const [university]=await db.insert(universitiesTable).values({...base,name:`TEST Selected ${tag}`,defaultMinGradeValue:65}).returning();
  const [alternativeUniversity]=await db.insert(universitiesTable).values({...base,name:`TEST Alternative ${tag}`,defaultMinGradeValue:63}).returning();
  const programBase={name:`TEST Business ${tag}`,degree:"Bachelor",language:"English",tuitionFee:10000,currency:"USD",feeType:"Per Year",isActive:true};
  const [program]=await db.insert(programsTable).values({...programBase,universityId:university.id}).returning();
  const [alternative]=await db.insert(programsTable).values({...programBase,universityId:alternativeUniversity.id,tuitionFee:11000}).returning();
  const [hiddenUniversity]=await db.insert(universitiesTable).values({...base,name:`TEST Hidden ${tag}`,universityType:"TEST HIDDEN",defaultMinGradeValue:63}).returning();
  await db.insert(programsTable).values({...programBase,universityId:hiddenUniversity.id});
  const [application]=await db.insert(applicationsTable).values({studentId:student.id,programId:program.id,universityId:university.id,stage:"eligibility_review",tuitionFee:10000,currency:"USD"}).returning();
  const path=`/api/applications/${application.id}/alternatives`;
  async function call(suffix:string,body?:unknown,auth=staffCookie,extra:Record<string,string>={}){const r=await fetch(origin+path+suffix,{method:body===undefined?"GET":"POST",headers:{"content-type":"application/json","X-Forwarded-For":ip,cookie:auth,"x-csrf-token":auth.split("csrf_token=")[1],...extra},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any,cache:r.headers.get("cache-control")};}
  const original=JSON.stringify(await db.select().from(applicationsTable).where(eq(applicationsTable.id,application.id)));
  let profile=JSON.stringify(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)));
  let x=await call("/preview",{});
  check("staff preview",x.status,200);check("shared GPA assessment retains shortfall",x.body.assessment.academicStatus,"not_met");
  check("only compatible exact program alternative",x.body.alternatives.map((x:any)=>x.program.id),[alternative.id]);
  check("preview is private",x.cache,"private, no-store");
  check("preview does not persist offer",(await db.select().from(offers).where(eq(offers.applicationId,application.id))).length,0);
  const preview=x.body,publication={contentHash:preview.contentHash,previewAt:preview.previewAt,confirm:true};
  check("student cannot prepare",(await call("/preview",{},studentCookie)).status,403);
  check("foreign student cannot read",(await call("",undefined,foreignCookie)).status,404);
  check("unknown fields cannot override profile",(await call("/preview",{gradeValue:100})).status,400);
  await db.update(usersTable).set({permissionOverrides:{"applications.create":false}}).where(eq(usersTable.id,staff.id));
  check("current explicit permission revocation blocks prepare",(await call("/preview",{})).status,403);
  await db.update(usersTable).set({permissionOverrides:null}).where(eq(usersTable.id,staff.id));
  for(const role of ["staff","admin","manager"]){
    const scoped=await user(role);await db.update(usersTable).set({branchId:202,permissionOverrides:{"applications.view":true,"applications.create":true,"records.view_others":true}}).where(eq(usersTable.id,scoped.id));
    await pool.query("UPDATE applications SET branch_id=101,assigned_to_id=$2 WHERE id=$1",[application.id,scoped.id]);
    await pool.query("UPDATE students SET branch_id=101,assigned_to_id=$2 WHERE id=$1",[student.id,scoped.id]);
    check(`${role} assignment does not override branch`,(await call("/preview",{},await cookie(scoped))).status,404);
  }
  await pool.query("UPDATE applications SET branch_id=NULL,assigned_to_id=NULL WHERE id=$1",[application.id]);
  await pool.query("UPDATE students SET branch_id=NULL,assigned_to_id=NULL WHERE id=$1",[student.id]);
  const agent=await user("agent"),[agency]=await db.insert(agentsTable).values({userId:agent.id,firstName:"TEST",lastName:"ALTERNATIVE",status:"active"}).returning();
  const agentCookie=await cookie(agent);
  await pool.query("UPDATE applications SET agent_id=$2 WHERE id=$1",[application.id,agency.id]);
  await pool.query("UPDATE students SET agent_id=$2 WHERE id=$1",[student.id,agency.id]);
  check("current agency can prepare owned application",(await call("/preview",{},agentCookie)).status,200);
  await pool.query("UPDATE applications SET agent_id=NULL WHERE id=$1",[application.id]);
  check("detached application denies prior agency",(await call("/preview",{},agentCookie)).status,404);
  await pool.query("UPDATE applications SET agent_id=$2 WHERE id=$1",[application.id,agency.id]);
  await pool.query("UPDATE students SET agent_id=NULL WHERE id=$1",[student.id]);
  check("detached student denies stale application agency",(await call("/preview",{},agentCookie)).status,404);
  await pool.query("UPDATE students SET agent_id=$2 WHERE id=$1",[student.id,agency.id]);
  const agencyStaff=await user("agent_staff");
  await db.update(usersTable).set({managingAgentId:agency.id,agentStaffPermissions:["applications"]}).where(eq(usersTable.id,agencyStaff.id));
  const agencyStaffCookie=await cookie(agencyStaff);
  check("agency staff needs student access as well as application access",(await call("/preview",{},agencyStaffCookie)).status,403);
  await db.update(usersTable).set({agentStaffPermissions:["applications","students"]}).where(eq(usersTable.id,agencyStaff.id));
  check("authorized agency staff can prepare",(await call("/preview",{},agencyStaffCookie)).status,200);
  await db.update(agentsTable).set({status:"inactive"}).where(eq(agentsTable.id,agency.id));
  const inactive=(await call("/preview",{},agentCookie)).status;assert.ok([403,404].includes(inactive));checks.push("inactive agency denied after previous successful access");
  await pool.query("UPDATE applications SET agent_id=NULL WHERE id=$1",[application.id]);
  await pool.query("UPDATE students SET agent_id=NULL WHERE id=$1",[student.id]);
  check("forged hash rejected",(await call("/publish",{...publication,contentHash:"0".repeat(64)})).status,409);
  await db.update(universitiesTable).set({universityType:"TEST HIDDEN"}).where(eq(universitiesTable.id,alternativeUniversity.id));
  check("student catalogue visibility drift blocks publish",(await call("/publish",publication)).status,409);
  await db.update(universitiesTable).set({universityType:"Private"}).where(eq(universitiesTable.id,alternativeUniversity.id));
  await db.update(studentsTable).set({gpa:"62 / 100"}).where(eq(studentsTable.id,student.id));
  check("profile drift blocks publish",(await call("/publish",publication)).status,409);
  await db.update(studentsTable).set({gpa:"64 / 100"}).where(eq(studentsTable.id,student.id));
  // The deliberate fixture edit updates updated_at; commands below must
  // preserve the complete restored row, including that timestamp.
  profile=JSON.stringify(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)));
  await db.update(programsTable).set({tuitionFee:12000}).where(eq(programsTable.id,alternative.id));
  check("price drift blocks publish",(await call("/publish",publication)).status,409);
  await db.update(programsTable).set({tuitionFee:11000}).where(eq(programsTable.id,alternative.id));
  const published=await Promise.all([call("/publish",publication),call("/publish",publication)]);
  check("concurrent publication succeeds",published.map(x=>x.status),[200,200]);
  check("one offer per content",(await db.select().from(offers).where(eq(offers.applicationId,application.id))).length,1);
  check("exact publication replay",published.map(x=>x.body.replay).sort(),[false,true]);
  const offerId=published[0].body.offer.id;
  check("own student sees frozen offer",(await call("",undefined,studentCookie)).body.offers[0].id,offerId);
  const decision={offerId,requestKey:randomUUID(),decision:"interested",programId:alternative.id,consent:true};
  check("admin cannot consent for student",(await call("/decision",decision)).status,403);
  const impersonated=await cookie(studentUser,{originalSid:staffCookie.split("sid=")[1].split(";")[0]});
  check("unbound impersonation is rejected before student consent",(await call("/decision",decision,impersonated)).status,401);
  check("invalid bearer cannot replace direct student session",(await call("/decision",decision,studentCookie,{authorization:"Bearer synthetic"})).status,401);
  check("foreign consent denied",(await call("/decision",decision,foreignCookie)).status,404);
  check("unoffered program rejected",(await call("/decision",{...decision,programId:program.id},studentCookie)).status,409);
  await db.update(universitiesTable).set({universityType:"TEST HIDDEN"}).where(eq(universitiesTable.id,alternativeUniversity.id));
  check("old offer cannot reopen hidden student catalogue option",(await call("/decision",decision,studentCookie)).status,409);
  await db.update(universitiesTable).set({universityType:"Private"}).where(eq(universitiesTable.id,alternativeUniversity.id));
  await db.update(programsTable).set({quota:0}).where(eq(programsTable.id,alternative.id));
  check("filled quota cannot be selected from an old offer",(await call("/decision",decision,studentCookie)).status,409);
  await db.update(programsTable).set({quota:null}).where(eq(programsTable.id,alternative.id));
  await db.update(programsTable).set({tuitionFee:12000}).where(eq(programsTable.id,alternative.id));
  check("choice rechecks current price",(await call("/decision",decision,studentCookie)).status,409);
  await db.update(programsTable).set({tuitionFee:11000}).where(eq(programsTable.id,alternative.id));
  x=await call("/decision",decision,studentCookie);check("direct student choice",[x.status,x.body.replay],[200,false]);
  check("choice retry is idempotent",(await call("/decision",decision,studentCookie)).body.replay,true);
  check("key cannot be rebound",(await call("/decision",{...decision,decision:"request_adviser",programId:null},studentCookie)).status,409);
  check("one decision receipt",(await db.select().from(decisions).where(eq(decisions.offerId,offerId))).length,1);
  await assert.rejects(pool.query("UPDATE application_alternative_decisions SET decision='not_interested',program_id=NULL WHERE offer_id=$1",[offerId]),/immutable/);checks.push("decision immutable");
  await assert.rejects(pool.query("DELETE FROM application_alternative_decisions WHERE offer_id=$1",[offerId]),/immutable/);checks.push("decision deletion blocked");
  if(process.env.RUN_ALTERNATIVE_BROWSER==="1"){
    const {assertApplicationAlternativesBrowser}=await import("./assert-application-alternatives-browser");
    console.log(JSON.stringify({browser:await assertApplicationAlternativesBrowser({origin,applicationId:application.id,staffCookie,studentCookie,programName:program.name})}));
    checks.push("built UI staff publication, student decision, contextual program and both PDFs");
  }
  await pool.query(`CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='application_alternative_decided' AND NEW.resource_id=${application.id} THEN RAISE EXCEPTION 'INJECTED_ALTERNATIVE_AUDIT_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`);faultInstalled=true;
  x=await call("/decision",{...decision,requestKey:randomUUID(),decision:"request_adviser",programId:null},studentCookie);
  check("audit failure blocks command",x.status,500);
  check("late failure rolls back decision",(await db.select().from(decisions).where(eq(decisions.offerId,offerId))).length,1);
  await pool.query(`DROP TRIGGER ${fault} ON audit_logs; DROP FUNCTION ${fault}()`);faultInstalled=false;
  await db.update(universitiesTable).set({admissionValidUntil:new Date(now-1000)}).where(eq(universitiesTable.id,alternativeUniversity.id));
  check("expired evidence blocks interested choice",(await call("/decision",{...decision,requestKey:randomUUID()},studentCookie)).status,409);
  check("expired policy not offered as eligible",(await call("/preview",{})).body.alternatives.length,0);
  check("original application unchanged",JSON.stringify(await db.select().from(applicationsTable).where(eq(applicationsTable.id,application.id))),original);
  check("student profile unchanged",JSON.stringify(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id))),profile);
  console.log(JSON.stringify({passed:checks.length,checks,actualProviderRequests:0,automaticApplications:0}));
}catch(error){ console.error(JSON.stringify({testFailure:error instanceof Error?error.message:"test failed"}));throw error; }finally{
  if(faultInstalled)await pool.query(`DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`);
  globalThis.fetch=realFetch;await feedBus.shutdown();await notificationBus.shutdown();await publicCatalogInvalidationBus.shutdown();await inboxBus.shutdown();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();
}
