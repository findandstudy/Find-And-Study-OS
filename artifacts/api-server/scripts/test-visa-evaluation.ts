import test from "node:test";
import assert from "node:assert/strict";
import { workflowFixture } from "./visa-workflow-fixture";
import {
  activateVisaCase,
  attachVisaTestDocument,
  consentVisaCase,
  submitVisaCase,
  assessVisaCase,
  createVisaReport,
  visaReportCurrent,
  visaHash,
  withdrawVisaConsent,
} from "../src/lib/visaPreparation/workflow";
import {
  beginVisaEvaluation,
  completeVisaEvaluation,
  runVisaKnownAnswers,
  visaEvaluationContext,
  visaKnownAnswerPdf,
} from "../src/lib/visaPreparation/evaluation";
import { VISA_TEST_NOTICE } from "@workspace/api-zod";
const now = "2026-11-29T12:00:00.000Z",
  admin = { id: 1, role: "admin", synthetic: false };
test("document-reading policy retains independent section evidence and exact four-section mean", async()=>{
  const {catalog,item,student,documents}=await fixture(false);
  const job=beginVisaEvaluation(catalog,item,student,now,"TEST-DOCUMENT-REVIEW-1");
  const results=documents.map((doc,index)=>({requirementCode:doc.requirementCode,documentHash:doc.hash,status:index===0 ? "expired" as const : "verified" as const,
    areas:{completeness:true,currency:index!==0,consistency:true,requirements:index!==0},condition:doc.requirementCode === "TEST-CONDITIONAL" ? false : "unknown" as const}));
  completeVisaEvaluation(catalog,item,job.id,results,student,now);
  const assessment=assessVisaCase(catalog,item,now);
  assert.equal(assessment.areas.completeness,95);assert.equal(assessment.areas.consistency,95);
  assert.ok(assessment.areas.currency<95);assert.equal(assessment.complete,false);
  assert.equal(assessment.total,assessment.topics!.reduce((sum,topic)=>sum+topic.score,0)/4);
  assert.throws(()=>createVisaReport(catalog,item,student,"completed",now));
});
async function fixture(condition: boolean | "unknown" = false) {
  const f = workflowFixture(),
    requirements =
      f.catalog.routes["TEST-EDUCATION"]!.versions[0]!.data.requirements;
  requirements.push({
    code: "TEST-CONDITIONAL",
    name: "TEST conditional evidence",
    requirement: "conditional",
    condition: "TEST known answer condition",
    sourceCode: "TEST-SOURCE",
  });
  const item = activateVisaCase(
    f.state,
    f.catalog,
    f.application,
    admin,
    now,
    true,
  );
  const student = {
    id: item.application.studentActorId,
    role: "student",
    synthetic: true,
  };
  const context = visaEvaluationContext(f.catalog, item, now.slice(0, 10)),
    documents = [];
  for (const requirement of requirements.filter(
    (row) => row.requirement !== "optional",
  )) {
    const bytes = await visaKnownAnswerPdf(
      context,
      requirement.code,
      requirement.requirement === "conditional" ? condition : "unknown",
    );
    const doc = attachVisaTestDocument(
      f.catalog,
      item,
      student,
      requirement.code,
      "unverified",
      "new",
      now,
    );
    doc.hash = visaHash(bytes.toString("base64"));
    documents.push({
      requirementCode: requirement.code,
      hash: doc.hash,
      bytes,
    });
  }
  consentVisaCase(f.catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(f.catalog, item, student, now);
  return { ...f, item, student, documents };
}
test("version-bound known-answer evaluation resolves a conditional rule and produces capped completed report", async () => {
  const { catalog, item, student, documents } = await fixture(false);
  const old = createVisaReport(catalog, item, student, "preliminary", now);
  assert.equal(old.assessment.total, old.assessment.topics!.reduce((sum,topic)=>sum+topic.score,0)/4);
  assert.equal(old.assessment.complete, false);
  const job = beginVisaEvaluation(catalog, item, student, now);
  assert.equal(beginVisaEvaluation(catalog, item, student, now).id, job.id);
  const results = await runVisaKnownAnswers(
    catalog,
    item,
    documents,
    now.slice(0, 10),
  );
  assert.equal(
    completeVisaEvaluation(catalog, item, job.id, results, student, now),
    true,
  );
  assert.equal(
    completeVisaEvaluation(catalog, item, job.id, results, student, now),
    false,
  );
  const assessment = assessVisaCase(catalog, item, now);
  assert.equal(assessment.total, 95);
  assert.equal(assessment.complete, true);
  assert.equal(
    assessment.checks.find((row) => row.code === "TEST-CONDITIONAL")?.state,
    "not_applicable",
  );
  const report = createVisaReport(catalog, item, student, "completed", now);
  assert.equal(
    report.guidance?.requirements.find((row) => row.code === "TEST-CONDITIONAL")
      ?.conditionDecision,
    false,
  );
  assert.equal(visaReportCurrent(catalog, item, old, now.slice(0, 10)), false);
  assert.equal(
    visaReportCurrent(catalog, item, report, now.slice(0, 10)),
    true,
  );
  assert.equal(
    item.documents.every((row) => row.status === "unverified"),
    true,
  ); // derivatives never rewrite raw receipts
});
test("unknown conditions and arbitrary real-looking PDFs remain unresolved", async () => {
  const { catalog, item, student, documents } = await fixture("unknown");
  const job = beginVisaEvaluation(catalog, item, student, now);
  const untrusted = Buffer.from("%PDF-1.7 not a known synthetic fixture");
  const changed = {
    ...documents[0]!,
    bytes: untrusted,
    hash: visaHash(untrusted.toString("base64")),
  };
  assert.equal(
    (await runVisaKnownAnswers(catalog, item, [changed], now.slice(0, 10)))[0]
      ?.status,
    "unverified",
  );
  const results = await runVisaKnownAnswers(
    catalog,
    item,
    documents,
    now.slice(0, 10),
  );
  completeVisaEvaluation(catalog, item, job.id, results, student, now);
  assert.equal(assessVisaCase(catalog, item, now).complete, false);
  assert.throws(
    () => createVisaReport(catalog, item, student, "completed", now),
    /critical_incomplete/,
  );
});
test("consent/input/source changes prevent stale worker publication and retain historical reports", async () => {
  const { catalog, item, student, documents } = await fixture(true);
  const job = beginVisaEvaluation(catalog, item, student, now);
  const results = await runVisaKnownAnswers(
    catalog,
    item,
    documents,
    now.slice(0, 10),
  );
  item.documents[0]!.hash = "a".repeat(64);
  assert.equal(
    completeVisaEvaluation(catalog, item, job.id, results, student, now),
    false,
  );
  assert.equal(job.status, "cancelled");
  assert.throws(
    () => beginVisaEvaluation(catalog, item, student, now),
    /student_submission_required/,
  );
  delete item.consent;
  assert.throws(
    () => beginVisaEvaluation(catalog, item, student, now),
    /student_submission_required/,
  );
  assert.throws(
    () => visaEvaluationContext(catalog, item, "2026-12-16"),
    /review_due|invalid_source/,
  );
});
test("worker restart resumes the same pending input; cross-document and duplicate results fail closed", async () => {
  const { catalog, item, student, documents } = await fixture(true);
  const job = beginVisaEvaluation(catalog, item, student, now);
  const reloaded = JSON.parse(JSON.stringify(item));
  assert.equal(beginVisaEvaluation(catalog, reloaded, student, now).id, job.id);
  const results = await runVisaKnownAnswers(
    catalog,
    reloaded,
    documents,
    now.slice(0, 10),
  );
  assert.throws(
    () =>
      completeVisaEvaluation(
        catalog,
        reloaded,
        job.id,
        [...results, results[0]!],
        student,
        now,
      ),
    /stale_revision/,
  );
  assert.throws(
    () =>
      completeVisaEvaluation(
        catalog,
        reloaded,
        job.id,
        [{ ...results[0]!, documentHash: "b".repeat(64) }],
        student,
        now,
      ),
    /application_binding_changed/,
  );
  assert.equal(
    completeVisaEvaluation(catalog, reloaded, job.id, results, student, now),
    true,
  );
  assert.equal(assessVisaCase(catalog, reloaded, now).complete, true);
});

test("withdrawal is independent of source freshness, cancels pending work and is idempotent", async () => {
  const { catalog, item, student } = await fixture();
  const job = beginVisaEvaluation(catalog, item, student, now);
  withdrawVisaConsent(item, student, "2026-12-20T12:00:00.000Z");
  assert.equal(job.status, "cancelled");
  assert.equal(item.consent, undefined);
  assert.equal(item.submission, undefined);
  const hash = visaHash(item);
  withdrawVisaConsent(item, student, now);
  assert.equal(visaHash(item), hash);
});


test("v2 applicability proof excludes an unnecessary upload, conflicts block final, and changed evidence invalidates",async()=>{
  const {catalog,item,student}=await fixture("unknown");
  item.documents=item.documents.filter(row=>row.requirementCode!=="TEST-CONDITIONAL");
  submitVisaCase(catalog,item,student,now);
  const job=beginVisaEvaluation(catalog,item,student,now,"TEST-DOCUMENT-REVIEW-2");
  const sourceVersion=catalog.sources["TEST-SOURCE"]!.versions[0]!.version;
  const effect={requirementCode:"TEST-CONDITIONAL",sourceCode:"TEST-SOURCE",sourceVersion,evidenceHash:"a".repeat(64),value:false};
  const results=item.documents.map(doc=>({requirementCode:doc.requirementCode,documentHash:doc.hash,status:"verified" as const,areas:{completeness:true,currency:true,consistency:true,requirements:true},conditionEffects:[effect]}));
  for(const patch of [{sourceCode:"OTHER"},{sourceVersion:999},{evidenceHash:"bad"},{requirementCode:"TEST-IDENTITY"}])assert.throws(()=>completeVisaEvaluation(catalog,item,job.id,results.map(row=>({...row,conditionEffects:[{...effect,...patch}]})),student,now));
  completeVisaEvaluation(catalog,item,job.id,results,student,now);
  assert.equal(assessVisaCase(catalog,item,now).complete,true);
  assert.equal(assessVisaCase(catalog,item,now).total,95);
  const report=createVisaReport(catalog,item,student,"completed",now);
  assert.equal(report.guidance?.requirements.find(row=>row.code==="TEST-CONDITIONAL")?.conditionDecision,false);
  // Opposing evidence cannot silently choose the exemption.
  const copy=structuredClone(item),other=structuredClone(results[0]!);
  other.conditionEffects[0]!.value=true;
  copy.evaluations![0]!.results!.push(other);
  copy.evaluations![0]!.outputHash=visaHash(copy.evaluations![0]!.results);
  assert.equal(assessVisaCase(catalog,copy,now).complete,false);
  item.documents[0]!.hash="b".repeat(64);
  assert.throws(()=>assessVisaCase(catalog,item,now));
});
