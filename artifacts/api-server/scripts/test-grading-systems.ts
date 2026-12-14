import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {GRADE_DEFAULTS,gradeRule,validGpa,splitGpa,invalidGpaPath} from "../../../lib/api-zod/src/grades";
const options=GRADE_DEFAULTS.map((r,i)=>({...r,id:i+1,isActive:true}));
test("4, 5 and 100-point boundaries and decimal increments",()=>{
 for(const scale of [4,5,100]){assert.ok(validGpa(`0 / ${scale}`,options));assert.ok(validGpa(`${scale} / ${scale}`,options));assert.equal(validGpa(`${scale+0.01} / ${scale}`,options),false);}
 assert.ok(validGpa("3.75 / 4",options));assert.equal(validGpa("4.5 / 4",options),false);assert.equal(validGpa("3.755 / 4",options),false);assert.equal(validGpa("-1 / 4",options),false);assert.equal(validGpa("NaN / 4",options),false);
 const half=options.map(o=>({...o,metadata:{...o.metadata,step:0.5}}));assert.equal(validGpa("3.75 / 4",half),false);assert.ok(validGpa("3.5 / 4",half));
});
test("never guess or convert the scale of a bare grade",()=>{
 assert.equal(splitGpa("3.5"),null);assert.equal(validGpa("3.5",options),false);
 assert.deepEqual(splitGpa("3.5 / 4"),{score:"3.5",scale:4});assert.deepEqual(splitGpa("85%"),{score:"85",scale:100});
 assert.equal(validGpa("3.5 / 4",options,100),false);assert.ok(validGpa("3.5",options,4));
});
test("admin rules keep the denominator fixed and reject bad limits/steps",()=>{
 const rule=GRADE_DEFAULTS[0].metadata;
 for(const patch of [{scale:0},{scale:4,max:19},{scale:4.5,max:4.5},{step:0},{step:NaN},{min:-1},{min:4},{step:0.3}])assert.equal(gradeRule({...rule,...patch}),null);
});
test("unchanged historical and inactive grades survive; new out-of-range and cross-level values fail",()=>{
 const previous={gpa:"legacy grade",records:[{level:"bachelor",gpa:"3.75",gpaScale:4},{level:"master",gpa:"4.5",gpaScale:5}]};
 assert.equal(invalidGpaPath(previous,options,previous),null);assert.equal(invalidGpaPath({gpa:"new text"},options,previous),"gpa");
 assert.equal(invalidGpaPath({records:[{level:"bachelor",gpa:"4.5",gpaScale:4}]},options,previous),"records.0.gpa");
 assert.equal(invalidGpaPath({records:[previous.records[1],previous.records[0]]},options,previous),null);
 const inactive=options.map(o=>({...o,isActive:false}));assert.equal(invalidGpaPath({gpa:"3.75 / 4"},inactive,{gpa:"3.75 / 4"}),null);assert.equal(invalidGpaPath({gpa:"3.5 / 4"},inactive,{gpa:"3.75 / 4"}),"gpa");
});
test("matching and admission thresholds use the same scale-specific validation",()=>{
 assert.equal(invalidGpaPath({gradeValue:5,gradeScale:"gpa_4"},options),"gradeValue");
 assert.equal(invalidGpaPath({gradeValue:4.5,gradeScale:"gpa_5"},options),null);
 assert.equal(invalidGpaPath({defaultMinGradeValue:101,defaultGradeScale:"percent_100"},options),"defaultMinGradeValue");
 assert.equal(invalidGpaPath({minGradeValue:4.5,gradeScale:"gpa_4"},options),"minGradeValue");
});
test("shared API validation, AI persistence and manager-only catalog definitions stay wired",()=>{
 const source=(name:string)=>readFileSync(new URL(`../src/${name}.ts`,import.meta.url),"utf8");
 assert.match(source("lib/examCatalog"),/invalidGpaPath\(body,grades,previous\)/);
 assert.match(source("routes/catalog"),/grading-systems\/defaults", requireAuth, requireRole\(\.\.\.MANAGER_ROLES\)/);
 assert.match(source("routes/catalog"),/updateCatalogOption\(tx, id, req\.body/);
 assert.match(source("lib/catalogOptionWrites"),/denominator is immutable/);
 assert.match(source("routes/student-document-intake"),/await normalizeApplicationDocumentDraft\(raw,\s*exams,\s*grades\)/);
 const review = source("lib/applicationDocumentReview");
 assert.match(review,/const gpaSource = raw\.gpaRaw \?\? raw\.gpa/);
 assert.match(review,/normalizeExtractedGpa\([\s\S]*?raw\.gpaRaw == null \? raw\.gpaScale : undefined,\s*grades,/);
 assert.match(source("routes/student-document-intake"),/invalidGpaPath\(changes, definitions.filter/);
 assert.doesNotMatch(source("lib/educationAutoExtract"),/\.update\(studentsTable\)|\.insert\(studentEducationRecordsTable\)|messages\.create/);
 assert.doesNotMatch(source("routes/ai-extract"),/\.insert\(educationRecordsTable\)|\.update\(studentsTable\)/);
 assert.match(source("routes/ai-extract"),/requestStudentEducationReview\(tx,studentId,req.user!\.id,access.student\)/);
});
