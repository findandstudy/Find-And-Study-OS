import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { evaluateProgramEligibility, rankProgramAlternatives, freezeProgramAlternatives, type AlternativeProgram, type EligibilityAnswers } from "../src/lib/programEligibility";
import { hasCurrentAdmissionEvidence } from "../src/lib/studentRegistrationMatching";
import { GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
import { nationalityCodeFromCatalog } from "@workspace/api-zod/nationalities";
import { prepareProgrammeAdmissionPublication } from "../src/lib/universityPartnerAdmissionPublication";
import { publishedProgrammeAdmission, publishedProgrammeAdmissionKey, type PartnerCatalogue, type PartnerIntakeView } from "@workspace/api-zod/university-partner-intake";
const now = new Date("2026-12-05T12:00:00Z");
const catalogs = { grades: GRADE_DEFAULTS.map((row,id)=>({...row,id,isActive:true})), exams: EXAM_DEFAULTS.map((row,id)=>({...row,id,isActive:true})), currencies: ["USD","EUR"] };
const answers: EligibilityAnswers = { nationalityCode:"TR",targetEducationLevel:"bachelor",completedEducationLevel:"high_school",gradeScale:"gpa_4",gradeValue:3.5,languageTest:"IELTS_ACADEMIC",languageOverall:7 };
const selected: AlternativeProgram = { id:1,name:"Computer Engineering",language:"English",city:"Istanbul",country:"Türkiye",countryCode:"TR",degree:"Bachelor",universityId:1,universityName:"Synthetic University",feeType:"Per Year",fee:10000,currency:"USD",nationalityPolicy:"restricted",acceptedNationalityCodes:["TR"],nationalitySourceUrl:"https://example.org/admissions",nationalityVerifiedAt:"2026-01-01T00:00:00Z",nationalityValidUntil:"2027-01-01T00:00:00Z",requiredEducationLevel:"high_school",minGradeValue:3,gradeScale:"4",languageRequirements:[{test:"IELTS_ACADEMIC",overall:6.5}],requirementSourceUrl:"https://example.org/admissions",requirementVerifiedAt:"2026-01-01T00:00:00Z",requirementValidUntil:"2027-01-01T00:00:00Z" };
const evaluate = (input:Partial<EligibilityAnswers>={},program:Partial<AlternativeProgram>={},rules=catalogs)=>evaluateProgramEligibility({...answers,...input},{...selected,...program},rules,now);
const option=(id:number,extra:Partial<AlternativeProgram>={}):AlternativeProgram=>({...selected,id,universityId:id,...extra});

test("published programme and intake rules use the same catalogue and assess an identical score differently", () => {
 const id = "33b09051-1b9b-4e4f-99fe-cf0c12345678";
 const rowId = id + ":0:2";
 const grades = GRADE_DEFAULTS.map(({ value: label, metadata: rule }, index) =>
  ({ id: index + 1, value: String(rule.scale), label, rule }));
 const grade = grades.find(row => row.value === "100")!;
 const cutoff = (minimum: string) => ({ minimum, scale: "100", scaleOptionId: grade.id, qualification: "high_school" });
 const programme = { id:5, name:"Business", degree:"Bachelor", language:"English", intakes:"Autumn, Spring",
  grade:{qualification:null,minimum:null,scale:null}, documents:[] };
 const catalogue: PartnerCatalogue = { documents:[], exams:[], academicExams:[], grades, degree:[], language:[], field:[], duration:[],
  currency:[], fee_type:[], intake:[], levelDocuments:{}, programs:[programme], periods:[{ id:30, term:"Spring", campus:"Riga",
   opensOn:null, deadline:null, timeZone:"Europe/Riga" }],
  current:{grade:{qualification:null,minimum:null,scale:null},language:[],conditionalLanguage:false,nationalityPolicy:"unknown",acceptedNationalities:[],excludedNationalities:[]} };
 const view: PartnerIntakeView = { answers:{}, findings:{}, submittedAt:now.toISOString(), documents:[{id,name:"EKA test.xlsx",bytes:1,state:"read"}],
  programs:[{id:rowId,values:{name:"Business",degree:"Bachelor",language:"English"},issues:[]}], details:{approvedProgramIds:[rowId]},
  programmePolicies:{[rowId]:{overrides:{minimumGrade:cutoff("65")},inherit:[],periods:{"30":{overrides:{minimumGrade:cutoff("85")},inherit:[]}}}} };
 const args = { view, catalogue, universityId:1, academicYear:2026, revision:3, publishedAt:now, actorId:2 };
 const prepared = prepareProgrammeAdmissionPublication(args);
 assert.ok(prepared.entries);
 const publication = publishedProgrammeAdmission.parse(JSON.parse(prepared.entries[publishedProgrammeAdmissionKey(5)].value));
 const { general, periods, publishedAt } = publication;
 const current = { ...catalogs, grades: grades.map(row => ({id:row.id,value:row.label,metadata:row.rule,isActive:true})) };
 const answer = { ...answers, gradeScale:"100",gradeValue:78 };
 const candidate = { ...selected, id:5 };
 const context = { publishedAt, validUntil:"2027-12-31T23:59:59Z" };
 const defaultResult = evaluateProgramEligibility(answer,{ ...candidate,publishedAdmission:{...context,rules:general} },current,now);
 const springResult = evaluateProgramEligibility(answer,{ ...candidate,publishedAdmission:{...context,rules:periods[0]} },current,now);
 assert.ok(defaultResult.reasons.some(reason => reason.code === "grade_met"));
 assert.equal(springResult.academicStatus, "not_met");
 assert.ok(springResult.reasons.some(reason => reason.code === "grade_not_met" && reason.detail === "85"));
 assert.equal(prepareProgrammeAdmissionPublication({ ...args, catalogue:{ ...catalogue, programs:[] } }).error, "ONBOARDING_PROGRAMME_MATCH_REQUIRED");
 assert.equal(prepareProgrammeAdmissionPublication({ ...args, catalogue:{ ...catalogue, periods:[] } }).error, "ONBOARDING_PROGRAMME_PERIOD_UNAVAILABLE");
});

test("same original grade scale and current catalog exam match without rewriting input",()=>{
 const before=structuredClone({answers,selected,catalogs});assert.equal(evaluate().decision,"compatible");assert.equal(evaluate().academicStatus,"met");assert.deepEqual({answers,selected,catalogs},before);
});
test("only a current verified nationality rejection blocks an intent",()=>{
 assert.equal(evaluate({nationalityCode:"PK"}).decision,"nationality_blocked");
 for(const program of [{nationalityPolicy:"unknown"},{nationalityValidUntil:"2025-01-01"},{nationalityVerifiedAt:null},{nationalitySourceUrl:"javascript:alert(1)"},{acceptedNationalityCodes:["bad"]},{acceptedNationalityCodes:null}])assert.equal(evaluate({nationalityCode:"PK"},program).decision,"review_required");
 assert.equal(evaluate({nationalityCode:undefined}).decision,"nationality_required");
 assert.equal(evaluate({nationalityCode:"not-an-iso-code"}).decision,"nationality_required");
});
test("academic mismatch retains an intent for human review; it is never qualified",()=>{
 for(const input of [{gradeValue:2},{completedEducationLevel:"master"},{languageOverall:5},{targetEducationLevel:"master"}]){const result=evaluate(input);assert.equal(result.decision,"review_required");assert.equal(result.academicStatus,"not_met");}
 assert.equal(evaluate({gradeValue:2},{nationalityPolicy:"unknown"}).academicStatus,"not_met");
});
test("invalid, inactive, ambiguous or altered score catalogs cannot produce compatible",()=>{
 for(const input of [{gradeValue:19},{gradeValue:NaN},{gradeScale:undefined},{languageOverall:19},{languageTest:"IELTS"}])assert.notEqual(evaluate(input).decision,"compatible");
 assert.notEqual(evaluate({gradeValue:90,gradeScale:"100"}).decision,"compatible");
 assert.equal(evaluate({}, {}, {...catalogs,grades:[]}).decision,"review_required");
 assert.equal(evaluate({}, {}, {...catalogs,exams:[]}).decision,"review_required");
 assert.equal(evaluate({}, {}, {...catalogs,grades:[...catalogs.grades,...catalogs.grades]}).decision,"review_required");
 assert.equal(evaluate({}, {}, {...catalogs,exams:[...catalogs.exams,...catalogs.exams]}).decision,"review_required");
 assert.equal(evaluate({}, {minGradeValue:9}).decision,"review_required");
});
test("malformed, duplicate and legacy exam requirements remain unverified",()=>{
 for(const languageRequirements of ["IELTS 6",[null],[{test:"IELTS_ACADEMIC",overall:19}],[{test:"IELTS_ACADEMIC",overall:6},{test:"IELTS_ACADEMIC",overall:8}],new Array(21).fill({test:"IELTS_ACADEMIC",overall:6})])assert.equal(evaluate({}, {languageRequirements}).decision,"review_required");
 assert.equal(evaluate({}, {languageRequirements:[],legacyMinLanguageScore:6}).decision,"review_required");
});
test("component limits require review and other exams' components do not taint a matching exam",()=>{
 assert.equal(evaluate({}, {languageRequirements:[{test:"IELTS_ACADEMIC",overall:6,sections:{writing:6}}]}).decision,"review_required");
 assert.equal(evaluate({}, {languageRequirements:[{test:"IELTS_ACADEMIC",overall:6},{test:"TOEFL_IBT_120",overall:90,sections:{writing:20}}]}).decision,"compatible");
});
test("exam validity uses a clamped calendar month, never ignores a missing/future date",()=>{
 const program={languageRequirements:[{test:"IELTS_ACADEMIC",overall:6,validMonths:24}]};
 assert.equal(evaluate({},program).decision,"review_required");
 assert.equal(evaluate({languageTestDate:"2027-01-01T00:00:00Z"},program).decision,"review_required");
 const expired=evaluate({languageTestDate:"2024-01-01T00:00:00Z"},program);assert.equal(expired.academicStatus,"not_met");assert.equal(expired.decision,"review_required");
 assert.equal(evaluate({languageTestDate:"2026-01-01T00:00:00Z"},program).decision,"compatible");
 const endOfMonth=evaluateProgramEligibility({...answers,languageTestDate:"2024-02-29T00:00:00Z"},{...selected,requirementVerifiedAt:"2024-01-01T00:00:00Z",languageRequirements:[{test:"IELTS_ACADEMIC",overall:6,validMonths:12}]},catalogs,new Date("2025-03-01T00:00:00Z"));assert(endOfMonth.reasons.some(r=>r.code==="language_expired"));
});
test("evidence requires actual dates, https and correct temporal order",()=>{
 for(const verified of [null,undefined,"",0,false])assert.equal(hasCurrentAdmissionEvidence("https://example.org",verified,"2027-01-01",now),false);
 assert.equal(hasCurrentAdmissionEvidence("https://example.org","2027-01-01","2028-01-01",now),false);
 assert.equal(hasCurrentAdmissionEvidence("https://secret:password@example.org","2026-01-01","2027-01-01",now),false);
 assert.throws(()=>evaluateProgramEligibility(answers,selected,catalogs,new Date("bad")),/INVALID_ASSESSMENT_TIME/);
});
test("alternatives match exact subject/language/degree and prefer city then same country",()=>{
 const rows=[option(2,{city:"Ankara",fee:10000}),option(3,{fee:14000}),option(4,{fee:10020}),option(5,{name:"Business"}),option(6,{language:"Turkish"}),option(7,{degree:"Master"}),option(8,{country:"Germany"}),option(9,{minGradeValue:4}),option(10,{nationalityPolicy:"unknown"})];
 assert.deepEqual(rankProgramAlternatives(answers,selected,rows,catalogs,now).map(row=>row.program.id),[4,3,2]);
 assert.equal(rankProgramAlternatives(answers,{...selected,language:null},rows,catalogs,now).length,0);
});
test("different currencies/fee periods, unknown and imprecise prices stay separate without FX",()=>{
 const rows=[option(2,{currency:"EUR",fee:9999}),option(3,{feeType:"Per Semester",fee:5000}),option(4,{fee:10100}),option(5,{currency:"ZZZ"}),option(6,{fee:10000.001}),option(7,{fee:null})];
 const ranked=rankProgramAlternatives(answers,selected,rows,catalogs,now);assert.equal(ranked[0].program.id,4);assert.equal(ranked[0].priceDistance,10000);assert(ranked.slice(1).every(row=>row.priceComparison==="separate"&&row.priceDistance===null));
 assert.equal(rankProgramAlternatives(answers,{...selected,currency:" usd "},[option(10,{currency:"usd"})],catalogs,now)[0].priceComparison,"comparable");
 assert(rankProgramAlternatives(answers,{...selected,currency:"ZZZ"},[option(8,{currency:"ZZZ"})],catalogs,now).every(row=>row.priceComparison==="separate"));
});
test("duplicate candidate IDs are ambiguous, count and result sizes are bounded",()=>{
 assert.equal(rankProgramAlternatives(answers,selected,[option(2),option(2,{fee:5000})],catalogs,now).length,0);
 assert.throws(()=>rankProgramAlternatives(answers,selected,Array(1001).fill(option(2)),catalogs,now),/CANDIDATE_LIMIT/);
 assert.equal(rankProgramAlternatives(answers,selected,Array.from({length:40},(_,i)=>option(i+2)),catalogs,now).length,30);
});
test("detached previews bind facts and answers; they grant no submission authority",()=>{
 const input={selected:structuredClone(selected),answers:structuredClone(answers),candidates:[option(2)],catalogs,now};
 const frozen=freezeProgramAlternatives(input), repeat=freezeProgramAlternatives(input);assert.equal(frozen.hash,repeat.hash);assert.equal(frozen.body.authorizationEffect,"NONE");
 input.selected.fee=12;input.answers.gradeValue=1;input.candidates[0].name="changed";assert.equal(frozen.body.selected.fee,10000);assert.equal(frozen.body.declaredInput.gradeValue,3.5);assert.equal(frozen.body.alternatives[0].program.name,selected.name);assert.notEqual(freezeProgramAlternatives(input).hash,frozen.hash);
 assert.throws(()=>freezeProgramAlternatives({...input,selected:{...selected,name:"a".repeat(130000)}}),/SNAPSHOT_LIMIT/);
});
const countries=[{code:"PK",name:"Pakistan"},{code:"TR",name:"Türkiye"},{code:"GB",name:"United Kingdom"},{code:"US",name:"United States"},{code:"CD",name:"Congo"},{code:"CG",name:"Congo"}];
test("nationality is resolved only from the person's value and catalog; ambiguity is not guessed",()=>{
 for(const [input,code] of [["Pakistani","PK"],["PAKISTAN","PK"],["Turkish","TR"],["Turkey","TR"],["tr","TR"],["UK","GB"],["USA","US"]])assert.equal(nationalityCodeFromCatalog(input,countries),code);
 for(const input of ["Congo","Congolese","Korean","Dominican","+92","Dubai","__proto__","constructor","toString",null,"x".repeat(161)])assert.equal(nationalityCodeFromCatalog(input,countries),null);
 assert.equal(nationalityCodeFromCatalog("PK",[]),null);assert.equal(nationalityCodeFromCatalog("PK",Array(501).fill(countries[0])),null);
});
test("existing nationality imports keep the phone data and compatibility re-export",()=>{
 const frontend=readFileSync(new URL("../../edcons/src/lib/nationalities.ts",import.meta.url),"utf8");assert.match(frontend,/export \{ DEMONYM_TO_COUNTRY, normalizeNationality, FALLBACK_COUNTRIES \} from "@workspace\/api-zod\/nationalities"/);assert.match(frontend,/export const PHONE_CODES/);
});
