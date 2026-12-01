import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { VISA_REPORT_TOPICS, VISA_CONTROL_KEYS, VISA_TEST_NOTICE, visaWorkflowLabels, visaRequirementTopic, buildVisaTopicScores, type VisaCaseCheck } from "@workspace/api-zod";
import { workflowFixture } from "./visa-workflow-fixture";
import { activateVisaCase, attachVisaTestDocument, consentVisaCase, submitVisaCase, createVisaReport, visaHash } from "../src/lib/visaPreparation/workflow";
import { visaReportHtml, renderVisaReportPdf } from "../src/lib/visaPreparation/reportPdf";
import { visaReviewPayload } from "../src/lib/visaPreparation/documentReview";

const now="2026-11-29T12:00:00.000Z",admin={id:980001,role:"admin",synthetic:false};
function fixture(mixed=false) {
  const f=workflowFixture(),route=f.catalog.routes["TEST-EDUCATION"]!.versions[0]!.data;
  route.requirements=[
    ["PASSPORT","Passport and residence"], ["FORM","Application form and place of application"],
    ["ADMISSION","Admission letter, programme and dates"], ["LANGUAGE","Language certificate if required"],
    ["BANK","Bank statements and living costs"], ["SPONSOR","Sponsor letter and tuition funding"],
    ["FLIGHT","Planned travel dates and itinerary"], ["HOUSING","Accommodation"], ["INSURANCE","Travel insurance if required"],
  ].map(([code,name])=>({code:"TEST-"+code,name,requirement:"required",condition:"",sourceCode:"TEST-SOURCE"}));
  const item=activateVisaCase(f.state,f.catalog,f.application,admin,now),student={id:item.application.studentActorId,role:"student",synthetic:true};
  for(const requirement of route.requirements)attachVisaTestDocument(f.catalog,item,student,requirement.code,mixed&&requirement.code==="TEST-SPONSOR"?"conflicting":"verified","existing",now);
  consentVisaCase(f.catalog,item,student,VISA_TEST_NOTICE,now);submitVisaCase(f.catalog,item,student,now);
  const report=createVisaReport(f.catalog,item,student,mixed?"preliminary":"completed",now);
  return {...f,item,student,report};
}
test("four student topics own their checks, controls and exact displayed mean",()=>{
  const {report}=fixture(true),a=report.assessment;
  assert.equal(report.presentationVersion,11);
  assert.deepEqual(a.topics!.map(t=>t.key),VISA_REPORT_TOPICS);
  assert.deepEqual(a.topics!.map(t=>t.score),[95,95,60,95]);
  assert.equal(a.total,86.25);
  assert.equal(a.total,a.topics!.reduce((sum,t)=>sum+t.score,0)/4);
  assert.equal(a.complete,false);
  assert.deepEqual(a.checks.find(c=>c.code==="TEST-SPONSOR")!.controls,{completeness:true,currency:false,consistency:false,requirements:false});
  const html=visaReportHtml(report,"en");
  assert.equal((html.match(/class="topic-group"/g)||[]).length,4);
  assert.ok(html.indexOf('data-topic="financeSponsorship"') < html.indexOf('Review “Sponsor letter'));
  assert.doesNotMatch(html,/name.*does not match the bank|visa approval probability/i);
});
test("full preparation is 95 in every topic and overall; zero evidence is zero",()=>{
  const {report}=fixture();assert.deepEqual(report.assessment.topics!.map(t=>t.score),[95,95,95,95]);assert.equal(report.assessment.total,95);
  const checks=report.assessment.checks.map(c=>({...c,state:"missing" as const,controls:Object.fromEntries(VISA_CONTROL_KEYS.map(k=>[k,false])) as VisaCaseCheck["controls"]}));
  assert.deepEqual(buildVisaTopicScores(checks).map(t=>t.score),[0,0,0,0]);
});
test("non-applicable, optional and absent route requirements do not become missing",()=>{
  const {report}=fixture(true),checks=report.assessment.checks;
  const before=buildVisaTopicScores(checks);
  const notApplicable={...checks[0]!,code:"TEST-EXCLUDED",topic:"financeSponsorship" as const,state:"not_applicable" as const,critical:false};
  const after=buildVisaTopicScores([...checks,notApplicable,{...notApplicable,code:"TEST-OPTIONAL",state:"optional"}]);
  assert.deepEqual(after,before);
  const empty=buildVisaTopicScores(checks.filter(c=>c.topic!=="travelStayInsurance"));
  assert.equal(empty[3]!.applicableCount,0);
  assert.equal(empty[3]!.score,83); // rounded neutral mean, no fabricated verified credit
  assert.equal(checks.filter(c=>c.code.includes("INSURANCE")).length,1);
});
test("explicit catalog grouping overrides legacy code mapping; no applicability is inferred",()=>{
  assert.equal(visaRequirementTopic({code:"TEST-SPONSOR",name:"TEST",topic:"identityApplication"}),"identityApplication");
  for(const [code,topic] of [["PASSPORT","identityApplication"],["ADMISSION","educationPurpose"],["BANK-6M","financeSponsorship"],["HOUSING","travelStayInsurance"],["PARENT-CONSENT","identityApplication"]] as const)
    assert.equal(visaRequirementTopic({code:"TEST-TR-"+code,name:"TEST"}),topic);
});

