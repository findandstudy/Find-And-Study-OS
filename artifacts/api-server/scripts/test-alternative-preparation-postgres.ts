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
  async function cookie(actor:typeof staff,extra={}){const csrf=randomUUID(),sid=await createSession({access_token:"synthetic",user:{...actor,replitId:`test-${actor.id}`,language:"en"},...extra},actor.id);return `sid=${sid}; csrf_token=${csrf}`;}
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

  const {drainAlternativePreparation,alternativePreparationEnabled}=await import("../src/lib/alternativePreparation");
  const {recordApplicationEligibility}=await import("@workspace/portal-runner/admission/applicationEligibilityReceipt");
  const {assessStudentApplicationEligibility}=await import("@workspace/portal-runner/admission/applicationEligibilityRepository");
  check("production origin is disabled",alternativePreparationEnabled({APP_BASE_URL:"https://apply.findandstudy.com",DATABASE_URL:"postgresql://x@localhost/fasos_staging"}),false);
  check("wrong DB is disabled",alternativePreparationEnabled({APP_BASE_URL:"https://staging.findandstudy.com",DATABASE_URL:"postgresql://x@localhost/fasos_apply"}),false);
  check("exact staging configuration enabled",alternativePreparationEnabled({APP_BASE_URL:"https://staging.findandstudy.com",DATABASE_URL:"postgresql://x@localhost/fasos_staging"}),true);
  const job=async(appId=application.id)=>(await pool.query("SELECT * FROM application_alternative_preparations WHERE application_id=$1",[appId])).rows[0];
  async function intent(appId:number,actor:number|null=null){return db.transaction(async tx=>recordApplicationEligibility(tx,{applicationId:appId,studentId:student.id,actorUserId:actor,source:"public_apply",purpose:"creation",assessment:await assessStudentApplicationEligibility(student.id,program.id,tx,true)}));}
  const originals=JSON.stringify({app:(await db.select().from(applicationsTable).where(eq(applicationsTable.id,application.id)))[0],profile:(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)))[0]});
  await assert.rejects(db.transaction(async tx=>{await recordApplicationEligibility(tx,{applicationId:application.id,studentId:student.id,actorUserId:null,source:"embed",purpose:"creation",assessment:await assessStudentApplicationEligibility(student.id,program.id,tx,true)});throw new Error("ROLLBACK_INTENT");}),/ROLLBACK_INTENT/);
  check("rolled-back intent has no queue job",await job(),undefined);
  await intent(application.id);
  check("anonymous creation queues once",[(await job()).status,(await job()).attempts],["queued",0]);
  const lock=await pool.connect();try{await lock.query("BEGIN");await lock.query("SELECT receipt_id FROM application_alternative_preparations WHERE application_id=$1 FOR UPDATE",[application.id]);check("concurrent held job is skipped",await drainAlternativePreparation(),0);await lock.query("ROLLBACK");}finally{lock.release();}
  check("rollback releases recoverable job",(await job()).attempts,0);
  await pool.query(`CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='application_alternative_prepared' AND NEW.resource_id=${application.id} THEN RAISE EXCEPTION 'INJECTED_PREPARATION_AUDIT_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`);faultInstalled=true;
  await assert.rejects(drainAlternativePreparation());checks.push("audit fault rejects drain");
  check("audit fault rolls back attempt and draft",[(await job()).attempts,(await job()).snapshot],[0,null]);
  await pool.query(`DROP TRIGGER ${fault} ON audit_logs; DROP FUNCTION ${fault}()`);faultInstalled=false;
  const one=drainAlternativePreparation(),two=drainAlternativePreparation();check("one in-flight drain per process",one===two,true);await Promise.all([one,two]);
  const prepared=await job();check("prepared once after recovery",[prepared.status,prepared.attempts],["ready",1]);
  check("exact eligible alternative, hidden programme omitted",prepared.snapshot.alternativeOffer.alternatives.map((x:any)=>x.program.id),[alternative.id]);
  check("draft grants no communication",prepared.snapshot.alternativeOffer.communicationAuthorized,false);
  check("draft creates no published offer",(await pool.query("SELECT count(*)::int n FROM application_eligibility_receipts WHERE application_id=$1 AND purpose='alternative_offer'",[application.id])).rows[0].n,0);
  check("terminal drain does not repeat",await drainAlternativePreparation(),0);
  await assert.rejects(pool.query("UPDATE application_alternative_preparations SET status='queued',completed_at=NULL,snapshot=NULL,content_hash=NULL WHERE application_id=$1",[application.id]),/immutable/);checks.push("terminal draft immutable");
  let r=await call("");check("current staff sees draft",[r.status,r.body.preparation.status,r.body.preparation.draft.alternatives[0].program.id],[200,"ready",alternative.id]);
  check("student cannot see unpublished preparation",(await call("",undefined,studentCookie)).body.preparation,null);
  check("foreign student cannot read preparation",(await call("",undefined,foreignCookie)).status,404);
  await db.update(usersTable).set({permissionOverrides:{"applications.create":false}}).where(eq(usersTable.id,staff.id));
  check("current create revoke hides draft",(await call("")).body.preparation,null);
  await db.update(usersTable).set({permissionOverrides:null}).where(eq(usersTable.id,staff.id));
  const fresh=await call("/preview",{});check("manual refresh works",fresh.status,200);
  await db.update(programsTable).set({tuitionFee:12000}).where(eq(programsTable.id,alternative.id));
  check("stale draft cannot publish after price drift",(await call("/publish",{contentHash:fresh.body.contentHash,previewAt:fresh.body.previewAt,confirm:true})).status,409);
  await db.update(programsTable).set({tuitionFee:11000}).where(eq(programsTable.id,alternative.id));
  async function another(){return (await db.insert(applicationsTable).values({studentId:student.id,programId:program.id,universityId:university.id,stage:"eligibility_review"}).returning())[0];}
  const changed=await another();await intent(changed.id);await db.update(applicationsTable).set({stage:"inquiry"}).where(eq(applicationsTable.id,changed.id));await drainAlternativePreparation();
  check("stage change cancels providerless preparation",[(await job(changed.id)).status,(await job(changed.id)).reason],["cancelled","case_changed"]);
  const stale=await another();await intent(stale.id);await db.update(universitiesTable).set({admissionValidUntil:new Date(now-1000)}).where(eq(universitiesTable.id,alternativeUniversity.id));await drainAlternativePreparation();
  check("current expired evidence yields empty draft",[(await job(stale.id)).status,(await job(stale.id)).snapshot.alternativeOffer.alternatives.length],["empty",0]);
  await db.update(universitiesTable).set({admissionValidUntil:new Date(now+86400000)}).where(eq(universitiesTable.id,alternativeUniversity.id));
  const retry=await another();await intent(retry.id);
  await pool.query(`CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.application_id=${retry.id} AND NEW.snapshot IS NOT NULL THEN PERFORM pg_sleep(4); END IF; RETURN NEW; END $$; CREATE TRIGGER ${fault} BEFORE UPDATE ON application_alternative_preparations FOR EACH ROW EXECUTE FUNCTION ${fault}()`);faultInstalled=true;
  const started=Date.now();await drainAlternativePreparation();check("SQL delay rolls back draft and schedules retry",[(await job(retry.id)).status,(await job(retry.id)).attempts,(await job(retry.id)).snapshot],["queued",1,null]);
  check("SQL delay is cancelled within budget",Date.now()-started<3500,true);
  await pool.query(`DROP TRIGGER ${fault} ON application_alternative_preparations; DROP FUNCTION ${fault}()`);faultInstalled=false;
  await pool.query("UPDATE application_alternative_preparations SET attempts=5,next_attempt_at=now()-interval '1 second' WHERE application_id=$1",[retry.id]);
  await db.update(programsTable).set({isActive:false}).where(eq(programsTable.id,program.id));await drainAlternativePreparation();
  check("sixth failure is terminal",[(await job(retry.id)).status,(await job(retry.id)).attempts,(await job(retry.id)).reason],["dead",6,"retry_exhausted"]);
  await db.update(programsTable).set({isActive:true}).where(eq(programsTable.id,program.id));
  const disconnected=await another();await intent(disconnected.id);
  const lost=await pool.connect();lost.on("error",()=>{});
  try{await lost.query("BEGIN");const pid=(await lost.query("SELECT pg_backend_pid() pid")).rows[0].pid;
    await lost.query("UPDATE application_alternative_preparations SET attempts=1 WHERE application_id=$1",[disconnected.id]);
    check("owned execution backend disconnects",(await pool.query("SELECT pg_terminate_backend($1) stopped",[pid])).rows[0].stopped,true);
  }finally{lost.release(true);}
  await drainAlternativePreparation();check("connection loss recovers exactly once",[(await job(disconnected.id)).status,(await job(disconnected.id)).attempts],["ready",1]);
  const [noProgram]=await db.insert(applicationsTable).values({studentId:student.id,stage:"eligibility_review"}).returning();
  const missing=await fetch(`${origin}/api/applications/${noProgram.id}/alternatives/preview`,{method:"POST",headers:{"content-type":"application/json",cookie:staffCookie,"x-csrf-token":staffCookie.split("csrf_token=")[1]},body:"{}"});
  check("missing program preserves safe not-available response",missing.status,404);
  check("original application and profile preserved",JSON.stringify({app:(await db.select().from(applicationsTable).where(eq(applicationsTable.id,application.id)))[0],profile:(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)))[0]}),originals);
  if(process.env.RUN_ALTERNATIVE_BROWSER==="1"){
    const {assertAlternativePreparationBrowser}=await import("./assert-alternative-preparation-browser");
    console.log(JSON.stringify({automaticDraftBrowser:await assertAlternativePreparationBrowser({origin,applicationId:application.id,staffCookie,staffId:staff.id,studentCookie,programName:program.name})}));
    const {assertApplicationAlternativesBrowser}=await import("./assert-application-alternatives-browser");
    console.log(JSON.stringify({publicationBrowser:await assertApplicationAlternativesBrowser({origin,applicationId:application.id,staffCookie,studentCookie,programName:program.name})}));
    checks.push("automatic draft EN/TR/AR built UI and normal publication/student choice/two PDFs");
  }
  console.log(JSON.stringify({passed:checks.length,checks,actualProviderRequests:0,automaticApplications:0}));
}catch(error){ console.error(JSON.stringify({testFailure:error instanceof Error?error.message:"test failed"}));throw error; }finally{
  if(faultInstalled)await pool.query(`DROP TRIGGER IF EXISTS ${fault} ON audit_logs; DROP TRIGGER IF EXISTS ${fault} ON application_alternative_preparations;DROP FUNCTION ${fault}()`);
  globalThis.fetch=realFetch;await feedBus.shutdown();await notificationBus.shutdown();await publicCatalogInvalidationBus.shutdown();await inboxBus.shutdown();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();
}
