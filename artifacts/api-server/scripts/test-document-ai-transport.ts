import test from "node:test";
import assert from "node:assert/strict";
import {documentAiPlan,DocumentAiFailure,type DocumentAiTarget} from "../src/lib/documentAiPolicy";
import {runApprovedDocumentAi} from "../src/lib/documentAiTransport";
const primary={provider:"anthropic" as const,connectionKey:"claude",model:"test-claude"};
const backup={provider:"openai" as const,connectionKey:"openai",model:"test-openai",scopes:["student_intake" as const],approvedBy:1,approvedAt:"2026-12-01T00:00:00Z"};
const plan=documentAiPlan({primary,scope:"student_intake",generation:"fixture-v1",policy:{schemaVersion:1,fallbacks:[backup]}});
const blocks=[{type:"text",text:"Return the printed facts."},{type:"document",source:{type:"base64",media_type:"application/pdf",data:Buffer.from("%PDF-1.4 TEST synthetic document").toString("base64")}}];
const anthropic={stop_reason:"end_turn",content:[{type:"text",text:'{"gpa":"3.2/4"}'}],usage:{input_tokens:12,output_tokens:8}};
const openai={status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:'{"gpa":"3.2/4"}'}]}],usage:{input_tokens:12,output_tokens:8}};
const gemini={candidates:[{finishReason:"STOP",content:{parts:[{text:'{"gpa":"3.2/4"}'}]}}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:8}};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
function context(fetcher:typeof fetch){
 const authorized:DocumentAiTarget[]=[],loaded:DocumentAiTarget[]=[];
 return {authorized,loaded,input:{plan,consentHash:plan.hash,blocks,fetcher,
   authorizeAttempt:async(target:DocumentAiTarget,hash:string)=>{assert.equal(hash,plan.hash);authorized.push(target);},
   loadApiKey:async(target:DocumentAiTarget)=>{loaded.push(target);return "test-secret";}}};
}

