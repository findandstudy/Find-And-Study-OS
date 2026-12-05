import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {writeFile,readFile} from "node:fs/promises";
import express from "express";
import {and,eq} from "drizzle-orm";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,usersTable,studentsTable,documentsTable,educationRecordsTable,documentProfileReviewsTable,auditLogsTable}=await import("@workspace/db");
const {default:router}=await import("../src/routes/ai-extract");
const {requestStudentEducationReview}=await import("../src/lib/documentProfileReview");
const {feedBus}=await import("../src/lib/feedBus");
const tag=randomUUID();
const users=await db.insert(usersTable).values(["super_admin","staff","super_admin"].map((role,i)=>({role,isActive:true,email:`TEST-extract-review-${tag}-${i}@findandstudy.com`,firstName:"TEST",lastName:"REVIEW",permissionOverrides:{"records.view_others":false,"records.view_unassigned":false}}))).returning();
const [student,empty]=await db.insert(studentsTable).values(["WITH DOC","EMPTY"].map(lastName=>({firstName:"TEST",lastName,assignedToId:users[0].id,highSchool:"PRESERVE",gpa:"3 / 4",languageScore:"IELTS 7"}))).returning();
const [doc]=await db.insert(documentsTable).values({studentId:student.id,name:"TEST diploma.pdf",type:"diploma",status:"pending",fileKey:`test/${tag}/diploma.pdf`,mimeType:"application/pdf"}).returning();
const [record]=await db.insert(educationRecordsTable).values({studentId:student.id,level:"bachelor",schoolName:"PRESERVE UNIVERSITY",gpa:"3.0",gpaType:"4.0",source:"manual"}).returning();
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.user=users.find(user=>String(user.id)===req.headers["x-fixture-user"]) as any;next();});app.use("/api",router);
app.use((_error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(500).json({error:"FIXTURE_FAILURE"}));
const server=app.listen(0,"127.0.0.1");await once(server,"listening");const base=`http://127.0.0.1:${(server.address() as any).port}`;
const checks:{name:string;pass:true}[]=[];const check=(name:string,actual:unknown,expected:unknown)=>{assert.deepEqual(actual,expected,name);checks.push({name,pass:true});};
async function call(user:number,body:unknown){const response=await fetch(base+"/api/ai/extract-document",{method:"POST",headers:{"x-fixture-user":String(users[user].id),"content-type":"application/json"},body:JSON.stringify(body)});return {status:response.status,body:await response.json() as any,cache:response.headers.get("cache-control")};}
const all=async()=>({student:(await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)))[0],doc:(await db.select().from(documentsTable).where(eq(documentsTable.id,doc.id)))[0],education:await db.select().from(educationRecordsTable).where(eq(educationRecordsTable.studentId,student.id))});
try {
 const before=await all();
 for(const id of [0,-1,1.2,[],[student.id],`${student.id}junk`,Number.MAX_SAFE_INTEGER+1])check("invalid-student-id-"+JSON.stringify(id),(await call(2,{studentId:id})).status,400);
 for(let i=0;i<3;i++)check("remaining-invalid-input-rate-budget-"+i,(await call(2,{studentId:0})).status,400);
 check("existing-rate-limit-not-relaxed",(await call(2,{studentId:0})).status,429);
 check("unrelated-staff-denied-before-provider-or-private-level-lookup",(await call(1,{studentId:student.id,documents:[{type:"pdf",data:"TEST",label:"diploma"}]})).status,403);
 check("unknown-student-does-not-create-intent",(await call(0,{studentId:2147483000})).status,404);
 check("stored-evidence-required",(await call(0,{studentId:empty.id})).status,422);
 const accepted=await call(0,{studentId:student.id,documents:[{type:"pdf",data:"IGNORED_UNSTORED_BYTES",label:"diploma"}]});
 check("existing-profile-creates-durable-review-without-provider",accepted.status,202);
 check("existing-profile-needs-student-approval",accepted.body.requiresStudentApproval,true);
 check("response-never-claims-profile-written",accepted.body.profileUpdated,false);
 check("no-model-output-is-treated-as-verified-profile",accepted.body.extracted,{});
 check("legacy-upsert-result-stays-skipped",accepted.body.eduUpserted,{skipped:true,level:null});
 check("private-response-no-store",accepted.cache,"private, no-store");
 check("all-existing-profile-document-and-education-values-preserved",await all(),before);
 check("one-review-request",(await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.studentId,student.id))).length,1);
 check("exact-repeat-reuses-review",(await call(0,{studentId:String(student.id)})).status,202);
 check("repeat-never-duplicates-request",(await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.studentId,student.id))).length,1);
 check("new-student-provider-send-remains-gated",(await call(0,{documents:[{type:"pdf",data:"TEST",label:"diploma"}]})).status,503);
 await assert.rejects(db.transaction(tx=>requestStudentEducationReview(tx,student.id,users[0].id,{...student,assignedToId:users[1].id})),/INTAKE_REFRESH_REQUIRED/);checks.push({name:"stale-student-authority-binding-rejected-under-lock",pass:true});
 const [fault]=await db.insert(documentsTable).values({studentId:student.id,name:"TEST fault.pdf",type:"transcript",status:"pending",fileKey:`test/${tag}/fault.pdf`,mimeType:"application/pdf"}).returning();
 const fn="test_ai_review_"+tag.replaceAll("-","");
 await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='document_profile_review_requested' AND NEW.resource_id=${student.id} THEN RAISE EXCEPTION 'TEST REVIEW AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
 try {
  check("request-audit-failure-rejected",(await call(0,{studentId:student.id})).status,503);
  check("failed-review-does-not-leave-partial-intent",(await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.documentId,fault.id))).length,0);
  check("failed-review-keeps-existing-education",(await db.select().from(educationRecordsTable).where(eq(educationRecordsTable.id,record.id)))[0],record);
 }finally{await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`);}
 check("retry-after-rollback-creates-request-once",(await call(0,{studentId:student.id})).status,202);
 const source=await readFile(new URL("../src/routes/ai-extract.ts",import.meta.url),"utf8");
 assert.doesNotMatch(source,/\.insert\(educationRecordsTable\)|\.update\(studentsTable\)|onConflictDoUpdate/);checks.push({name:"no-hidden-profile-or-education-writer-remains-in-route",pass:true});
 await writeFile("/tmp/ai-extract-profile-review-tests.json",JSON.stringify({passed:checks.length,checks},null,2));console.log(JSON.stringify({passed:checks.length}));
}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await feedBus.shutdown();await pool.end();}
