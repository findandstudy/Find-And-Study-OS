import {test} from "node:test";
import assert from "node:assert/strict";
import {registrationSchoolField} from "@workspace/api-zod/student-registration";
import {analysisBatches, mergeAnalysis} from "../src/components/auth/registrationAnalysis";
import {applicationAnalysisDocuments} from "../src/lib/applicationDocumentReview";

test("seven uploads exclude the photograph and retain all six other documents in order",()=>{
  const uploads=["bachelor_certificate","bachelor_transcript","passport","photograph","cv","recommendation","language_score"];
  const docs=Object.fromEntries(uploads.map(key=>[key,{key,base64:Buffer.from(key).toString("base64")}]));
  const batches=analysisBatches(applicationAnalysisDocuments(docs));
  assert.deepEqual(batches?.map(batch=>batch.length),[5,1]);
  assert.deepEqual(batches?.flat().map(doc=>doc.key),uploads.filter(k=>k!=="photograph"));
});

test("byte limit is applied to decoded files, including padding, without dropping a file",()=>{
  const file=(bytes:number)=>({base64:Buffer.alloc(bytes).toString("base64")});
  const five=5*1024*1024;
  assert.deepEqual(analysisBatches([file(five),file(five),file(1)])?.map(batch=>batch.length),[2,1]);
  assert.equal(analysisBatches([file(five+1)]),null);
  assert.equal(analysisBatches([file(0)]),null);
});

test("unresolved data cannot be overwritten by later batches",()=>{
  const merged=mergeAnalysis([{passportNumber:"AB1",firstName:"TEST",userId:5},{passportNumber:"AB2",firstName:"Test",universityBachelor:"College"},{passportNumber:"AB1"}]);
  assert.deepEqual([...merged.conflicts],["passportNumber"]);
  assert.deepEqual(merged.values,{firstName:"Test",universityBachelor:"College"});
});

test("school field follows the qualification relevant to the application",()=>{
  for(const [completedEducationLevel,targetEducationLevel,expected] of [
    ["high_school","bachelor","highSchool"],["bachelor","master","universityBachelor"],
    ["bachelor","doctorate","universityBachelor"],["master","doctorate","universityMaster"],
  ]) assert.equal(registrationSchoolField({completedEducationLevel,targetEducationLevel}),expected);
});
