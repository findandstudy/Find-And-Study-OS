import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import express from "express";
import { and, eq, inArray, isNull } from "drizzle-orm";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,usersTable,studentsTable,documentsTable,documentProfileReviewsTable,auditLogsTable,catalogOptionsTable}=await import("@workspace/db");
const {requestDocumentProfileReview,requestStudentEducationReview}=await import("../src/lib/documentProfileReview");
const {runEducationExtraction}=await import("../src/lib/educationAutoExtract");
const {default:documentsRouter}=await import("../src/routes/documents");
const {default:intakeRouter}=await import("../src/routes/student-document-intake");
const {feedBus}=await import("../src/lib/feedBus");
const {getSession,createSession,deleteSession}=await import("../src/lib/replitAuth");
const tag=randomUUID();
const users=await db.insert(usersTable).values(["super_admin","student","student","staff"].map((role,i)=>({role,isActive:true,email:`TEST-review-${tag}-${i}@findandstudy.com`,firstName:"TEST",lastName:"REVIEW",permissionOverrides:{"records.view_others":false,"records.view_unassigned":false}}))).returning();
const [student,other]=await db.insert(studentsTable).values([1,2].map(i=>({userId:users[i].id,assignedToId:users[0].id,firstName:"TEST",lastName:"REVIEW",highSchool:"EXISTING SCHOOL",gpa:"3 / 4",languageScore:"IELTS 7"}))).returning();
const [document,foreign]=await db.insert(documentsTable).values([{studentId:student.id,name:"TEST diploma.pdf",type:"diploma",status:"pending",fileKey:`test/${tag}/a.pdf`,mimeType:"application/pdf"},{studentId:other.id,name:"TEST foreign.pdf",type:"diploma",status:"pending",fileKey:`test/${tag}/b.pdf`,mimeType:"application/pdf"}]).returning();
const sessions=await Promise.all(users.map(user=>createSession({user:user as any,access_token:"TEST ONLY"},user.id)));
const impersonated=await createSession({user:users[1] as any,access_token:"TEST ONLY",originalSid:sessions[0],issued_at:(await getSession(sessions[0]))!.issued_at});
const app=express();app.use(express.json());app.use((req,_res,next)=>{
 const index=users.findIndex(u=>String(u.id)===req.headers["x-fixture-user"]);req.user=users[index] as any;
 const variant=req.headers["x-fixture-session"];
 req.cookies=variant==="missing"?{}:{sid:variant==="impersonated"?impersonated:variant==="mismatch"?sessions[2]:sessions[index]};
 req.apiTokenAuth=variant==="token";next();
});app.use("/api",documentsRouter);app.use("/api",intakeRouter);
app.use((_error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(500).json({error:"FIXTURE_FAILURE"}));
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const base=`http://127.0.0.1:${(server.address() as any).port}`,results:{check:string;pass:boolean}[]=[];
const check=(name:string,actual:unknown,expected:unknown)=>{assert.deepStrictEqual(actual,expected,name);results.push({check:name,pass:true});};
async function call(user:number,path:string,body?:unknown,variant?:string){const response=await fetch(base+"/api"+path,{method:body===undefined?"GET":"POST",headers:{"x-fixture-user":String(users[user].id),"content-type":"application/json",...(variant?{"x-fixture-session":variant}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,body:await response.json() as any};}
const current=async()=>(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)))[0];
const optionIds:number[]=[];
try {
  const before=await current();
  const ids=await Promise.all(Array.from({length:8},()=>db.transaction(tx=>requestDocumentProfileReview(tx,student.id,document.id,users[0].id))));
  check("concurrent-request-idempotency",new Set(ids).size,1);
  check("invalid-document-student-binding",await db.transaction(tx=>requestDocumentProfileReview(tx,student.id,foreign.id,users[0].id)),null);
  check("request-does-not-write-profile",await current(),before);
  const receipts=await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.resourceId,student.id),eq(auditLogsTable.action,"document_profile_review_requested")));
  check("one-atomic-request-audit",receipts.length,1);
  const queued=await call(0,`/documents/${document.id}/extract`,{});
  check("legacy-extract-is-accepted",queued.status,202);check("legacy-extract-requires-student-approval",queued.body.requiresStudentApproval,true);
  check("staff-cannot-approve-student-profile",(await call(0,"/students/me/document-intake/approve",{})).status,403);
  check("unrelated-staff-cannot-request-extraction",(await call(3,`/documents/${document.id}/extract`,{})).status,403);
  const listed=await call(1,"/students/me/document-intake/requests");
  check("self-pending-request-visible",listed.body.data.map((r:any)=>r.documentId),[document.id]);
  check("other-student-cannot-see-request",(await call(2,"/students/me/document-intake/requests")).body.data,[]);
  check("cross-student-preview-denied",(await call(2,"/students/me/document-intake/preview",{documentIds:[document.id],mode:"manual",consent:true})).status,404);
  check("AI-stays-gated",(await call(1,"/students/me/document-intake/preview",{documentIds:[document.id],mode:"ai",consent:true})).status,503);
  const preview=await call(1,"/students/me/document-intake/preview",{documentIds:[document.id],mode:"manual",consent:true});
  check("existing-document-preview-without-upload",preview.status,200);check("preview-does-not-write-profile",await current(),before);
  const payload={proposalId:preview.body.proposalId,changes:{highSchool:"CONFIRMED SCHOOL"},consent:true};
  for(const variant of ["impersonated","missing","mismatch","token"]){
    check(variant+"-cannot-supply-student-approval",(await call(1,"/students/me/document-intake/approve",payload,variant)).status,403);
    check(variant+"-cannot-authorize-AI-reading",(await call(1,"/students/me/document-intake/preview",{documentIds:[document.id],mode:"ai",consent:true},variant)).status,403);
  }
  check("delegated-session-can-preview-manually-without-writing",(await call(1,"/students/me/document-intake/preview",{documentIds:[document.id],mode:"manual",consent:true},"impersonated")).status,200);
  check("denied-delegation-preserves-profile",await current(),before);

  check("approval-consent-enforced",(await call(1,"/students/me/document-intake/approve",{...payload,consent:false})).status,400);
  check("proposal-owner-enforced",(await call(2,"/students/me/document-intake/approve",payload)).status,409);
  const fn="test_review_fault_"+tag.replaceAll("-","");
  await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='student_document_profile_approved' AND NEW.resource_id=${student.id} THEN RAISE EXCEPTION 'TEST REVIEW AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try {
    check("approval-audit-fault-rejected",(await call(1,"/students/me/document-intake/approve",payload)).status,409);
    check("approval-fault-preserves-profile",await current(),before);
    check("approval-fault-keeps-request-pending",(await call(1,"/students/me/document-intake/requests")).body.data.length,1);
  } finally {await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`);}
  check("student-approval-succeeds",(await call(1,"/students/me/document-intake/approve",payload)).status,200);
  const after=await current();check("only-confirmed-field-updated",[after.highSchool,after.gpa,after.languageScore],["CONFIRMED SCHOOL",before.gpa,before.languageScore]);
  check("approved-request-completed",(await call(1,"/students/me/document-intake/requests")).body.data,[]);
  check("exact-approval-replay",(await call(1,"/students/me/document-intake/approve",payload)).body.replay,true);
  check("legacy-auto-path-no-longer-writes-education",(await runEducationExtraction({studentId:student.id,actorUserId:users[0].id})).status,"ok");
  check("legacy-auto-path-preserves-profile",await current(),after);
  const [unchangedDocument]=await db.select().from(documentsTable).where(eq(documentsTable.id,document.id));
  check("stored-document-preserved",unchangedDocument,document);
  const faultDoc=(await db.insert(documentsTable).values({studentId:student.id,name:"TEST audit.pdf",type:"diploma",status:"pending",fileKey:`test/${tag}/fault.pdf`,mimeType:"application/pdf"}).returning())[0];
  await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='document_profile_review_requested' AND NEW.resource_id=${student.id} THEN RAISE EXCEPTION 'TEST REQUEST AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try {await assert.rejects(db.transaction(tx=>requestDocumentProfileReview(tx,student.id,faultDoc.id,users[0].id)));}
  finally {await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`);}
  const broken=await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.documentId,faultDoc.id));check("request-audit-failure-rolls-back-request",broken.length,0);
  await db.transaction(tx=>requestDocumentProfileReview(tx,student.id,faultDoc.id,users[0].id));
  const ackPreview=await call(1,"/students/me/document-intake/preview",{documentIds:[faultDoc.id],mode:"manual",consent:true});
  check("review-only-preview",ackPreview.status,200);
  const beforeAck=await current();
  check("student-can-confirm-without-overwriting-facts",(await call(1,"/students/me/document-intake/approve",{proposalId:ackPreview.body.proposalId,changes:{},consent:true,reviewOnly:true})).status,200);
  check("review-only-keeps-profile-byte-equivalent",await current(),beforeAck);
  check("review-only-closes-request",(await call(1,"/students/me/document-intake/requests")).body.data,[]);
  const inline=(await db.insert(documentsTable).values({studentId:other.id,name:"TEST legacy inline.pdf",type:"diploma",status:"pending",fileData:"VEVTVCBPTkxZ",mimeType:"application/pdf"}).returning())[0];
  check("legacy-inline-request-without-reading-bytes",(await call(0,`/documents/${inline.id}/extract`,{})).status,202);
  check("invalid-document-id-trailing-text-rejected",(await call(0,`/documents/${inline.id}junk/extract`,{})).status,400);
  check("inline-request-preserves-original-content",(await db.select().from(documentsTable).where(eq(documentsTable.id,inline.id)))[0],inline);
  const options=await db.insert(catalogOptionsTable).values([
    {category:"grading_systems",value:`TEST review 4 ${tag}`,isActive:true,metadata:{schemaVersion:1,scale:4,min:0,max:4,step:0.01}},
    {category:"exams",value:`TEST review exam ${tag}`,isActive:true,metadata:{schemaVersion:1,code:"TEST_REVIEW",kind:"numeric",min:0,max:9,step:0.5,inputMode:"number",sourceUrl:"https://example.test/exam",checkedAt:"2026-12-05"}},
  ]).returning();optionIds.push(...options.map(option=>option.id));
  const scorePreview=await call(2,"/students/me/document-intake/preview",{documentIds:[foreign.id],mode:"manual",consent:true});
  check("GPA-out-of-catalog-range-rejected",(await call(2,"/students/me/document-intake/approve",{proposalId:scorePreview.body.proposalId,changes:{gpa:"5 / 4"},consent:true})).status,422);
  check("exam-out-of-catalog-range-rejected",(await call(2,"/students/me/document-intake/approve",{proposalId:scorePreview.body.proposalId,changes:{languageScore:"TEST_REVIEW 19"},consent:true})).status,422);
  check("catalog-scores-approved-by-owner",(await call(2,"/students/me/document-intake/approve",{proposalId:scorePreview.body.proposalId,changes:{gpa:"3.5 / 4",languageScore:"TEST_REVIEW 7.5"},consent:true})).status,200);
  const peerBefore=(await db.select().from(studentsTable).where(eq(studentsTable.id,other.id)))[0];
  check("approved-scores-retain-original-scale",[peerBefore.gpa,peerBefore.languageScore],["3.5 / 4","TEST_REVIEW 7.5"]);
  const racePreview=await call(2,"/students/me/document-intake/preview",{documentIds:[foreign.id],mode:"manual",consent:true});
  const locker=await pool.connect();let attempt:ReturnType<typeof call>|undefined;
  try {
    await locker.query("BEGIN");await locker.query("SELECT id FROM students WHERE id=$1 FOR UPDATE",[other.id]);
    attempt=call(2,"/students/me/document-intake/approve",{proposalId:racePreview.body.proposalId,changes:{gpa:"3.75 / 4"},consent:true});
    let blocked=false;
    for(let i=0;i<100;i++){
      const probe=await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%students%' AND query ILIKE '%for update%' LIMIT 1");
      if(probe.rowCount){blocked=true;break;}await new Promise(resolve=>setTimeout(resolve,20));
    }
    check("catalog-race-reaches-real-locked-command",blocked,true);
    await db.update(catalogOptionsTable).set({isActive:false}).where(eq(catalogOptionsTable.id,options[0].id));
    await locker.query("COMMIT");
    check("catalog-change-before-commit-revalidated",(await attempt).status,422);
    check("catalog-race-keeps-profile-unchanged",(await db.select().from(studentsTable).where(eq(studentsTable.id,other.id)))[0],peerBefore);
  } finally {await locker.query("ROLLBACK");locker.release();if(attempt)await attempt;}
  await writeFile("/tmp/document-profile-review-tests.json",JSON.stringify({results,passed:results.length},null,2));console.log(JSON.stringify({passed:results.length}));
} finally {for(const sid of [...sessions,impersonated])await deleteSession(sid);if(optionIds.length)await db.delete(catalogOptionsTable).where(inArray(catalogOptionsTable.id,optionIds));await new Promise<void>(resolve=>server.close(()=>resolve()));await feedBus.shutdown();await pool.end();}
