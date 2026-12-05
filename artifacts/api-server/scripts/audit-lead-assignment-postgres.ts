/** Diagnostic matrix only: real disposable PostgreSQL, no provider or deployed writes.
 * A failed check records a finding; this is not a passing regression baseline. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { and, eq, inArray } from "drizzle-orm";
import type { Request, Response, NextFunction } from "express";

assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED,"false");

const {db,pool,usersTable,branchesTable,leadsTable,studentsTable,universitiesTable,leadAssignmentRulesTable}=await import("@workspace/db");
const {applyLeadAssignmentRules,findMatchingLeadAssignmentRule}=await import("../src/lib/leadAssignment");
const run=randomUUID(),results:Record<string,unknown>[]=[],ruleIds:number[]=[];
const [branchA,branchB]=await db.insert(branchesTable).values([{name:`TEST-A-${run}`},{name:`TEST-B-${run}`}]).returning();
const staff=await db.insert(usersTable).values([0,1,2].map(i=>({email:`TEST-assignment-${run}-${i}@findandstudy.com`,role:"staff",isActive:true,branchId:branchA.id}))).returning();
const [inactive,foreign,studentUser]=await db.insert(usersTable).values([
  {email:`TEST-inactive-${run}@findandstudy.com`,role:"staff",isActive:false,branchId:branchA.id},
  {email:`TEST-foreign-${run}@findandstudy.com`,role:"staff",isActive:true,branchId:branchB.id},
  {email:`TEST-student-${run}@findandstudy.com`,role:"student",isActive:true,branchId:branchA.id},
]).returning();
const [university]=await db.insert(universitiesTable).values({name:`TEST University ${run}`,country:"Turkey",city:"Istanbul",isActive:true}).returning();

async function clearRules(){if(ruleIds.length){await db.delete(leadAssignmentRulesTable).where(inArray(leadAssignmentRulesTable.id,ruleIds));ruleIds.length=0;}}
async function rule(patch:Record<string,unknown>={}){
  const [r]=await db.insert(leadAssignmentRulesTable).values({name:`TEST ${run}`,staffUserIds:staff.map(s=>s.id),strategy:"round_robin",...patch} as any).returning();ruleIds.push(r.id);return r;
}
async function lead(patch:Record<string,unknown>={}){return (await db.insert(leadsTable).values({firstName:"TEST",lastName:run,branchId:branchA.id,...patch} as any).returning())[0];}
async function matched(name:string,config:Record<string,unknown>,value:Record<string,unknown>,expected:boolean|null){
  await clearRules();const r=await rule(config),l=await lead(value);const actual=!!await findMatchingLeadAssignmentRule({...l,...value});
  results.push({check:name,expected,actual,pass:expected===null?null:expected===actual,ruleId:r.id});
}
try{
  await matched("country-single-positive",{countries:["Pakistan"]},{nationality:"Pakistan"},true);
  await matched("country-single-negative",{countries:["Pakistan"]},{nationality:"Canada"},false);
  await matched("source-single-positive",{sources:["website"]},{source:"Website"},true);
  await matched("source-single-negative",{sources:["website"]},{source:"manual"},false);
  await matched("phone-prefix-normalization",{phoneCodes:["+90"]},{phone:"0090 (555) 123 4567"},true);
  await matched("phone-prefix-negative",{phoneCodes:["+90"]},{phoneE164:"+12025550123"},false);
  await matched("channel-account-source",{sources:["channel-account:77"]},{channelAccountId:77},true);
  await matched("university-dedicated-field",{universityIds:[university.id]},{interestedUniversity:university.name},true);
  await matched("university-in-legacy-text",{universityIds:[university.id]},{interestedProgram:university.name},true);
  await matched("legacy-city-does-not-infer-from-university",{cities:["Istanbul"]},{interestedUniversity:university.name},false);
  await matched("legacy-city-note-semantics-preserved",{cities:["Istanbul"]},{notes:"Do not route to Istanbul; student asked about another city"},true);
  for (const [field, fact] of [["nationality","nationality"],["residenceCountry","country"],["residenceCity","residenceCity"],["targetCountry","interestedCountry"],["targetCity","targetCity"]] as const) {
    await matched(`structured-${field}-positive`,{criteria:{version:2,filters:{[field]:["TEST LOCATION"]}}},{[fact]:"Test Location"},true);
    await matched(`structured-${field}-notes-cannot-spoof`,{criteria:{version:2,filters:{[field]:["TEST LOCATION"]}}},{notes:"TEST LOCATION"},false);
  }
  await matched("structured-fields-do-not-cross-match",{criteria:{version:2,filters:{nationality:["Pakistan"]}}},{country:"Pakistan",interestedCountry:"Pakistan"},false);
  await matched("structured-combination-and",{criteria:{version:2,filters:{nationality:["Pakistan"],residenceCity:["Lahore"],targetCountry:["Turkey"],targetCity:["Istanbul"]}}},{nationality:"Pakistan",residenceCity:"Lahore",interestedCountry:"Turkey",targetCity:"Ankara"},false);
  await matched("malformed-criteria-fail-closed",{criteria:{version:2,filters:{unknown:["x"]}}},{notes:"x"},false);
  await matched("structured-target-country-multi-select",{criteria:{version:2,filters:{targetCountry:["Turkey"]}}},{interestedCountry:"Canada, Turkey"},true);
  await matched("structured-university-notes-cannot-spoof",{criteria:{version:2,filters:{}},universityIds:[university.id]},{notes:university.name},false);
  await matched("structured-university-dedicated-field",{criteria:{version:2,filters:{}},universityIds:[university.id]},{interestedUniversity:university.name},true);
  await matched("all-filters-current-legacy-representation",{countries:["Turkey"],cities:["Istanbul"],universityIds:[university.id],sources:["website"],phoneCodes:["+90"]},{interestedCountry:"Turkey",notes:"Istanbul",interestedProgram:university.name,source:"website",phoneE164:"+905551234567"},true);
  await matched("one-failed-filter-blocks-combination",{countries:["Turkey"],sources:["website"],phoneCodes:["+90"]},{interestedCountry:"Turkey",source:"manual",phoneE164:"+905551234567"},false);

  await clearRules();const lower=await rule({priority:10}),higher=await rule({priority:1});const priority=await findMatchingLeadAssignmentRule(await lead());
  results.push({check:"first-matching-rule-priority",expected:higher.id,actual:priority?.id,pass:priority?.id===higher.id});
  await clearRules();const rr=await rule();const sequential=[];
  for(let i=0;i<6;i++)sequential.push(await applyLeadAssignmentRules(await lead()));
  results.push({check:"sequential-round-robin",expected:staff.map(s=>s.id).concat(staff.map(s=>s.id)),actual:sequential,pass:JSON.stringify(sequential)===JSON.stringify(staff.map(s=>s.id).concat(staff.map(s=>s.id)))});
  await clearRules();await rule();const concurrentLeads=await Promise.all(Array.from({length:30},()=>lead()));
  await Promise.all(concurrentLeads.map(l=>applyLeadAssignmentRules(l)));
  const assigned=await db.select({assigned:leadsTable.assignedToId}).from(leadsTable).where(inArray(leadsTable.id,concurrentLeads.map(l=>l.id)));
  const counts=staff.map(s=>assigned.filter(l=>l.assigned===s.id).length);
  results.push({check:"concurrent-round-robin-30-distinct-leads",expected:[10,10,10],actual:counts,pass:counts.every(n=>n===10)});
  await clearRules();const sameRule=await rule(),sameLead=await lead();await Promise.all(Array.from({length:8},()=>applyLeadAssignmentRules(sameLead)));
  const [currentRule]=await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id,sameRule.id));
  results.push({check:"same-lead-race-consumes-one-slot",expected:1,actual:currentRule.lastAssignedIndex,pass:currentRule.lastAssignedIndex===1});
  for(const [name,target] of [["inactive-staff-not-assigned",inactive],["foreign-branch-staff-not-assigned",foreign],["student-role-not-assigned-as-staff",studentUser]] as const){
    await clearRules();await rule({staffUserIds:[target.id],strategy:"first"});const l=await lead();await applyLeadAssignmentRules(l);
    const [saved]=await db.select().from(leadsTable).where(eq(leadsTable.id,l.id));results.push({check:name,expected:null,actual:saved.assignedToId,pass:saved.assignedToId===null});
  }
  await clearRules();const faultRule=await rule();const auditLead=await lead();
  const fn="test_assignment_fault_"+run.replaceAll("-","");
  await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='lead.auto_assigned' AND NEW.resource_id=${auditLead.id} THEN RAISE EXCEPTION 'TEST AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try{await applyLeadAssignmentRules(auditLead);await new Promise(r=>setTimeout(r,100));const [saved]=await db.select().from(leadsTable).where(eq(leadsTable.id,auditLead.id));results.push({check:"assignment-audit-fault-rolls-back-assignment",expected:null,actual:saved.assignedToId,pass:saved.assignedToId===null});}
  finally{await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`);}
  const [rolledCursor]=await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id,faultRule.id));
  results.push({check:"audit-fault-restores-round-robin-cursor",expected:0,actual:rolledCursor.lastAssignedIndex,pass:rolledCursor.lastAssignedIndex===0});
  await clearRules();const assignedRule=await rule();const manualLead=await lead({assignedToId:staff[1].id});await applyLeadAssignmentRules(manualLead);
  const [manualSaved]=await db.select().from(leadsTable).where(eq(leadsTable.id,manualLead.id));const [unusedCursor]=await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id,assignedRule.id));
  results.push({check:"manual-assignment-preserved-without-consuming-slot",expected:true,actual:manualSaved.assignedToId===staff[1].id&&unusedCursor.lastAssignedIndex===0,pass:manualSaved.assignedToId===staff[1].id&&unusedCursor.lastAssignedIndex===0});
  await clearRules();const cascadeRule=await rule();const [childStudent]=await db.insert(studentsTable).values({firstName:"TEST",lastName:run,branchId:branchA.id}).returning();const cascadeLead=await lead({convertedStudentId:childStudent.id});
  await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id=${childStudent.id} THEN RAISE EXCEPTION 'TEST CASCADE FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE UPDATE ON students FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  try{
    await applyLeadAssignmentRules(cascadeLead);const [saved]=await db.select().from(leadsTable).where(eq(leadsTable.id,cascadeLead.id));const [cursor]=await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id,cascadeRule.id));
    const ok=saved.assignedToId===null&&cursor.lastAssignedIndex===0;results.push({check:"downstream-fault-rolls-back-lead-and-cursor",expected:true,actual:ok,pass:ok});
  }finally{await pool.query(`DROP TRIGGER ${fn} ON students; DROP FUNCTION ${fn}()`);}
  // Verify the real read handlers used by the staff portal; authentication is a
  // fixture principal here, not a claim of a complete browser/session test.
  const {default:express}=await import("express");
  const {default:leadRouter}=await import("../src/routes/leads");
  const {default:ruleRouter}=await import("../src/routes/leadAssignmentRules");
  const {feedBus}=await import("../src/lib/feedBus");
  for(const user of staff)await db.update(usersTable).set({permissionOverrides:{"records.view_others":false,"records.view_unassigned":false}}).where(eq(usersTable.id,user.id));
  await clearRules();await rule({staffUserIds:[staff[0].id],strategy:"first"});const visibleLead=await lead();await applyLeadAssignmentRules(visibleLead);
  const [admin]=await db.insert(usersTable).values({email:`TEST-admin-${run}@findandstudy.com`,role:"super_admin",isActive:true}).returning();
  const app=express();app.use(express.json());app.use((req,_res,next)=>{req.user=[...staff,admin].find(u=>String(u.id)===req.headers["x-fixture-staff"]) as any;next();});app.use("/api",ruleRouter);app.use("/api",leadRouter);
  app.use((_error:unknown,_req:Request,res:Response,_next:NextFunction)=>res.status(500).json({error:"FIXTURE_FAILURE"}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");const origin=`http://127.0.0.1:${(server.address() as any).port}`;
  try{
    const call=async(path:string,body:unknown,who=admin)=>{
      const response=await fetch(origin+path,{method:"POST",headers:{"x-fixture-staff":String(who.id),"content-type":"application/json"},body:JSON.stringify(body)});
      return {status:response.status,body:await response.json() as any};
    };
    const check=(name:string,actual:unknown,expected:unknown)=>{
      let pass=true;try{assert.deepStrictEqual(actual,expected);}catch{pass=false;}
      results.push({check:name,actual,expected,pass});
    };
    const conversionRule=await rule({countries:["Pakistan"],cities:["Istanbul"],lastAssignedIndex:2});
    const mapping={countries:"nationality",cities:"targetCity"},path=`/api/settings/lead-assignment-rules/${conversionRule.id}`;
    const p=await call(path+"/conversion-preview",{mapping});check("mapping-preview-success",p.status,200);
    const [unchanged]=await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id,conversionRule.id));
    check("preview-is-read-only",JSON.stringify(unchanged),JSON.stringify(conversionRule));
    check("staff-cannot-preview-manager-rules",(await call(path+"/conversion-preview",{mapping},staff[0])).status,403);
    check("mapping-invalid-target-rejected",(await call(path+"/conversion-preview",{mapping:{countries:"notes",cities:"targetCity"}})).status,400);
    check("conversion-without-preview-rejected",(await call(path+"/convert",{mapping})).status,409);
    check("different-mapping-preview-rejected",(await call(path+"/convert",{mapping:{...mapping,countries:"residenceCountry"},previewHash:p.body.previewHash})).status,409);
    await db.update(leadAssignmentRulesTable).set({name:"TEST concurrent edit"}).where(eq(leadAssignmentRulesTable.id,conversionRule.id));
    check("stale-preview-rejected",(await call(path+"/convert",{mapping,previewHash:p.body.previewHash})).status,409);
    const fresh=await call(path+"/conversion-preview",{mapping});
    await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='convert_lead_assignment_rule' AND NEW.resource_id=${conversionRule.id} THEN RAISE EXCEPTION 'TEST CONVERSION AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    try {
      check("conversion-audit-fault-rejected",(await call(path+"/convert",{mapping,previewHash:fresh.body.previewHash})).status,500);
      const [rolled]=await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id,conversionRule.id));
      check("conversion-audit-fault-rolls-back-criteria",rolled.criteria,null);
    } finally { await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`); }
    const converted=await call(path+"/convert",{mapping,previewHash:fresh.body.previewHash});check("confirmed-conversion-success",converted.status,200);
    check("conversion-preserves-legacy-values-and-cursor",[converted.body.countries,converted.body.cities,converted.body.lastAssignedIndex,converted.body.staffUserIds],[conversionRule.countries,conversionRule.cities,2,conversionRule.staffUserIds]);
    check("conversion-exact-fields",converted.body.criteria,{version:2,filters:{nationality:["Pakistan"],targetCity:["Istanbul"]}});
    check("conversion-cannot-replay",(await call(path+"/convert",{mapping,previewHash:fresh.body.previewHash})).status,400);
    for(const [name,path,who,expected] of [["assigned-staff-detail-visible",`/api/leads/${visibleLead.id}`,staff[0],200],["other-staff-detail-denied",`/api/leads/${visibleLead.id}`,staff[1],403]] as const){
      const response=await fetch(origin+path,{headers:{"x-fixture-staff":String(who.id)}});await response.text();results.push({check:name,expected,actual:response.status,pass:response.status===expected});
    }
    for(const who of [staff[0],staff[1]]){
      const response=await fetch(origin+"/api/leads?limit=5000",{headers:{"x-fixture-staff":String(who.id)}});const body:any=await response.json();
      const present=Array.isArray(body.data)&&body.data.some((row:any)=>row.id===visibleLead.id);const expected=who.id===staff[0].id;
      results.push({check:expected?"assigned-staff-list-includes-lead":"other-staff-list-excludes-lead",expected,actual:present,pass:response.status===200&&present===expected});
    }
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await feedBus.shutdown();}
  const report={scope:"Owned disposable PostgreSQL fixture only; no deployment/provider writes",sourceCommit:process.env.AUDIT_SOURCE_COMMIT??null,results,summary:{checked:results.length,passed:results.filter(x=>x.pass===true).length,failed:results.filter(x=>x.pass===false).length,deferredCriteriaChecks:results.filter(x=>x.pass===null).length}};
  await writeFile("/tmp/lead-assignment-matrix.json",JSON.stringify(report,null,2));console.log(JSON.stringify(report.summary));assert.equal(report.summary.failed,0,"Confirmed assignment checks must all pass; inspect the diagnostic JSON");
}finally{await clearRules();await pool.end();}
