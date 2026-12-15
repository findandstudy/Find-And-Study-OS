import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { eq, and, sql } from "drizzle-orm";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,branchesTable,countriesTable,universitiesTable,programsTable,catalogOptionsTable,usersTable,studentRegistrationProfilesTable}=await import("@workspace/db");
const {default:catalog}=await import("../src/routes/public-catalog");
const {publicCatalogRouteKey}=await import("../src/lib/publicCatalogRouteContract");
const {default:matching}=await import("../src/routes/studentRegistrationMatching");
const {default:auth}=await import("../src/routes/auth");
const {feedBus}=await import("../src/lib/feedBus");
const tag=randomUUID().slice(0,8),checks:string[]=[];
const identity=await pool.query("SELECT current_database() db,current_user role");assert.deepEqual(identity.rows[0],{db:"fasos_apply_local",role:"fas_migrator"});
const [intakeBranch]=await db.insert(branchesTable).values({name:"TEST Eligibility "+tag}).returning();
process.env.PUBLIC_INTAKE_BRANCH_ID=String(intakeBranch.id);
let [country]=await db.select().from(countriesTable).where(eq(countriesTable.code,"TR"));
if(!country)[country]=await db.insert(countriesTable).values({name:"Türkiye",code:"TR"}).returning();
for(const value of ["USD","EUR"]){const [row]=await db.select().from(catalogOptionsTable).where(and(eq(catalogOptionsTable.category,"currency"),eq(catalogOptionsTable.value,value),eq(catalogOptionsTable.isActive,true)));if(!row)await db.insert(catalogOptionsTable).values({category:"currency",value,isActive:true});}
const rules=await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"grading_systems"));
const scale=Array.from({length:20},(_,i)=>99-i).find(n=>!rules.some(r=>(r.metadata as any)?.scale===n));assert(scale);
await db.insert(catalogOptionsTable).values({category:"grading_systems",value:`TEST Eligibility ${tag}`,isActive:true,metadata:{schemaVersion:1,scale,min:0,max:scale,step:0.01}});
const exam=`E2E_${tag.toUpperCase()}`;
await db.insert(catalogOptionsTable).values({category:"exams",value:`TEST Eligibility ${tag}`,isActive:true,metadata:{schemaVersion:1,code:exam,kind:"numeric",min:0,max:9,step:0.5,inputMode:"select",sourceUrl:"https://example.org",checkedAt:"2026-12-05"}});
const current=new Date(),past=new Date(current.getTime()-86400000),future=new Date(current.getTime()+86400000);
async function university(name:string,city="TEST CITY"){
 const [row]=await db.insert(universitiesTable).values({name:`TEST Eligibility ${tag} ${name}`,country:country.name,city,universityType:"Private",status:"open",isActive:true,nationalityPolicy:"restricted",acceptedNationalityCodes:["TR"],admissionSourceUrl:"https://example.org",admissionVerifiedAt:past,admissionValidUntil:future,defaultRequiredEducationLevel:"high_school",defaultMinGradeValue:scale-10,defaultGradeScale:String(scale),defaultLanguageRequirements:[{test:exam,overall:6}]}).returning();return row;
}
const primary=await university("A"),other=await university("B"),far=await university("C","OTHER CITY");
async function program(universityId:number,fee:number,currency="USD",feeType="Per Year",minGradeValue:number|null=null){const [row]=await db.insert(programsTable).values({universityId,name:`TEST Engineering ${tag}`,degree:"Bachelor",language:"English",tuitionFee:fee,currency,feeType,minGradeValue,...(minGradeValue!=null?{gradeScale:String(scale),admissionSourceUrl:"https://example.org/program",admissionVerifiedAt:past,admissionValidUntil:future}:{})}).returning();return row;}
const selected=await program(primary.id,10000,"USD","Per Year",scale-1),near=await program(other.id,10100),separate=await program(other.id,9000,"EUR"),farther=await program(far.id,10001);
const hidden = await university("Hidden");
await db.update(universitiesTable).set({universityType:"Off catalog"}).where(eq(universitiesTable.id,hidden.id));
const hiddenProgram = await program(hidden.id,10001);
const before=await pool.query("SELECT (SELECT count(*) FROM applications)::int apps,(SELECT count(*) FROM portal_submissions)::int queue");
const app=express();app.set("trust proxy","loopback");app.use(express.json());app.use("/api",catalog);app.use("/api",matching);app.use("/api",auth);app.use((_err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(500).json({error:"FIXTURE_FAILURE"}));
const server=app.listen(0,"127.0.0.1");await once(server,"listening");const base=`http://127.0.0.1:${(server.address() as any).port}`;
const realFetch=globalThis.fetch;let outbound=0;globalThis.fetch=(async(url,init)=>{assert.equal(new URL(String(url)).origin,base,"no external calls allowed");outbound++;return realFetch(url,init);}) as typeof fetch;
const ip=`198.18.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
const answers={nationalityCode:"TR",completedEducationLevel:"high_school",targetEducationLevel:"bachelor",gradeValue:scale-5,gradeScale:String(scale),languageTest:exam,languageOverall:7,preferredCountryCodes:["TR"],preferredFields:[]};
async function post(path:string,body:unknown){const r=await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json","X-Forwarded-For":ip},body:JSON.stringify(body)});return {status:r.status,body:await r.json() as any,cache:r.headers.get("cache-control")};}
const check=(name:string,actual:unknown,expected:unknown)=>{assert.deepEqual(actual,expected,name);checks.push(name);};
try{
 const url = (kind: string, row: {id:number;name:string}) => base + "/api/public/catalog/" + kind + "/" + publicCatalogRouteKey(row.id,row.name);
 for (const [kind, allowed, denied] of [["programs",selected,hiddenProgram],["universities",primary,hidden]] as const) {
   const allowedDetail = await fetch(url(kind,allowed));
   check(kind + " visible detail", allowedDetail.status, 200);
   const detail = await allowedDetail.json() as any;
   check(kind + " exact id", detail.data.id, allowed.id);
   check(kind + " no internal fields", Object.keys(detail.data).filter(k=>/commission|contract|password|admissionNotes|internalNotes|credential/i.test(k)), []);
   check(kind + " hidden detail", (await fetch(url(kind,denied))).status, 404);
   check(kind + " invalid identity", (await fetch(base+"/api/public/catalog/"+kind+"/invalid")).status, 400);
 }
 let x=await post("/api/public/student-registration/matches",{});check("nationality required",x.status,400);check("invalid response no-store",x.cache,"private, no-store");
 x=await post("/api/public/student-registration/matches",{...answers,nationalityCode:"ZZ"});check("unknown catalog nationality",x.status,400);
 x=await post("/api/public/student-registration/matches",{...answers,gradeValue:scale+1});check("current catalog grade range",x.status,422);
 x=await post("/api/public/student-registration/matches",{...answers,languageOverall:19});check("current catalog exam range",x.status,422);
 x=await post("/api/public/student-registration/matches",{...answers,selectedProgramId:selected.id});check("preview succeeds",x.status,200);check("preview no-store",x.cache,"private, no-store");
 const preview=x.body.preview;check("academic mismatch still reviewable",preview.body.assessment.decision,"review_required");check("mismatch never qualified",preview.body.assessment.academicStatus,"not_met");check("preview grants no authority",preview.body.authorizationEffect,"NONE");check("same city, price closest then separate currency then other city",preview.body.alternatives.map((r:any)=>r.program.id),[near.id,separate.id,farther.id]);check("noncomparable fee stays separate",preview.body.alternatives[1].priceComparison,"separate");assert.match(preview.hash,/^[a-f0-9]{64}$/);checks.push("bounded content hash");
 check("unlisted institution omitted from public matches", x.body.programs.some((p:any)=>p.id===hiddenProgram.id), false);
 x=await post("/api/public/student-registration/matches",{...answers,browseAfterId:0});
 check("compact browse succeeds",x.status,200);
 check("known grade failure excluded from suggestions",x.body.programs.some((p:any)=>p.id===selected.id),false);
 check("eligible program retains instruction language",x.body.programs.some((p:any)=>p.id===near.id&&p.language===near.language),true);
 check("browse excludes hidden programs and admission evidence",x.body.programs.some((p:any)=>p.id===hiddenProgram.id||"programAdmission" in p||"reasons" in p),false);
 x=await post("/api/public/student-registration/matches",{...answers,browseAfterId:near.id});
 check("cursor cannot repeat previous programs",x.body.programs.every((p:any)=>p.id>near.id),true);
 await db.update(programsTable).set({language:" English /  French ",field:"  Arts  &  Humanities ",duration:"42 Months",intakes:"Feb, Sep",serviceFeeAmount:701,commissionRate:0.15}).where(eq(programsTable.id,near.id));
 const cards=(options:object={},patch:object={})=>post("/api/public/student-registration/matches",{
   ...answers,preferredCountryCodes:[],cards:{offset:0,...options},...patch,
 });
 // A school's own name also matches the search. Unrelated courses must not
 // consume the first scan window before applying field, language or fee bounds.
 for(let batch=0;batch<25;batch++) {
   await db.insert(programsTable).values(Array.from({length:200},(_,i)=>({
     universityId:far.id,name:"SYNTH "+(batch*200+i),degree:"Bachelor",language:"English",
     field:"Business",tuitionFee:9520,currency:"USD",feeType:"Per Year",
   })));
 }
 const [late]=await db.insert(programsTable).values({universityId:far.id,name:"ZZZZ Test Arts",degree:"Bachelor",
   language:" French / German ",field:" Applied  Arts ",tuitionFee:15200,currency:"USD",feeType:"Per Year"}).returning();
 x=await cards();
 check("bounded page",x.body.programs?.length,48);
 check("off-page program absent from first batch",x.body.programs.some((p:any)=>p.id===late.id),false);
 check("off-page field available",x.body.facets.rows.some((r:any)=>r.field?.includes("Applied")),true);
 const more=await cards({offset:x.body.meta.nextOffset});
 check("two disjoint pages",new Set([...x.body.programs,...more.body.programs].map((p:any)=>p.id)).size,96);
 const found=await cards({field:"Applied Arts",universityId:far.id},{browseSearch:"Test Arts",browseLanguage:"German",preferredCountryCodes:["TR"]});
 check("mixed language beyond 5000",found.body.programs.map((p:any)=>p.id),[late.id]);
 check("wide preview succeeds with private cache policy",[x.status,x.cache],[200,"private, no-store"]);
 check("hidden school and known mismatch absent from options",x.body.facets.universities.some((u:any)=>[primary.id,hidden.id].includes(u.id)),false);
 const card=x.body.programs.find((p:any)=>p.id===near.id);
 check("public card price, intake, duration",[card.tuition.amount,card.tuition.currency,card.intakes,card.duration],[10100,"USD","Feb, Sep","42 Months"]);
 check("cards omit nonpublic finance and rule evidence",/commission|serviceFeeAmount|programAdmission|institutionAdmission|acceptedNationalityCodes|sourceUrl|financeNotes/i.test(JSON.stringify(x.body)),false);
 check("no unrelated choices in filtered batch",(await cards({field:"arts & humanities"},{browseLanguage:"french",preferredCountryCodes:["TR"],browseSearch:tag})).body.programs.map((p:any)=>p.id),[near.id]);
 check("language is an entire component",(await cards({field:"Arts & Humanities"},{browseLanguage:"Fre"})).body.programs.length,0);
 check("wildcards are literal",(await cards({field:"%"})).body.programs.length,0);
 check("fee range matches projected currency only",(await cards({tuition:{currency:"USD",min:10000,max:10100}},{browseSearch:tag})).body.programs.map((p:any)=>p.id).sort(),[near.id,farther.id].sort());
 check("bad fee range rejected",(await cards({tuition:{currency:"USD",min:2000,max:1000}})).status,400);
 check("legacy cursor cannot be mixed with card paging",(await cards({},{browseAfterId:1})).status,400);
 await db.update(programsTable).set({language:"English",field:null}).where(eq(programsTable.id,near.id));
 x=await post("/api/public/student-registration/matches",{...answers,selectedProgramId:hiddenProgram.id});
 check("direct hidden selection denied", [x.status,x.body.error], [422,"SELECTED_PROGRAM_UNAVAILABLE"]);
 const hiddenEmail = `hidden-${tag}@example.invalid`;
 x=await post("/api/auth/register",{email:hiddenEmail,password:`Test-${tag}-1234`,firstName:"TEST",lastName:"HIDDEN",matchingProfile:{...answers,selectedProgramId:hiddenProgram.id}});
 check("hidden institution cannot be registered",[x.status,x.body.error],[400,"SELECTED_PROGRAM_NO_LONGER_MATCHES"]);
 check("no hidden account created",(await db.select({id:usersTable.id}).from(usersTable).where(eq(usersTable.email,hiddenEmail))).length,0);
 const email=`test-eligibility-${tag}@findandstudy.com`;
 x=await post("/api/auth/register",{email,password:`Test-${tag}-1234`,firstName:"TEST",lastName:"ELIGIBILITY",matchingProfile:{...answers,selectedProgramId:selected.id}});check("academic mismatch retains registration declaration",x.status,201);
 const [user]=await db.select().from(usersTable).where(eq(usersTable.email,email));check("account pending email verification",[user.isActive,user.activationPending,user.emailVerified],[false,true,false]);
 const [profile]=await db.select().from(studentRegistrationProfilesTable).where(eq(studentRegistrationProfilesTable.userId,user.id));check("selection remains declared",[profile.selectedProgramId,profile.declarationStatus],[selected.id,"declared"]);
 await db.update(universitiesTable).set({acceptedNationalityCodes:["PK"]}).where(eq(universitiesTable.id,primary.id));
 x=await post("/api/public/student-registration/matches",{...answers,selectedProgramId:selected.id});check("current nationality rejection blocks new preview",x.status,422);
 x=await post("/api/auth/register",{email:`test-blocked-${tag}@findandstudy.com`,password:`Test-${tag}-1234`,firstName:"TEST",lastName:"BLOCKED",matchingProfile:{...answers,selectedProgramId:selected.id}});check("current nationality rejection blocks registration selection",x.status,400);
 check("no blocked account created",(await db.select({id:usersTable.id}).from(usersTable).where(eq(usersTable.email,`test-blocked-${tag}@findandstudy.com`))).length,0);
 await db.update(universitiesTable).set({admissionValidUntil:past}).where(eq(universitiesTable.id,primary.id));
 x=await post("/api/public/student-registration/matches",{...answers,selectedProgramId:selected.id});check("stale policy stays reviewable",x.status,200);check("stale policy never eligible",x.body.preview.body.assessment.decision,"review_required");
 await db.update(universitiesTable).set({isActive:false}).where(eq(universitiesTable.id,primary.id));x=await post("/api/public/student-registration/matches",{...answers,selectedProgramId:selected.id});check("inactive institution denied",x.status,422);
 check("no applications or queued submissions from matching/declaration",(await pool.query("SELECT (SELECT count(*) FROM applications)::int apps,(SELECT count(*) FROM portal_submissions)::int queue")).rows,before.rows);
 check("previous detached preview retains its facts",preview.body.selected.minGradeValue,scale-1);assert(outbound>0);
}finally{globalThis.fetch=realFetch;console.log(JSON.stringify({checks,passed:checks.length,actualProviderRequests:0}));await new Promise<void>(r=>server.close(()=>r()));await feedBus.shutdown();await pool.end();}
