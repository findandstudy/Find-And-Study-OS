import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXAM_DEFAULTS, examRule, validExamScore, invalidExamPath, examRequirementResult, type ExamOption } from "../../../lib/api-zod/src/exams";

const options: ExamOption[]=EXAM_DEFAULTS.map((e,i)=>({...e,id:i+1,isActive:true}));
test("official scales: boundaries, wrong scales, half bands and five-point steps",()=>{
  for(const e of options){const r=examRule(e.metadata)!;assert.ok(r);assert.ok(validExamScore(`${r.code} ${r.min}`,options));assert.ok(validExamScore(`${r.code} ${r.max}`,options));assert.equal(validExamScore(`${r.code} ${r.max!+r.step!}`,options),false);}
  assert.equal(validExamScore("IELTS_ACADEMIC 19",options),false);
  assert.equal(validExamScore("IELTS_ACADEMIC 6.25",options),false);
  assert.equal(validExamScore("IELTS_ACADEMIC 6.5",options),true);
  assert.equal(validExamScore("TOEFL_IBT_2026 100",options),false);
  assert.equal(validExamScore("TOEFL_IBT_120 100",options),true);
  assert.equal(validExamScore("DUOLINGO 103",options),false);
  assert.equal(validExamScore("DUOLINGO 105",options),true);
  assert.equal(validExamScore("PTE_ACADEMIC NaN",options),false);
  assert.equal(validExamScore("PTE_ACADEMIC 1e2",options),false);
});
test("admin definitions reject unbounded scales, malformed metadata and unsafe source URLs",()=>{
  const r=EXAM_DEFAULTS[0].metadata;
  for(const patch of [{step:0},{step:NaN},{min:10,max:9},{max:Infinity},{inputMode:"any"},{code:"IELTS<script>"},{sourceUrl:"javascript:alert(1)"},{sourceUrl:"https://example.org/x\" onclick=\"x"},{kind:"free"},{min:0,max:9,step:0.7}])assert.equal(examRule({...r,...patch}),null);
  assert.ok(examRule({...r,kind:"levels",levels:["A1","A2","B1","B2","C1","C2"]}));
  assert.equal(examRule({...r,kind:"levels",levels:["A1","A1"]}),null);
});
test("new/changed scores require catalog rules; unchanged legacy survives in its own record",()=>{
  const previous={languageScore:"IELTS 6.5",records:[{level:"bachelor",languageScore:"old result"},{level:"master",languageScore:"TOEFL 100"}]};
  assert.equal(invalidExamPath(previous,options,previous),null);
  assert.equal(invalidExamPath({languageScore:"IELTS 19"},options,previous),"languageScore");
  assert.equal(invalidExamPath({languageScore:"IELTS 6.5"},options),"languageScore");
  assert.equal(invalidExamPath({records:[previous.records[1],previous.records[0]]},options,previous),null);
  assert.equal(invalidExamPath({records:[{level:"bachelor",languageScore:"TOEFL 100"}]},options,previous),"records.0.languageScore");
  assert.equal(invalidExamPath({education:{languageScore:"IELTS_ACADEMIC 19"}},options),"education.languageScore");
  assert.equal(invalidExamPath({changes:{languageScore:"IELTS_ACADEMIC 6.5"}},options),null);
  assert.equal(invalidExamPath({languageScore:null},options),null);
});
test("inactive exams disallow new scores without corrupting historical ones",()=>{
  const inactive=options.map(o=>({...o,isActive:false}));
  assert.equal(validExamScore("IELTS_ACADEMIC 7",inactive),false);
  assert.equal(invalidExamPath({languageScore:"IELTS_ACADEMIC 7"},inactive,{languageScore:"IELTS_ACADEMIC 7"}),null);
  assert.equal(invalidExamPath({languageScore:"IELTS_ACADEMIC 8"},inactive,{languageScore:"IELTS_ACADEMIC 7"}),"languageScore");
});
test("self/staff/agent/education/public/AI persistence routes retain server validation",()=>{
  const route=(name:string)=>readFileSync(new URL(`../src/routes/${name}.ts`,import.meta.url),"utf8");
  const students=route("students");assert.equal((students.match(/await rejectInvalidExamScores\(/g)||[]).length,5);
  for(const name of ["education-records","public-apply","embed","student-document-intake","leads"])assert.match(route(name),/await rejectInvalidExamScores\(/);
  const catalog=route("catalog");
  assert.match(catalog,/catalog-options\/:category\/defaults", requireAuth, requireRole\(\.\.\.MANAGER_ROLES\)/);
  assert.match(catalog,/if \(!examCatalogueCategory\(category\)\)/);
  assert.match(catalog,/exams: \{ parse: examRule, defaults: EXAM_DEFAULTS \}/);
  assert.match(catalog,/updateCatalogOption\(tx, id, req\.body/);
  assert.match(readFileSync(new URL("../src/lib/catalogOptionWrites.ts", import.meta.url),"utf8"),/code is immutable/);
  assert.match(catalog,/Deactivate an exam instead of deleting/);
  assert.match(route("student-document-intake"),/await normalizeApplicationDocumentDraft\(raw,\s*exams,\s*grades\)/);
  assert.match(readFileSync(new URL("../src/lib/applicationDocumentReview.ts", import.meta.url),"utf8"),/normalizeExtractedExamScore\(examSource, exams\)/);
  assert.match(route("student-document-intake"),/invalidExamPath\(changes, definitions\.filter/);
  assert.doesNotMatch(route("ai-extract"),/\.insert\(educationRecordsTable\)/);
});

test("exam-specific thresholds never compare IELTS to TOEFL or reject ambiguous historical evidence",()=>{
  assert.equal(examRequirementResult("IELTS_ACADEMIC 7",[{test:"ielts_academic",overall:6.5}],null,options),"pass");
  assert.equal(examRequirementResult("IELTS_ACADEMIC 6",[{test:"ielts_academic",overall:6.5}],null,options),"fail");
  assert.equal(examRequirementResult("IELTS_ACADEMIC 7",[{test:"ielts",overall:6.5}],null,options),"review");
  assert.equal(examRequirementResult("TOEFL_IBT_120 100",[],6.5,options),"review");
  assert.equal(examRequirementResult("TOEFL 100",[{test:"toefl_ibt_120",overall:90}],null,options),"review");
  assert.equal(invalidExamPath({languageTest:"ielts_academic",languageOverall:19},options),"languageOverall");
  assert.equal(invalidExamPath({languageTest:"ielts_academic",languageOverall:6.5},options),null);
});
