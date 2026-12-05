import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldRetirePriorDocument } from "../src/lib/documentContentPolicy";
import { directStudentConsentSnapshot, IntakeProposalStore, intakeFields, sanitizeIntakeExtraction, studentIntakeSyntheticPolicy } from "../src/lib/studentDocumentIntake";

const input = { owner: 18, studentId: 12, current: { nationality: "Pakistan" }, userNames: { firstName:"TEST",lastName:"STUDENT" }, fields: { nationality:"Pakistan" }, evidence:"hash-a",documentIds:[10],mode:"ai" as const };

test("review-only acknowledgement requires owner and consent and cannot carry profile mutations",()=>{
  const store=new IntakeProposalStore();const proposal=store.create({...input});
  assert.throws(()=>store.claim(proposal.id,19,{},true,{},true));
  assert.throws(()=>store.claim(proposal.id,18,{},false,{},true));
  assert.throws(()=>store.claim(proposal.id,18,{nationality:"Canada"},true,{},true));
  const claim=store.claim(proposal.id,18,{},true,{},true);assert.equal(claim.replay,false);
  store.finish(claim.proposal,true);assert.equal(store.claim(proposal.id,18,{},true,{},true).replay,true);
});
test("student intake uploads preserve earlier documents and same-type batch evidence",()=>{
  assert.equal(shouldRetirePriorDocument("student", false),false);
  assert.equal(shouldRetirePriorDocument("student", true),false);
  for(const role of ["admin","super_admin","agent","agent_staff"]){
    assert.equal(shouldRetirePriorDocument(role,false),true);
    assert.equal(shouldRetirePriorDocument(role,true),false);
  }
  const source=readFileSync(new URL("../src/routes/documents.ts",import.meta.url),"utf8");
  assert.match(source,/shouldRetirePriorDocument\(user.role, responseIsCustom\)/);
});
test("model authority fields, nulls, invalid calendar dates and oversized values never enter profile proposals",()=>{
  assert.deepEqual(sanitizeIntakeExtraction({nationality:"Pakistan",firstName:"x".repeat(201),dateOfBirth:"2026-02-30",role:"admin",userId:999,gpa:null}),{nationality:"Pakistan"});
  assert.equal(intakeFields.safeParse({agentId:1}).success,false);
  assert.equal(intakeFields.safeParse({passportNumber:'AB"123'}).success,false);
  assert.equal(intakeFields.safeParse({graduationYear:2500}).success,false);
});
test("proposal is self-owned and consent is required on the server before claim",()=>{
  const store=new IntakeProposalStore(); const p=store.create({...input});
  assert.throws(()=>store.get(p.id,19));
  assert.throws(()=>store.claim(p.id,18,{nationality:"Pakistan"},false));
  assert.throws(()=>store.claim(p.id,18,{},true));
  assert.throws(()=>store.claim(p.id,18,{role:"admin"} as any,true));
  assert.equal(store.get(p.id,18).state,"ready");
  assert.throws(()=>store.create({...input,current:{address:"x".repeat(65537)}}));
});
test("concurrent approvals are excluded and exact successful retries are idempotent",()=>{
  const store=new IntakeProposalStore(); const p=store.create({...input});
  assert.equal(store.claim(p.id,18,{nationality:"Pakistan"},true).replay,false);
  assert.throws(()=>store.claim(p.id,18,{nationality:"Pakistan"},true));
  store.finish(p,true);
  assert.equal(store.claim(p.id,18,{nationality:"Pakistan"},true).replay,true);
  assert.throws(()=>store.claim(p.id,18,{nationality:"Türkiye"},true));
  assert.deepEqual(p.current,{}); assert.deepEqual(p.fields,{});
});
test("rollback permits a deliberate retry; changed documents and profiles cannot reuse a cached preview",()=>{
  const store=new IntakeProposalStore(); const p=store.create({...input});
  store.claim(p.id,18,{nationality:"Pakistan"},true);store.finish(p,false);
  assert.equal(store.claim(p.id,18,{nationality:"Türkiye"},true).replay,false);store.finish(p,false);
  assert.equal(store.find(18,"hash-a","ai",input.current)?.id,p.id);
  assert.equal(store.find(19,"hash-a","ai",input.current),undefined);
  assert.equal(store.find(18,"changed","ai",input.current),undefined);
  assert.equal(store.find(18,"hash-a","ai",{nationality:"Türkiye"}),undefined);
});
test("expiration, bounded retention and foreign document classification fail closed",()=>{
  let now=100; const store=new IntakeProposalStore(()=>now);const p=store.create({...input});
  assert.throws(()=>store.claim(p.id,18,{},true,{999:"passport"}));
  store.claim(p.id,18,{},true,{10:"passport"});store.finish(p,false);
  for(let i=0;i<3;i++)store.create({...input});
  assert.throws(()=>store.create({...input}));
  now+=600001;store.clearExpired();assert.throws(()=>store.get(p.id,18));
  assert.ok(store.create({...input}));
});
test("routes bind actor, evidence and explicit approval; provider policy is checked before reading bytes",()=>{
  const source=readFileSync(new URL("../src/routes/student-document-intake.ts",import.meta.url),"utf8");
  assert.equal((source.match(/requireAuth,\s*requireRole\("student"\)/g)||[]).length,4);
  assert.match(source,/!isLiveIntegrationsEnabled\(\)&&!synthetic/);
  assert.match(source,/db.select\(documentMetadata\)/);
  assert.match(source,/length\(\$\{documentsTable.fileData\}\) <= 6990508/);
  const preview=source.slice(source.indexOf('router.post("/students/me/document-intake/preview"'));
  assert.ok(preview.indexOf("!isLiveIntegrationsEnabled()")>=0&&preview.indexOf("await resolveDocumentAiPlan(")>preview.indexOf("!isLiveIntegrationsEnabled()"));
  assert.ok(source.indexOf("!isLiveIntegrationsEnabled()")<source.indexOf("await loadDocumentBytes"));
  assert.match(source,/eq\(studentsTable.userId, req.user!\.id\)/);
  assert.match(source,/maxBytes: 5 \* 1024 \* 1024, readTimeoutMs: 10_000/);
  assert.match(source,/evidenceHash\(docs\) !== proposal!\.evidence/);
  assert.match(source,/\.for\("update"\)/);
  assert.match(source,/doc.status!=="pending"\|\|doc.reviewedBy!=null\|\|doc.sourceStageDocumentId!=null/);
  assert.match(source,/ownReceipts.some/);
  assert.match(source,/await tx.insert\(auditLogsTable\)/);
  assert.doesNotMatch(source,/console\.(?:log|error)/);
  const docs=readFileSync(new URL("../src/routes/documents.ts",import.meta.url),"utf8");
  assert.match(docs,/await requestDocumentProfileReview\(tx, inserted.studentId, inserted.id, user.id\)/);
  const automatic=readFileSync(new URL("../src/lib/educationAutoExtract.ts",import.meta.url),"utf8");
  assert.doesNotMatch(automatic,/setImmediate|inFlight|messages\.create|loadDocumentBytes|\.insert\(studentEducationRecordsTable\)|\.update\(studentsTable\)/);
});

