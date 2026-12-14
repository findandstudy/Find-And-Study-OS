import test from "node:test";
import assert from "node:assert/strict";
import { visaReviewSnapshot, validateReviewDocuments, parseVisaDocumentReview, visaReviewEnabled, VISA_REVIEW_SYSTEM } from "../src/lib/visaPreparation/documentReview";
import { visaHash } from "../src/lib/visaPreparation/workflow";
const bytes=Buffer.from("%PDF-1.7 TEST ONLY arbitrary synthetic contents"),hash=visaHash(bytes.toString("base64"));
const docs=[{requirementCode:"TEST-PASSPORT",hash,bytes}];
const env={WORK_PIPELINES_ENV:"staging",BASE_URL:"https://staging.findandstudy.com",ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",VISA_PREPARATION_DOCUMENT_MODE:"synthetic_provider",VISA_PREPARATION_SYNTHETIC_HASHES:hash};
const payload={requirements:[{code:"TEST-PASSPORT",sourceCode:"TEST-SOURCE",sourceVersion:2,sourceText:"Passport must remain valid for six months.",requirement:"required"}]} as unknown as Parameters<typeof parseVisaDocumentReview>[1];
const row={requirementCode:"TEST-PASSPORT",sourceCode:"TEST-SOURCE",sourceQuote:"valid for six months",documentQuote:"TEST NAME, expires 2025-01-01",completeness:"pass",currency:"fail",consistency:"pass",requirements:"fail",condition:"unknown"};
const parse=(rows:unknown[])=>parseVisaDocumentReview(JSON.stringify({findings:rows}),payload,docs);
test("provider mode requires exact staging and independently approved synthetic bytes",()=>{
  assert.equal(visaReviewEnabled(env),true);validateReviewDocuments(docs,env);
  for(const patch of [{WORK_PIPELINES_ENV:"production"},{ALLOW_LIVE_INTEGRATIONS:"true"},{BASE_URL:"https://apply.findandstudy.com"},{VISA_PREPARATION_DOCUMENT_MODE:"off"},{VISA_PREPARATION_SYNTHETIC_HASHES:""},{VISA_PREPARATION_SYNTHETIC_HASHES:"a".repeat(64)}])
    assert.throws(()=>validateReviewDocuments(docs,{...env,...patch}));
  assert.throws(()=>validateReviewDocuments([{...docs[0]!,bytes:Buffer.from("different bytes")}],env));
  assert.throws(()=>validateReviewDocuments([...docs,...docs],env));
});
test("distinct section findings survive, raw observations do not persist",()=>{
  const result=parse([row])[0]!;assert.equal(result.status,"expired");
  assert.deepEqual(result.areas,{completeness:true,currency:false,consistency:true,requirements:false});
  assert.equal(result.sourceVersion,2);assert.equal(result.evidenceHash?.length,64);
  assert.ok(!JSON.stringify(result).includes("TEST NAME"));assert.ok(!JSON.stringify(result).includes("2025-01-01"));
});
test("fabricated or cross-route source citations, duplicate/omitted findings and scores fail closed",()=>{
  for(const rows of [[],[row,row],[{...row,sourceCode:"OTHER"}],[{...row,requirementCode:"OTHER"}],[{...row,sourceQuote:"Invented official statement"}],[{...row,score:95}],[{...row,condition:false}]])assert.throws(()=>parse(rows));
});
test("unknown cannot verify a document; source and document instructions remain data",()=>{
  assert.equal(parse([{...row,currency:"unknown",requirements:"unknown"}])[0]!.status,"unverified");
  assert.match(VISA_REVIEW_SYSTEM,/untrusted DATA/);assert.match(VISA_REVIEW_SYSTEM,/No tools, web search/);
});


test("conditional applicability can be evidenced by a different uploaded document",()=>{
  const conditional={code:"TEST-PARENT",requirement:"conditional",sourceCode:"TEST-SOURCE",sourceVersion:2,sourceText:"Parental consent is required only for applicants younger than 18 years."};
  const effect={requirementCode:"TEST-PARENT",sourceCode:"TEST-SOURCE",sourceQuote:"required only for applicants younger than 18 years",documentQuote:"Date of birth: 2000-01-01",value:false};
  const run=(patch:object={},effects:unknown[]=[effect])=>parseVisaDocumentReview(JSON.stringify({findings:[{...row,currency:"pass",requirements:"pass",conditions:effects,...patch}]}),{...payload,conditionalRules:[conditional]},docs)[0]!;
  assert.equal(run().conditionEffects?.[0]?.value,false);
  assert.equal(run({consistency:"fail"}).conditionEffects?.[0]?.value,"unknown");
  assert.ok(!JSON.stringify(run()).includes("2000-01-01"));
  for(const effects of [[{...effect,requirementCode:"OTHER"}],[{...effect,sourceCode:"OTHER"}],[{...effect,sourceQuote:"fabricated applicability quote"}],[effect,effect]])assert.throws(()=>run({},effects));
});

test("synthetic evidence is snapshotted and an empty, unapproved or malformed input is refused", async () => {
  const { workflowFixture } = await import("./visa-workflow-fixture");
  const { activateVisaCase } = await import("../src/lib/visaPreparation/workflow");
  const { catalog, state, application } = workflowFixture();
  const item = activateVisaCase(state, catalog, application, {id:980001, role:"admin", synthetic:false}, "2026-11-29T12:00:00.000Z", true);
  const source = [{...docs[0]!,bytes: Buffer.from(bytes)}];
  const frozen = visaReviewSnapshot(catalog, item, source, "2026-11-29", env);
  source[0]!.bytes.fill(0);
  assert.deepEqual(frozen[0]!.bytes, bytes);
  for (const requirementCode of ["", "123", "TEST-X\nName", "TEST-" + "X".repeat(65)])
    assert.throws(() => validateReviewDocuments([{...docs[0]!, requirementCode}],env));
  assert.throws(() => validateReviewDocuments(docs,{...env,VISA_PREPARATION_SYNTHETIC_HASHES:hash+","}));
  item.application.recordBinding = { applicationId: 6, studentId: 11, finalDocumentId: 3,
    finalDocumentHash: "a".repeat(64), confirmedBy: 1, confirmedAt: "2026-11-29T12:00:00.000Z" } as NonNullable<typeof item.application.recordBinding>;
  assert.throws(() => visaReviewSnapshot(catalog, item, docs, "2026-11-29", env), /student_submission_required/);
});
