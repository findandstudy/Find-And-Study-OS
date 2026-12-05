import test from "node:test";
import assert from "node:assert/strict";
import {documentAiPlan,consentedDocumentAiTargets,documentAiFallbackInputSchema,DocumentAiFailure,mayTryApprovedDocumentAiFallback} from "../src/lib/documentAiPolicy";
const now=Date.parse("2026-12-05T08:00:00Z");
const primary={provider:"anthropic" as const,connectionKey:"claude",model:"claude-sonnet-4-6"};
const approved={provider:"openai" as const,connectionKey:"openai",model:"gpt-4.1",scopes:["student_intake" as const],approvedBy:1,approvedAt:"2026-12-05T07:00:00Z"};
const input={primary,scope:"student_intake" as const,generation:"extractor:1:version:1",now};

test("no configuration or mere provider presence creates fallback authority",()=>{
 const plan=documentAiPlan({...input,policy:undefined});assert.deepEqual(plan.targets,[primary]);
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[{...approved,approvedBy:undefined}]}}));
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[{...approved,approvedAt:undefined}]}}));
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[{...approved,approved:true}]}}));
});
test("fallback is exact-flow approved and requires the displayed current consent hash",()=>{
 const plan=documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[approved]}});
 assert.deepEqual(plan.targets.map(target=>target.provider),["anthropic","openai"]);
 assert.deepEqual(consentedDocumentAiTargets(plan),[primary]);
 assert.equal(consentedDocumentAiTargets(plan,plan.hash).length,2);
 assert.throws(()=>consentedDocumentAiTargets(plan,"a".repeat(64)));
 const other=documentAiPlan({...input,scope:"embed",policy:{schemaVersion:1,fallbacks:[approved]}});
 assert.deepEqual(other.targets,[primary]);assert.notEqual(other.hash,plan.hash);
 for(const policy of [{schemaVersion:1,fallbacks:[]},{schemaVersion:1,fallbacks:[{...approved,model:"gpt-4.1-mini"}]}])assert.throws(()=>consentedDocumentAiTargets(documentAiPlan({...input,policy}),plan.hash));
 assert.throws(()=>consentedDocumentAiTargets(documentAiPlan({...input,generation:"version:2",policy:{schemaVersion:1,fallbacks:[approved]}}),plan.hash));
});
test("malformed, duplicate, future, mismatched and oversize approvals fail closed",()=>{
 for(const item of [{...approved,provider:"gemini"},{...approved,connectionKey:"https://attacker.invalid"},{...approved,model:"../model"},{...approved,scopes:[]},{...approved,scopes:["student_intake","student_intake"]},{...approved,scopes:["unknown"]},{...approved,approvedBy:0},{...approved,approvedAt:"2026-12-05T09:00:00Z"},{...approved,model:"x".repeat(121)}])assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[item]}}));
 assert.throws(()=>documentAiPlan({...input,now:NaN,policy:undefined}));
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:2,fallbacks:[]}}));
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[approved,approved]}}));
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[approved,{...approved,connectionKey:"openai:two"},{...approved,connectionKey:"openai:three"}]}}));
 assert.throws(()=>documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[{...primary,scopes:["student_intake"],approvedBy:1,approvedAt:approved.approvedAt}]}}));
 assert.equal(documentAiFallbackInputSchema.safeParse({...approved,approvedBy:undefined,approvedAt:undefined}).success,false,"clients cannot stamp approval receipts");
});
test("policy snapshots and returned target lists cannot be changed to grant another provider",()=>{
 const plan=documentAiPlan({...input,policy:{schemaVersion:1,fallbacks:[approved]}});const authorized=consentedDocumentAiTargets(plan,plan.hash);
 authorized[0].model="changed";authorized.push({provider:"gemini",connectionKey:"gemini",model:"test-model"});
 assert.equal(plan.targets.length,2);assert.equal(plan.targets[0].model,primary.model);
 assert.throws(()=>{(plan.targets as any).push(approved);});assert.throws(()=>{(plan.targets[0] as any).model="changed";});
});
test("only typed transient transport/timeout/408/429/5xx errors can try an approved fallback",()=>{
 for(const error of [new DocumentAiFailure("TRANSPORT"),new DocumentAiFailure("TIMEOUT"),new DocumentAiFailure("HTTP",408),new DocumentAiFailure("HTTP",429),new DocumentAiFailure("HTTP",500),new DocumentAiFailure("HTTP",503)])assert.equal(mayTryApprovedDocumentAiFallback(error),true);
 for(const error of [new Error("api-key-secret"),new DocumentAiFailure("HTTP",400),new DocumentAiFailure("HTTP",401),new DocumentAiFailure("HTTP",403),new DocumentAiFailure("HTTP",404),new DocumentAiFailure("HTTP",409),new DocumentAiFailure("POLICY"),new DocumentAiFailure("OUTPUT"),new DocumentAiFailure("CONNECTION"),new DocumentAiFailure("CANCELLED"),{code:"TRANSPORT"}])assert.equal(mayTryApprovedDocumentAiFallback(error),false);
 assert.equal(new DocumentAiFailure("HTTP",503).message,"AI_DOCUMENT_UNAVAILABLE");
});