test("three adapters use fixed HTTPS hosts, header secrets, bounded output and no file tools",async()=>{
 for(const provider of ["anthropic","openai","gemini"] as const){
  const target={provider,connectionKey:provider==="anthropic"?"claude":provider,model:"fixture-model"};
  const single=documentAiPlan({primary:target,scope:"student_intake",generation:"fixture",policy:undefined});
  let observed:any;
  const fixture=context((async(url,init)=>{observed={url,init,body:JSON.parse(String(init?.body))};return json(provider==="anthropic"?anthropic:provider==="openai"?openai:gemini);}) as typeof fetch);
  const result=await runApprovedDocumentAi({...fixture.input,plan:single,consentHash:single.hash,authorizeAttempt:async()=>{}});
  assert.equal(result.provider,provider);assert.equal(result.usedFallback,false);assert.equal(result.promptTokens,12);assert.equal(result.completionTokens,8);
  assert.equal(observed.init.redirect,"manual");assert.equal(new URL(observed.url).protocol,"https:");assert.equal(new URL(observed.url).search,"");
  assert.equal(observed.url.includes("test-secret"),false);assert.equal(JSON.stringify(observed.body).includes("test-secret"),false);
  assert.equal(observed.body.tools,undefined);assert.equal(observed.body.stream,undefined);
  if(provider==="openai"){assert.equal(observed.body.store,false);assert.equal(observed.body.input[0].content[1].type,"input_file");}
  if(provider==="gemini")assert.equal(observed.body.contents[0].parts[1].inlineData.mimeType,"application/pdf");
 }
});
test("approved transient fallback reauthorizes both before and after loading each key",async()=>{
 let calls=0;const fixture=context((async()=>++calls===1?json({error:"secret provider body"},503):json(openai)) as typeof fetch);
 const result=await runApprovedDocumentAi(fixture.input);assert.equal(calls,2);assert.equal(result.usedFallback,true);assert.equal(result.provider,"openai");
 assert.deepEqual(fixture.authorized.map(x=>x.provider),["anthropic","anthropic","openai","openai"]);
 assert.deepEqual(fixture.loaded.map(x=>x.provider),["anthropic","openai"]);
});
test("old client without current consent hash never uses a backup",async()=>{
 let calls=0;const fixture=context((async()=>{calls++;return json({error:"secret"},503);}) as typeof fetch);
 await assert.rejects(runApprovedDocumentAi({...fixture.input,consentHash:undefined}),error=>error instanceof DocumentAiFailure&&error.status===503);
 assert.equal(calls,1);
 await assert.rejects(runApprovedDocumentAi({...fixture.input,consentHash:"f".repeat(64)}),/AI_PROVIDER_POLICY_REFRESH_REQUIRED/);assert.equal(calls,1);
});
test("authentication, policy, provider refusal, malformed and truncated output never fail over",async()=>{
 const responses=[()=>json({error:"secret"},401),()=>json({error:"secret"},403),()=>json({error:"secret"},400),()=>new Response(null,{status:307,headers:{location:"http://127.0.0.1/secret"}}),()=>json({...anthropic,stop_reason:"max_tokens"}),()=>json({...anthropic,content:[{type:"tool_use",name:"unsafe"}]}),()=>new Response("secret invalid JSON",{headers:{"content-type":"application/json"}}),()=>new Response("secret html",{headers:{"content-type":"text/html"}})];
 for(const response of responses){let calls=0;const fixture=context((async()=>{calls++;return response();}) as typeof fetch);
  await assert.rejects(runApprovedDocumentAi(fixture.input),error=>error instanceof DocumentAiFailure&&error.message==="AI_DOCUMENT_UNAVAILABLE");assert.equal(calls,1);
 }
});
test("revoked authority or credentials stop before any second provider transmission",async()=>{
 let calls=0;const fixture=context((async()=>{calls++;return json({},503);}) as typeof fetch);
 await assert.rejects(runApprovedDocumentAi({...fixture.input,authorizeAttempt:async(target)=>{if(target.provider==="openai")throw new Error("REVOKED");}}),/REVOKED/);assert.equal(calls,1);
 calls=0;await assert.rejects(runApprovedDocumentAi({...fixture.input,loadApiKey:async()=>{throw new Error("CONFIG_DISABLED");}}),/CONFIG_DISABLED/);assert.equal(calls,0);
 for(const secret of ["","a\nb","x".repeat(4097)]){await assert.rejects(runApprovedDocumentAi({...fixture.input,loadApiKey:async()=>secret}),error=>error instanceof DocumentAiFailure&&error.code==="CONNECTION");assert.equal(calls,0);}
});
test("invalid bytes, MIME mismatch, oversize and remote references are rejected before credentials",async()=>{
 let sends=0;const fixture=context((async()=>{sends++;return json(anthropic);}) as typeof fetch);
 const invalid=[[],[{type:"image",source:{type:"url",url:"http://127.0.0.1/private"}}],[{type:"document",source:{type:"base64",media_type:"application/pdf",data:"VEVTVA=="}}],[{type:"image",source:blocks[1].source}],[{type:"text",text:"x".repeat(262_145)}],Array.from({length:6},()=>blocks[1]),[{...blocks[1],source:{...blocks[1].source,data:Buffer.alloc(5*1024*1024+1).toString("base64")}}]];
 for(const content of invalid)await assert.rejects(runApprovedDocumentAi({...fixture.input,blocks:content}),error=>error instanceof DocumentAiFailure&&error.code==="POLICY");
 assert.equal(sends,0);assert.equal(fixture.loaded.length,0);assert.equal(fixture.authorized.length,0);
});
test("oversized streamed response is cancelled and never invokes fallback",async()=>{
 let cancelled=false,calls=0;
 const fixture=context((async()=>{calls++;return new Response(new ReadableStream({pull(c){c.enqueue(new Uint8Array(262145));},cancel(){cancelled=true;}}),{headers:{"content-type":"application/json"}});}) as typeof fetch);
 await assert.rejects(runApprovedDocumentAi(fixture.input),error=>error instanceof DocumentAiFailure&&error.code==="OUTPUT");assert.equal(cancelled,true);assert.equal(calls,1);
});
test("caller cancellation cannot trigger a backup",async()=>{
 const controller=new AbortController();let calls=0;
 const fixture=context((async()=>{calls++;controller.abort();throw new Error("test-secret");}) as typeof fetch);
 await assert.rejects(runApprovedDocumentAi({...fixture.input,signal:controller.signal}),error=>error instanceof DocumentAiFailure&&error.code==="CANCELLED"&&error.message==="AI_DOCUMENT_UNAVAILABLE");assert.equal(calls,1);
});

test("an extended admissions read stays inside the total timeout without changing other reads", async context => {
 const timeouts:number[]=[];
 context.mock.method(AbortSignal,"timeout",(ms:number)=>{
  timeouts.push(ms);
  return new AbortController().signal;
 });
 const fixture = {
  plan, blocks, authorizeAttempt:async()=>{}, loadApiKey:async()=>"test-secret", fetcher:async()=>json(anthropic),
 };
 await runApprovedDocumentAi({...fixture,attemptTimeoutMs:90_000});
 await runApprovedDocumentAi(fixture);
 await assert.rejects(runApprovedDocumentAi({...fixture,attemptTimeoutMs:90_001}));
 assert.deepEqual(timeouts,[120_000,90_000,120_000,40_000]);
});

test("overlong block arrays are rejected before item validation or credential access",async()=>{
 let touched=false;
 const huge=new Array(100_000);Object.defineProperty(huge,0,{get(){touched=true;throw new Error("must not inspect item");}});
 const fixture=context((async()=>{throw new Error("must not send");}) as typeof fetch);
 await assert.rejects(runApprovedDocumentAi({...fixture.input,blocks:huge}),error=>error instanceof DocumentAiFailure&&error.code==="POLICY");
 assert.equal(touched,false);assert.equal(fixture.loaded.length,0);assert.equal(fixture.authorized.length,0);
});