test("source-bound document review carries the same four catalog topics",()=>{
  const {catalog,item}=fixture();
  catalog.sources["TEST-SOURCE"]!.versions[0]!.data.text="TEST ONLY official source text for the specified document requirements.";
  const documents=item.documents.map(d=>({requirementCode:d.requirementCode,hash:"a".repeat(64),bytes:Buffer.from("%PDF-TEST ONLY")}));
  const payload=visaReviewPayload(catalog,item,documents,now.slice(0,10));
  assert.equal(payload.requirements.length,documents.length);
  assert.deepEqual(new Set(payload.requirements.map(r=>r.topic)),new Set(VISA_REPORT_TOPICS));
  for(const row of payload.requirements){assert.ok(row.sourceText.length);assert.equal(row.topic,visaRequirementTopic(row));}
});
test("new snapshots are idempotent and never mutate previous reports or documents",()=>{
  const {catalog,item,student,report}=fixture(),before=visaHash({documents:item.documents,reports:item.reports});
  assert.equal(createVisaReport(catalog,item,student,"completed",now).id,report.id);
  assert.equal(visaHash({documents:item.documents,reports:item.reports}),before);
});

test("boarding design uses frozen countries, topic metrics and preserves older presentation",()=>{
  const {report}=fixture(),html=visaReportHtml(report,"en");
  assert.ok(html.includes('class="boarding-pass"'));
  assert.ok(html.includes('class="plane-path"'));
  assert.equal((html.match(/class="topic-metric"/g)||[]).length,4);
  assert.ok(html.includes("(95 + 95 + 95 + 95) ÷ 4 = 95"));
  assert.ok(html.includes(">PK</strong>"));assert.ok(html.includes(">TR</strong>"));
  assert.doesNotMatch(html,/nested-chart|>KHI<|>IST</);
  const historical=structuredClone(report);historical.presentationVersion=9;delete historical.routeContext;
  const {snapshotHash,...snapshot}=historical;historical.snapshotHash=visaHash(snapshot);
  assert.doesNotMatch(visaReportHtml(historical,"en"),/class="boarding-pass"/);
  const missing=structuredClone(report);delete missing.routeContext;
  const {snapshotHash:hash,...rest}=missing;missing.snapshotHash=visaHash(rest);
  assert.throws(()=>visaReportHtml(missing,"en"),/report_integrity/);
});

test("long refreshed checklists repeat page context and preserve all four topics and legacy layout",()=>{
  const {report}=fixture(true),long=structuredClone(report);
  for(let i=0;i<8;i++)long.assessment.checks.push({...structuredClone(long.assessment.checks[i]!),code:`TEST-EXTRA-${i}`});
  long.assessment.topics=buildVisaTopicScores(long.assessment.checks);
  long.assessment.total=long.assessment.topics.reduce((sum,topic)=>sum+topic.score,0)/4;
  const {snapshotHash,...snapshot}=long;long.snapshotHash=visaHash(snapshot);
  const html=visaReportHtml(long,"en");
  assert.match(html,/29\.11\.2026/);
  assert.equal((html.match(/class="checklist-page/g)||[]).length,2);
  assert.equal((html.match(/class="document-card /g)||[]).length,long.assessment.checks.length);
  for(const topic of VISA_REPORT_TOPICS)assert.equal((html.match(new RegExp(`data-topic="${topic}"`,"g"))||[]).length,1);
  const old=structuredClone(long);old.presentationVersion=10;
  const {snapshotHash:oldHash,...oldSnapshot}=old;old.snapshotHash=visaHash(oldSnapshot);
  const legacy=visaReportHtml(old,"en");
  assert.equal((legacy.match(/class="checklist-page/g)||[]).length,1);
  assert.doesNotMatch(legacy,/checklist-continuation/);
  assert.deepEqual(old.assessment,long.assessment);
});
test("PDF rejects changed topic scores, control matrices, missing groups and averages",()=>{
  const {report}=fixture();
  for(const change of [(r:typeof report)=>r.assessment.topics![0]!.score=100,(r:typeof report)=>r.assessment.total=94,(r:typeof report)=>r.assessment.topics!.pop(),(r:typeof report)=>r.assessment.checks[0]!.controls!.consistency=false]){
    const bad=structuredClone(report);change(bad);const {snapshotHash,...snapshot}=bad;bad.snapshotHash=visaHash(snapshot);assert.throws(()=>visaReportHtml(bad,"en"),/report_integrity/);
  }
});
test("all report languages have translated topics, controlled copy and safe RTL markup",()=>{
  const {report}=fixture(true);
  for(const locale of Object.keys(visaWorkflowLabels)){
    const html=visaReportHtml(report,locale);
    for(const key of VISA_REPORT_TOPICS)assert.ok(html.includes(visaWorkflowLabels[locale]![key]!));
    assert.ok(html.includes(visaWorkflowLabels[locale]!.topicMethod!));
    assert.equal(html.includes('dir="rtl"'),["ar","fa","ur"].includes(locale));
    assert.doesNotMatch(html,/<script|bankAccount|documentQuote|passportNumber/);
  }
});
test("real isolated PDF renders new complete/mixed topics in EN/TR/AR/ZH",async()=>{
  const dir="output/pdf/visa-topic-report";await mkdir(dir,{recursive:true});
  for(const locale of ["en","tr","ar","zh"]){
    const {report}=fixture(true);await writeFile(`${dir}/TEST-topics-${locale}.html`,visaReportHtml(report,locale));
    await writeFile(`${dir}/TEST-topics-${locale}.pdf`,await renderVisaReportPdf(report,locale));
  }
  const {report}=fixture();await writeFile(`${dir}/TEST-topics-completed-tr.pdf`,await renderVisaReportPdf(report,"tr"));
});