test("synthetic AI permission is staging-only, expiring, actor/student/byte-bound and default-off",()=>{
  const now=Date.parse("2026-11-30T20:00:00Z"),actor={id:18,role:"student",email:"test@example.invalid"};
  const policy={owner:18,studentId:12,hashes:["a".repeat(64)],expires:new Date(now+30*60_000).toISOString()};
  const env={WORK_PIPELINES_ENV:"staging",BASE_URL:"https://staging.findandstudy.com",ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false",STUDENT_INTAKE_SYNTHETIC_POLICY:JSON.stringify(policy)};
  assert.ok(studentIntakeSyntheticPolicy(env,actor,12,now));
  for(const patch of [{WORK_PIPELINES_ENV:"production"},{BASE_URL:"https://apply.findandstudy.com"},{ALLOW_LIVE_INTEGRATIONS:"true"},{EMAIL_DELIVERY_DISABLED:"false"},{BACKGROUND_JOBS_ENABLED:"true"},{STUDENT_INTAKE_SYNTHETIC_POLICY:""},{STUDENT_INTAKE_SYNTHETIC_POLICY:"{}"}])assert.equal(studentIntakeSyntheticPolicy({...env,...patch},actor,12,now),null);
  for(const patch of [{owner:19},{studentId:13},{hashes:[]},{hashes:["a".repeat(64),"a".repeat(64)]},{expires:new Date(now-1).toISOString()},{expires:new Date(now+61*60_000).toISOString()}])assert.equal(studentIntakeSyntheticPolicy({...env,STUDENT_INTAKE_SYNTHETIC_POLICY:JSON.stringify({...policy,...patch})},actor,12,now),null);
  assert.equal(studentIntakeSyntheticPolicy(env,{...actor,id:19},12,now),null);
  assert.equal(studentIntakeSyntheticPolicy(env,{...actor,role:"admin"},12,now),null);
  assert.equal(studentIntakeSyntheticPolicy(env,{...actor,email:"real@example.com"},12,now),null);
  const source=readFileSync(new URL("../src/routes/student-document-intake.ts",import.meta.url),"utf8");
  const preview=source.slice(source.indexOf('router.post("/students/me/document-intake/preview"'));
  assert.ok(preview.indexOf("synthetic.hashes.includes(hash)")>=0&&preview.indexOf("await resolveDocumentAiPlan(")>preview.indexOf("synthetic.hashes.includes(hash)"));
  assert.match(source,/syntheticAiPreviews>=2/);
  assert.match(source,/normalizeExtractedGpa\(raw.gpaRaw/);
  assert.match(source,/normalizeExtractedExamScore\(raw.languageScore/);
});


test("student consent rejects impersonation, bearer tokens, absent and mismatched sessions",()=>{
 const user={id:18,role:"student",isActive:true};const session={user:{id:18,role:"student"}};
 assert.equal(directStudentConsentSnapshot(user,false,session),true);
 for(const other of [null,{...session,originalSid:"parent"},{...session,originalSid:""},{user:{id:19,role:"student"}},{user:{id:18,role:"admin"}}])assert.equal(directStudentConsentSnapshot(user,false,other),false);
 assert.equal(directStudentConsentSnapshot(user,true,session),false);
 assert.equal(directStudentConsentSnapshot({...user,isActive:false},false,session),false);
 assert.equal(directStudentConsentSnapshot({...user,role:"admin"},false,session),false);
 assert.equal(directStudentConsentSnapshot(undefined,false,session),false);
});

test("city and gender mappings remain explicit, bounded student declarations",()=>{
  assert.deepEqual(sanitizeIntakeExtraction({cityOfBirth:"Lahore",addressCity:"Gujrat",gender:"male",role:"admin",userId:1}),{cityOfBirth:"Lahore",addressCity:"Gujrat",gender:"male"});
  assert.equal(intakeFields.safeParse({cityOfBirth:"x".repeat(81)}).success,false);
  assert.equal(intakeFields.safeParse({gender:"guessed_from_photo"}).success,false);
  assert.equal(intakeFields.safeParse({addressCity:"x".repeat(81)}).success,false);
});
