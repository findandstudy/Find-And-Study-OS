import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IntakeProposalStore, intakeFields, sanitizeIntakeExtraction } from "../src/lib/studentDocumentIntake";

const input = { owner: 18, studentId: 12, current: { nationality: "Pakistan" }, userNames: { firstName:"TEST",lastName:"STUDENT" }, fields: { nationality:"Pakistan" }, evidence:"hash-a",documentIds:[10],mode:"ai" as const };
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
  assert.equal((source.match(/requireAuth, requireRole\("student"\)/g)||[]).length,2);
  assert.ok(source.indexOf("!isLiveIntegrationsEnabled()")<source.indexOf('await getDocumentAiConnection("claude"'));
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
  assert.match(docs,/if \(user.role !== "student"\) maybeTriggerAutoEducationExtract/);
});
