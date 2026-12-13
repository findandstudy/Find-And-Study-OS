import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { resolve } from "node:path";
import { eq, and, or } from "drizzle-orm";

assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,usersTable,rolesTable,studentsTable,documentsTable,serviceFeesTable,externalContactsTable,applicationsTable,applicationEligibilityReceiptsTable}=await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() db,current_user role")).rows[0],{db:"fasos_apply_local",role:"fas_migrator"});
const {default:app}=await import("../src/app");
const {createSession}=await import("../src/lib/replitAuth");
const web=express();web.use(app);
if(process.env.RUN_MERGE_PREFLIGHT_BROWSER==="1"){
  const dist=resolve("../edcons/dist/public");web.use(express.static(dist));web.use((_req,res)=>res.sendFile(resolve(dist,"index.html")));
}
const server=web.listen(0,"127.0.0.1");await once(server,"listening");
const origin=`http://127.0.0.1:${(server.address() as any).port}`,realFetch=globalThis.fetch;
globalThis.fetch=(async(url,options)=>{assert.equal(new URL(String(url)).origin,origin,"external IO forbidden");return realFetch(url,options);}) as typeof fetch;
const checks:string[]=[],tag=randomUUID().replace(/-/g,"").slice(0,10),fault=`merge_${tag}`;
let roleAdded:number|null=null,faultInstalled=false;
const check=(name:string,a:unknown,b:unknown)=>{assert.deepEqual(a,b,name);checks.push(name);};
try{
  if(!(await db.select().from(rolesTable).where(eq(rolesTable.name,"super_admin"))).length)
    roleAdded=(await db.insert(rolesTable).values({name:"super_admin",displayName:"TEST REVIEWER",permissions:["students.view","students.edit"]}).returning())[0].id;
  async function user(role:string){return(await db.insert(usersTable).values({email:`merge-${role}-${randomUUID()}@findandstudy.com`,role,firstName:"TEST",lastName:"MERGE REVIEW",isActive:true,emailVerified:true}).returning())[0];}
  const reviewer=await user("super_admin"),admin=await user("admin"),ownerA=await user("student"),ownerB=await user("student");
  const contact=`merge-pair-${tag}@findandstudy.com`;
  const [source]=await db.insert(studentsTable).values({firstName:"TEST",lastName:"MERGE SOURCE",userId:ownerA.id,email:contact,phone:"+90 555 000 1234",passportNumber:`TEST${tag}`}).returning();
  const [target]=await db.insert(studentsTable).values({firstName:"TEST",lastName:"MERGE PRIMARY",userId:ownerB.id,email:contact.toUpperCase(),phone:"905550001234",passportNumber:`TEST${tag}`}).returning();
  const [application]=await db.insert(applicationsTable).values({studentId:source.id,stage:"inquiry",universityName:"TEST HISTORY"}).returning();
  await db.insert(applicationEligibilityReceiptsTable).values({applicationId:application.id,studentId:source.id,createdBy:reviewer.id,purpose:"pre_submit",source:"manual_review",decision:"review_required",contentHash:"1".repeat(64),snapshot:{authorizationEffect:"NONE",testFixture:true}});
  await db.insert(documentsTable).values({studentId:source.id,name:"TEST merge fixture.pdf",type:"other",status:"pending"});
  await db.insert(serviceFeesTable).values({studentId:source.id,totalAmount:"1000",currency:"USD"});
  await db.insert(externalContactsTable).values({studentId:source.id,channel:"webchat",externalId:`TEST-MERGE-${tag}`});
  async function cookie(actor:typeof reviewer,extra: { originalSid?:string }={}) {
    const csrf=randomUUID();
    const sid=await createSession({access_token:"synthetic",user:{...actor,replitId:`test-${actor.id}`,language:"en"}},actor.id);
    // Seed the inconsistent historical row explicitly. The issuer now rejects this binding.
    if (extra.originalSid) await pool.query("UPDATE sessions SET sess=sess || $1::jsonb WHERE sid=$2", [JSON.stringify(extra),sid]);
    return `sid=${sid}; csrf_token=${csrf}`;
  }
  const reviewerCookie=await cookie(reviewer),adminCookie=await cookie(admin),studentCookie=await cookie(ownerA);
  const body={sourceId:source.id,targetId:target.id,expectedActorId:reviewer.id},path="/api/admin/data-quality/student-merge/preview";
  async function resetRate(){await pool.query("DELETE FROM pg_rate_limits WHERE key=$1",[`student-merge-preflight:user:${reviewer.id}`]);}
  async function call(data:unknown=body,auth=reviewerCookie,extra:Record<string,string>={}){
    const r=await fetch(origin+path,{method:"POST",headers:{"content-type":"application/json",cookie:auth,"x-csrf-token":auth.split("csrf_token=")[1],...extra},body:JSON.stringify(data)});
    return {status:r.status,body:await r.json() as any,cache:r.headers.get("cache-control")};
  }
  async function preserved(){return JSON.stringify({students:await db.select().from(studentsTable).where(or(eq(studentsTable.id,source.id),eq(studentsTable.id,target.id))),
    applications:await db.select().from(applicationsTable).where(eq(applicationsTable.id,application.id)),
    receipts:await db.select().from(applicationEligibilityReceiptsTable).where(eq(applicationEligibilityReceiptsTable.applicationId,application.id)),
    documents:await db.select().from(documentsTable).where(eq(documentsTable.studentId,source.id)),
    finance:await db.select().from(serviceFeesTable).where(eq(serviceFeesTable.studentId,source.id)),
    contacts:await db.select().from(externalContactsTable).where(eq(externalContactsTable.studentId,source.id))});}
  const before=await preserved();
  let r=await call();check("direct reviewer preview",r.status,200);check("preview private",r.cache,"private, no-store");
  check("candidate matches are not identity verification",r.body.matches,{email:true,phone:true,passport:true});
  check("no executable authority",[r.body.canExecute,r.body.authorizationEffect,r.body.recordsChanged],[false,"NONE",0]);
  check("separate login accounts flagged",r.body.blockers.includes("SEPARATE_LOGIN_ACCOUNTS"),true);
  check("immutable history flagged",r.body.blockers.includes("IMMUTABLE_HISTORY_REQUIRES_MAPPING"),true);
  check("unadopted scoped references are unknown",r.body.coverage.scopedOrUnclassifiedForeignKeys>0,true);
  check("non-FK coverage explicitly incomplete",r.body.coverage.nonForeignKeyReferences,"not_yet_adopted");
  for(const [group,count] of [["applications",1],["documents",1],["finance",1],["communication",1],["history",1]])
    check(`actual ${group} reference count`,r.body.relationships.find((x:any)=>x.group===group).source,count);
  for(const sensitive of [contact,source.phone,source.passportNumber,"MERGE SOURCE","MERGE PRIMARY"])
    check("preview omits raw identity "+String(sensitive).slice(0,5),JSON.stringify(r.body).includes(sensitive!),false);
  check("unknown fields cannot force execution",(await call({...body,force:true})).status,400);
  check("same record rejected",(await call({...body,targetId:source.id})).status,400);
  check("missing record does not enumerate",(await call({...body,targetId:2147483647})).status,404);
  check("stale account binding denied",(await call({...body,expectedActorId:ownerA.id})).status,409);
  check("admin cannot inherit reviewer corridor",(await call({...body,expectedActorId:admin.id},adminCookie)).status,403);
  check("student cannot use preview",(await call({...body,expectedActorId:ownerA.id},studentCookie)).status,403);
  await resetRate();
  await db.update(usersTable).set({permissionOverrides:{"students.edit":false}}).where(eq(usersTable.id,reviewer.id));
  check("current explicit deny applies to super admin",(await call()).status,403);
  await db.update(usersTable).set({permissionOverrides:null}).where(eq(usersTable.id,reviewer.id));
  check("restored current permission succeeds",(await call()).status,200);
  const impersonated=await cookie(reviewer,{originalSid:studentCookie.split("sid=")[1].split(";")[0]});
  check("unbound impersonation denied",(await call(body,impersonated)).status,401);
  check("invalid bearer cannot replace session",(await call(body,reviewerCookie,{authorization:"Bearer synthetic"})).status,401);
  await assert.rejects(db.transaction(async tx=>{await tx.update(applicationsTable).set({studentId:target.id}).where(eq(applicationsTable.id,application.id));}),error=>(error as any).cause?.code==="23503");checks.push("real composite FK rejects historical identity rewrite");
  await pool.query(`CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='student_merge_previewed' AND NEW.user_id=${reviewer.id} THEN RAISE EXCEPTION 'INJECTED_MERGE_PREVIEW_AUDIT_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`);faultInstalled=true;
  const auditFault=await call();check("audit fault returns no preview",auditFault.status,500);check("failed preview has no comparison payload",auditFault.body.matches,undefined);
  await pool.query(`DROP TRIGGER ${fault} ON audit_logs; DROP FUNCTION ${fault}()`);faultInstalled=false;
  check("all business and historical records unchanged",await preserved(),before);
  if(process.env.RUN_MERGE_PREFLIGHT_BROWSER==="1"){
    const {assertStudentMergePreflightBrowser}=await import("./assert-student-merge-preflight-browser");
    console.log(JSON.stringify({browser:await assertStudentMergePreflightBrowser({origin,reviewer,reviewerCookie,sourceId:source.id,targetId:target.id})}));
    checks.push("EN TR AR built preview and visible current revocation error");
  }
  await resetRate();
  const reviewerB=await user("super_admin"),reviewerC=await user("super_admin"),cookieB=await cookie(reviewerB),cookieC=await cookie(reviewerC);
  await pool.query(`CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='student_merge_previewed' AND NEW.resource_id=${source.id} THEN PERFORM pg_sleep(4); END IF; RETURN NEW; END $$; CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`);faultInstalled=true;
  const delayStart=Date.now(),pendingA=call(),pendingB=call({...body,expectedActorId:reviewerB.id},cookieB);
  let sleeping=0;const deadline=Date.now()+1500;
  while(Date.now()<deadline){sleeping=(await pool.query("SELECT count(*)::integer n FROM pg_stat_activity WHERE usename=current_user AND wait_event='PgSleep'")).rows[0].n;if(sleeping>=2)break;await new Promise(resolve=>setTimeout(resolve,25));}
  check("two real SQL operations occupy preview slots",sleeping,2);
  check("third concurrent request is bounded",(await call({...body,expectedActorId:reviewerC.id},cookieC)).status,429);
  check("SQL timeout produces no comparison",(await Promise.all([pendingA,pendingB])).map(x=>[x.status,x.body.matches]),[[500,undefined],[500,undefined]]);
  check("delayed SQL cancelled within bounded window",Date.now()-delayStart<4000,true);
  await pool.query(`DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`);faultInstalled=false;
  check("preview recovers after timeout",(await call()).status,200);
  await resetRate();
  for(let i=0;i<10;i++)assert.equal((await call()).status,200);
  const limited=await call();check("DB-backed per-actor rate limit",[limited.status,limited.body.code],[429,"MERGE_PREVIEW_RATE_LIMIT"]);
  check("business rows still unchanged after pressure",await preserved(),before);
  console.log(JSON.stringify({passed:checks.length,checks,actualProviderRequests:0,mergedRecords:0}));
}finally{
  if(faultInstalled)await pool.query(`DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`);
  if(roleAdded)await db.delete(rolesTable).where(eq(rolesTable.id,roleAdded));
  globalThis.fetch=realFetch;
  for(const path of ["../src/lib/feedBus","../src/lib/notificationBus","../src/lib/publicCatalogInvalidationBus","../src/lib/inbox/eventBus"]){const m=await import(path);for(const bus of Object.values(m) as any[])if(bus&&typeof bus.shutdown==="function")await bus.shutdown();}
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();
}
