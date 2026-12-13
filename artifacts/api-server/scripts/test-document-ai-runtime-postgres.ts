import { Script } from "node:vm";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {writeFile} from "node:fs/promises";
import express from "express";
import {PDFDocument} from "pdf-lib";
import {eq,and} from "drizzle-orm";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,usersTable,studentsTable,documentsTable,integrationsTable,aiExtractorsTable,auditLogsTable,embedWidgetsTable}=await import("@workspace/db");
const {encryptConfig}=await import("../src/lib/encryption");
const {getSession,createSession}=await import("../src/lib/replitAuth");
const {resolveDocumentAiPlan,executeDocumentAi}=await import("../src/lib/documentAiRuntime");
const {default:extractorsRouter}=await import("../src/routes/ai-extractors");
const {default:intakeRouter}=await import("../src/routes/student-document-intake");
const {default:publicRouter}=await import("../src/routes/public-apply");
const {default:staffRouter}=await import("../src/routes/ai-extract");
const {default:embedRouter}=await import("../src/routes/embed");
const {feedBus}=await import("../src/lib/feedBus");
const {createEmbedLeadDocumentSessionToken}=await import("../src/lib/embedLeadDocumentSession");
const {getEmbedSigningSecret}=await import("../src/lib/embedSigningSecret");
const tag=randomUUID().replaceAll("-","");
const users=await db.insert(usersTable).values(["super_admin","staff","student","agent","agent_staff"].map((role,i)=>({role,isActive:true,email:`TEST-provider-${tag}-${i}@findandstudy.com`,firstName:"TEST",lastName:"PROVIDER"}))).returning();
const sessions=await Promise.all(users.map(user=>createSession({user:user as any,access_token:"TEST ONLY"},user.id)));
const delegated=await createSession({user:users[0] as any,access_token:"TEST ONLY",originalSid:sessions[1],issued_at:(await getSession(sessions[1]))!.issued_at});
const keys={anthropic:`claude:test-${tag}`,openai:`openai:test-${tag}`,gemini:`gemini:test-${tag}`};
for(const provider of ["anthropic","openai","gemini"] as const)await db.insert(integrationsTable).values({key:keys[provider],name:"TEST PROVIDER",category:"ai",isEnabled:true,config:encryptConfig({apiKey:`TEST SECRET ${provider}`,model:`fixture-${provider}`})});
const [student]=await db.insert(studentsTable).values({userId:users[2].id,firstName:"EXISTING",lastName:"PROFILE",highSchool:"KEEP",gpa:"3 / 4"}).returning();
const pdf=await PDFDocument.create();pdf.addPage([300,200]).drawText("TEST ONLY - no real student data");
const bytes=Buffer.from(await pdf.save()).toString("base64");
const [doc]=await db.insert(documentsTable).values({studentId:student.id,name:"TEST.pdf",type:"diploma",mimeType:"application/pdf",fileData:bytes,status:"pending"}).returning();
const before=await db.select().from(studentsTable).where(eq(studentsTable.id,student.id));
const [extractor]=await db.insert(aiExtractorsTable).values({name:"TEST PROVIDER",slug:`test-provider-${tag}`,provider:"anthropic",model:"fixture-anthropic",fields:[{key:"firstName",label:"First name",type:"string"}],rules:{globalRules:["Read facts only"]},scopes:["student_intake"],isActive:true,isDefault:true,createdBy:users[0].id}).returning();
const app=express();app.set("trust proxy","loopback");app.use(express.json());app.use((req,_res,next)=>{const i=Number(req.headers["x-fixture-user"]??0);req.user=users[i] as any;req.cookies={sid:req.headers["x-fixture-delegated"]?delegated:sessions[i]};req.apiTokenAuth=req.headers["x-fixture-token"]==="1";next();});app.use("/api",extractorsRouter);app.use("/api",intakeRouter);app.use("/api",publicRouter);app.use("/api",staffRouter);app.use("/api",embedRouter);
app.use((_error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(500).json({error:"FIXTURE_FAILURE"}));
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const base=`http://127.0.0.1:${(server.address() as any).port}`,originalFetch=globalThis.fetch,checks:{name:string;pass:boolean}[]=[];
const check=(name:string,actual:unknown,expected:unknown)=>{assert.deepStrictEqual(actual,expected,name);checks.push({name,pass:true});};
let sends:string[]=[],mode:"success"|"transient"|"auth"|"revoke"="success";
globalThis.fetch=(async(url,init)=>{
 const target=new URL(String(url));if(target.origin===base)return originalFetch(url,init);
 assert.equal(target.protocol,"https:");assert.ok(["api.anthropic.com","api.openai.com","generativelanguage.googleapis.com"].includes(target.hostname),"unexpected outbound host");
 sends.push(target.hostname);
 if(target.hostname==="generativelanguage.googleapis.com"&&mode==="gemini-transient")return new Response("TEST ONLY",{status:503});
 if(target.hostname==="api.anthropic.com"&&mode!=="success"&&mode!=="gemini-transient"){
  if(mode==="revoke")await db.update(aiExtractorsTable).set({rules:{...extractor.rules,documentAiConnectionKey:keys.anthropic,documentAiFallbacks:{schemaVersion:1,fallbacks:[]}} as any}).where(eq(aiExtractorsTable.id,extractor.id));
  return new Response("TEST REDACTED ERROR",{status:mode==="auth"?401:503});
 }
 const text=JSON.stringify({firstName:"TEST",gpaRaw:"3.2 / 4"});
 const body=target.hostname==="api.anthropic.com"?{stop_reason:"end_turn",content:[{type:"text",text}],usage:{input_tokens:1,output_tokens:1}}
  :target.hostname==="api.openai.com"?{status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text}]}],usage:{input_tokens:1,output_tokens:1}}
  :{candidates:[{finishReason:"STOP",content:{parts:[{text}]}}]};
 return new Response(JSON.stringify(body),{headers:{"content-type":"application/json"}});
}) as typeof fetch;
// Independent synthetic clients retain real route limits without deleting rate-limit state.
const fixtureIp=`198.18.${parseInt(tag.slice(0,2),16)}.${parseInt(tag.slice(2,4),16)}`;
async function call(path:string,method="GET",body?:unknown,user=0,headers:Record<string,string>={}){const r=await fetch(base+"/api"+path,{method,headers:{"content-type":"application/json","x-fixture-user":String(user),"x-forwarded-for":fixtureIp,"x-application-session":tag,...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,body:await r.json() as any};}
const read=async()=>(await call(`/ai-extractors/${extractor.id}`)).body.extractor;
const backup={provider:"openai",connectionKey:keys.openai,model:"fixture-openai",scopes:["student_intake"]};
const command=(row:any)=>({expectedVersion:row.providerPolicyVersion,confirm:true,connectionKey:keys.anthropic,fallbacks:[backup]});
try{
 let current=await read();check("read-exposes-content-bound-version",current.providerPolicyVersion.length,64);
 check("confirmation-required",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",{...command(current),confirm:false})).status,400);
 check("staff-cannot-approve-providers",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(current),1)).status,403);
 check("delegated-admin-cannot-approve",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(current),0,{"x-fixture-delegated":"1"})).status,403);
 check("token-cannot-approve",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(current),0,{"x-fixture-token":"1"})).status,403);
 check("client-cannot-stamp-approval",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",{...command(current),fallbacks:[{...backup,approvedBy:users[1].id}]})).status,400);
 const approved=await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(current));check("normal-admin-approves-policy",approved.status,200);
 check("approval-uses-server-actor",approved.body.extractor.rules.documentAiFallbacks.fallbacks[0].approvedBy,users[0].id);check("approval-does-not-send-documents",sends.length,0);
 check("stale-policy-refused",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(current))).status,409);
 check("generic-update-cannot-forge-approval",(await call(`/ai-extractors/${extractor.id}`,"PUT",{rules:{documentAiFallbacks:{schemaVersion:1,fallbacks:[]}}})).status,400);
 const keep=await read();await call(`/ai-extractors/${extractor.id}`,"PUT",{rules:{globalRules:["Changed prompt"]}});current=await read();
 check("ordinary-rule-edit-keeps-provider-approval",current.rules.documentAiFallbacks,keep.rules.documentAiFallbacks);
 check("ordinary-rule-edit-invalidates-preview",current.providerPolicyVersion!==keep.providerPolicyVersion,true);
 const parallel=await Promise.all(Array.from({length:4},()=>call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(current))));check("concurrent-policy-command-single-winner",parallel.filter(x=>x.status===200).length,1);check("concurrent-policy-command-stale-losers",parallel.filter(x=>x.status===409).length,3);
 const policy=await call("/students/me/document-intake/provider-policy","GET",undefined,2);check("student-sees-approved-provider-order",policy.body.providers.map((x:any)=>x.provider),["anthropic","openai"]);
 check("student-policy-never-exposes-keys",JSON.stringify(policy.body).includes("TEST SECRET"),false);
 check("closed-global-gate-rejects-intake",(await call("/students/me/document-intake/preview","POST",{documentIds:[doc.id],mode:"ai",consent:true,providerPolicyHash:policy.body.hash},2)).status,503);check("closed-gate-zero-transmissions",sends.length,0);
 // Only this disposable process enables the gate; every network request is intercepted above.
 process.env.ALLOW_LIVE_INTEGRATIONS="true";mode="transient";
 const preview=await call("/students/me/document-intake/preview","POST",{documentIds:[doc.id],mode:"ai",consent:true,providerPolicyHash:policy.body.hash},2);
 check("student-intake-approved-fallback-preview",preview.status,200);check("student-intake-readable-field",preview.body.fields?.firstName,"TEST");check("exact-provider-order",sends,["api.anthropic.com","api.openai.com"]);
 check("preview-never-writes-profile",await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)),before);
 let resolved=await resolveDocumentAiPlan({scope:"student_intake"});const content=[{type:"document",source:{type:"base64",media_type:"application/pdf",data:bytes}}];
 sends=[];await assert.rejects(executeDocumentAi({scope:"student_intake",plan:resolved.plan,blocks:content,authorize:async()=>{}}));check("old-clients-primary-only",sends,["api.anthropic.com"]);
 sends=[];mode="auth";await assert.rejects(executeDocumentAi({scope:"student_intake",plan:resolved.plan,consentHash:resolved.plan.hash,blocks:content,authorize:async()=>{}}));check("provider-401-never-falls-back",sends,["api.anthropic.com"]);
 sends=[];mode="revoke";await assert.rejects(executeDocumentAi({scope:"student_intake",plan:resolved.plan,consentHash:resolved.plan.hash,blocks:content,authorize:async()=>{}}));check("revocation-between-attempts-stops-backup",sends,["api.anthropic.com"]);
 sends=[];resolved=await resolveDocumentAiPlan({scope:"student_intake"});await db.update(integrationsTable).set({isEnabled:false}).where(eq(integrationsTable.key,keys.anthropic));await assert.rejects(executeDocumentAi({scope:"student_intake",plan:resolved.plan,blocks:content,authorize:async()=>{}}));check("disabled-connection-never-sends",sends,[]);await db.update(integrationsTable).set({isEnabled:true}).where(eq(integrationsTable.key,keys.anthropic));
 mode="success";
 for(const provider of ["anthropic","openai","gemini"] as const){
  const [testExtractor]=await db.insert(aiExtractorsTable).values({name:"TEST adapter",slug:`test-${provider}-${tag}`,provider,model:`fixture-${provider}`,fields:[{key:"firstName",label:"First name",type:"string"}],rules:{documentAiConnectionKey:keys[provider]} as any,scopes:[],isActive:false}).returning();
  sends=[];const run=await call(`/ai-extractors/${testExtractor.id}/test`,"POST",{documents:[{type:"pdf",data:bytes,mediaType:"application/pdf",label:"TEST.pdf"}]});check(`admin-test-${provider}-works-without-activation`,run.status,200);check(`admin-test-${provider}-parses-facts`,run.body.extracted?.firstName,"TEST");check(`admin-test-${provider}-single-attempt`,sends.length,1);
 }
 const [portal]=await db.insert(aiExtractorsTable).values({name:"TEST portals",slug:`test-portals-${tag}`,provider:"gemini",model:"fixture-gemini",fields:[{key:"firstName",label:"First name",type:"string"}],rules:{documentAiConnectionKey:keys.gemini} as any,scopes:["public_apply","staff","agent","embed"],isActive:true,isDefault:true}).returning();
 const documents=[{type:"pdf",data:bytes,mediaType:"application/pdf",label:"TEST.pdf"}];
 sends=[];check("staff-overlong-array-rejected-before-provider",(await call("/ai/extract-document","POST",{documents:Array(1000).fill(null)})).status,400);check("staff-overlong-array-zero-calls",sends.length,0);
 const manyAdmin=await call(`/ai-extractors/${extractor.id}/test`,"POST",{documents:Array(1000).fill(null)});check("admin-overlong-array-rejected-before-provider",manyAdmin.status,400);check("admin-overlong-array-zero-calls",sends.length,0);
 check("public-gemini-draft-runtime",(await call("/public/ai/extract-document","POST",{documents})).status,200);
 const staff=await call("/ai/extract-document","POST",{documents});check("staff-gemini-draft-runtime",staff.status,200);check("staff-draft-no-profile-write",staff.body.profileUpdated,false);
 const [widget]=await db.insert(embedWidgetsTable).values({name:"TEST ONLY",slug:`test-${tag}`,aiConnectionKey:keys.anthropic,aiExtractorId:portal.id,isActive:true}).returning();
 const token=createEmbedLeadDocumentSessionToken(getEmbedSigningSecret(),widget.slug,1);
 sends=[];check("embed-missing-session-rejected",(await call("/public/ai/extract-document","POST",{documents,scope:"embed",widgetSlug:widget.slug})).status,403);check("embed-denied-before-transmission",sends.length,0);
 check("embed-exact-connection-runtime",(await call("/public/ai/extract-document","POST",{documents,scope:"embed",widgetSlug:widget.slug},0,{"x-application-session":token})).status,200);
 check("embed-chatbot-connection-preserved",(await db.select().from(embedWidgetsTable).where(eq(embedWidgetsTable.id,widget.id)))[0].aiConnectionKey,keys.anthropic);
 await db.update(embedWidgetsTable).set({aiConnectionKey:`gemini:missing-${tag}`}).where(eq(embedWidgetsTable.id,widget.id));sends=[];
 check("missing-widget-connection-never-silently-defaults",(await call("/public/ai/extract-document","POST",{documents,scope:"embed",widgetSlug:widget.slug},0,{"x-application-session":token})).status,500);check("missing-widget-connection-zero-calls",sends.length,0);
 // New disclosures bind explicit consent to the actual actor/widget/session and current plan.
 await db.update(embedWidgetsTable).set({aiConnectionKey:keys.anthropic}).where(eq(embedWidgetsTable.id,widget.id));
 const portalVersion=(await call(`/ai-extractors/${portal.id}`)).body.extractor.providerPolicyVersion;
 check("disclosure-backup-explicitly-approved",(await call(`/ai-extractors/${portal.id}/document-ai-policy`,"PUT",{expectedVersion:portalVersion,confirm:true,connectionKey:keys.gemini,fallbacks:[{provider:"anthropic",connectionKey:keys.anthropic,model:"fixture-anthropic",scopes:["staff","agent","public_apply","embed"]}]})).status,200);
 sends=[];
 const staffPolicy=await call("/ai/document-provider-policy","GET",undefined,1);
 check("staff-disclosure-actual-scope",staffPolicy.body.providers.map((p:any)=>p.provider),["gemini","anthropic"]);
 check("metadata-never-returns-connections",JSON.stringify(staffPolicy.body).includes(keys.gemini),false);
 check("metadata-never-calls-provider",sends.length,0);
 check("student-cannot-read-staff-provider-policy",(await call("/ai/document-provider-policy","GET",undefined,2)).status,403);
 check("agent-staff-without-document-permission-cannot-read-policy",(await call("/ai/document-provider-policy","GET",undefined,4)).status,403);
 const consent={providerConsent:true,providerPolicyHash:staffPolicy.body.hash};
 check("missing-explicit-consent-refused",(await call("/ai/extract-document","POST",{documents,providerPolicyHash:staffPolicy.body.hash},1)).status,400);
 check("false-consent-refused",(await call("/ai/extract-document","POST",{documents,...consent,providerConsent:false},1)).status,400);
 check("stale-disclosure-refused",(await call("/ai/extract-document","POST",{documents,...consent,providerPolicyHash:"0".repeat(64)},1)).status,409);
 check("another-actor-cannot-reuse-disclosure",(await call("/ai/extract-document","POST",{documents,...consent},0)).status,409);
 check("consent-rejection-zero-transmissions",sends.length,0);
 mode="gemini-transient";
 const staffFallback=await call("/ai/extract-document","POST",{documents,...consent,scope:"agent"},1);
 check("staff-disclosed-fallback-works",staffFallback.status,200);check("staff-disclosed-provider-order",sends,["generativelanguage.googleapis.com","api.anthropic.com"]);
 sends=[];
 const agentPolicy=await call("/ai/document-provider-policy","GET",undefined,3);
 check("agent-context-separate-from-staff",agentPolicy.body.hash!==staffPolicy.body.hash,true);
 check("agent-disclosed-fallback-works",(await call("/ai/extract-document","POST",{documents,providerConsent:true,providerPolicyHash:agentPolicy.body.hash},3)).status,200);
 check("agent-disclosed-provider-order",sends,["generativelanguage.googleapis.com","api.anthropic.com"]);
 const publicHeaders={"x-application-session":`disclosure-${tag}`};
 const publicPolicy=await call("/public/ai/document-provider-policy","GET",undefined,0,publicHeaders);
 check("public-provider-order",publicPolicy.body.providers.map((p:any)=>p.provider),["gemini","anthropic"]);
 check("public-metadata-requires-session",(await call("/public/ai/document-provider-policy","GET",undefined,0,{"x-application-session":""})).status,403);
 check("public-scope-spoof-refused",(await call("/public/ai/document-provider-policy?scope=staff")).status,400);
 sends=[];
 check("public-disclosed-fallback-works",(await call("/public/ai/extract-document","POST",{documents,providerConsent:true,providerPolicyHash:publicPolicy.body.hash},0,publicHeaders)).status,200);
 check("public-disclosed-provider-order",sends,["generativelanguage.googleapis.com","api.anthropic.com"]);
 sends=[];
 check("public-different-session-refused",(await call("/public/ai/extract-document","POST",{documents,providerConsent:true,providerPolicyHash:publicPolicy.body.hash},0,{"x-application-session":`other-${tag}`})).status,409);
 check("public-replay-no-transmission",sends.length,0);
 const widgetHeaders={"x-application-session":token};
 const embedPolicy=await call(`/public/ai/document-provider-policy?scope=embed&widgetSlug=${widget.slug}`,"GET",undefined,0,widgetHeaders);
 check("embed-metadata-valid-session",embedPolicy.status,200);
 check("embed-metadata-invalid-session",(await call(`/public/ai/document-provider-policy?scope=embed&widgetSlug=${widget.slug}`)).status,403);
 check("anonymous-legacy-embed-has-no-disclosure",(await call("/public/ai/document-provider-policy?scope=embed")).status,403);
 sends=[];
 // The earlier legacy embed attempts use a separate per-session quota below.
 check("embed-disclosed-fallback-works",(await call("/public/ai/extract-document","POST",{documents,scope:"embed",widgetSlug:widget.slug,providerConsent:true,providerPolicyHash:embedPolicy.body.hash},0,widgetHeaders)).status,200);
 check("embed-disclosed-provider-order",sends,["generativelanguage.googleapis.com","api.anthropic.com"]);
 mode="success";
 const widgetResponse=await fetch(base+`/api/public/embed/${widget.slug}/widget`);
 check("generated-widget-html",widgetResponse.status,200);
 const widgetHtml=await widgetResponse.text();
 const widgetScript=widgetHtml.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1];
 assert.ok(widgetScript);new Script(widgetScript);check("generated-widget-javascript-compiles",true,true);
 await writeFile("/tmp/document-disclosure-widget.html",widgetHtml);
 await db.update(embedWidgetsTable).set({mode:"application_only"}).where(eq(embedWidgetsTable.id,widget.id));
 const inlineResponse=await fetch(base+`/api/public/embed/${widget.slug}/widget`);
 check("generated-inline-widget-html",inlineResponse.status,200);
 await writeFile("/tmp/document-disclosure-widget-inline.html",await inlineResponse.text());

 const beforeFault=await read(),fn="test_provider_audit_"+tag;
 await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='approve_document_ai_policy' AND NEW.resource_id=${extractor.id} THEN RAISE EXCEPTION 'TEST POLICY AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
 try{check("policy-audit-fault-fails-closed",(await call(`/ai-extractors/${extractor.id}/document-ai-policy`,"PUT",command(beforeFault))).status,503);check("policy-audit-fault-rolls-back-all-settings",await read(),beforeFault);}
 finally{await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`);}
 check("all-profile-fields-preserved",await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)),before);
 check("stored-document-preserved",(await db.select().from(documentsTable).where(eq(documentsTable.id,doc.id)))[0],doc);
 const receipts=await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.action,"approve_document_ai_policy"),eq(auditLogsTable.resourceId,extractor.id)));check("approval-audit-count",receipts.length,2);
 await writeFile("/tmp/document-ai-runtime-tests.json",JSON.stringify({passed:checks.length,realProviderCalls:0,checks},null,2));console.log(JSON.stringify({passed:checks.length,realProviderCalls:0}));
}finally{globalThis.fetch=originalFetch;process.env.ALLOW_LIVE_INTEGRATIONS="false";await new Promise<void>(resolve=>server.close(()=>resolve()));await feedBus.shutdown();await pool.end();}
