import assert from "node:assert/strict";
import test from "node:test";
import { documentAiPlan } from "../src/lib/documentAiPolicy";
import { documentAiDisclosure, documentAiDisclosureConsent } from "../src/lib/documentAiDisclosure";

const plan=documentAiPlan({primary:{provider:"anthropic",connectionKey:"claude:private",model:"fixture-primary"},scope:"staff",generation:"fixture-v1",policy:{schemaVersion:1,fallbacks:[{provider:"openai",connectionKey:"openai:private",model:"fixture-backup",scopes:["staff"],approvedBy:1,approvedAt:"2026-01-01T00:00:00Z"}]}});
test("disclosure is ordered metadata and never contains connection keys or approval actors",()=>{
  const disclosure=documentAiDisclosure(plan,"actor:1:staff");
  assert.deepEqual(disclosure.providers,[{provider:"anthropic",model:"fixture-primary"},{provider:"openai",model:"fixture-backup"}]);
  assert.equal(disclosure.hash.length,64);
  assert.equal(JSON.stringify(disclosure).includes("private"),false);
  assert.equal(JSON.stringify(disclosure).includes("approvedBy"),false);
});
test("legacy clients cannot implicitly authorize a backup",()=>{
  assert.equal(documentAiDisclosureConsent(plan,"actor:1:staff",{}),undefined);
});
test("only explicit matching approval can authorize the displayed plan",()=>{
  const hash=documentAiDisclosure(plan,"actor:1:staff").hash;
  assert.equal(documentAiDisclosureConsent(plan,"actor:1:staff",{providerPolicyHash:hash,providerConsent:true}),plan.hash);
  for(const input of [{providerPolicyHash:hash},{providerPolicyHash:hash,providerConsent:false},{providerPolicyHash:hash,providerConsent:"true"},{providerConsent:true},{providerPolicyHash:{hash},providerConsent:true}])
    assert.throws(()=>documentAiDisclosureConsent(plan,"actor:1:staff",input),/CONSENT_REQUIRED/);
});
test("actor, role, widget/session and policy changes invalidate approval",()=>{
  for(const context of ["actor:2:staff","actor:1:agent","widget:1:session-a","widget:1:session-b","widget:2:session-a"]){
    assert.throws(()=>documentAiDisclosureConsent(plan,context,{providerPolicyHash:documentAiDisclosure(plan,"actor:1:staff").hash,providerConsent:true}),/REFRESH_REQUIRED/);
  }
  const changed=documentAiPlan({primary:plan.targets[0],scope:"staff",generation:"fixture-v2",policy:undefined});
  assert.throws(()=>documentAiDisclosureConsent(changed,"actor:1:staff",{providerPolicyHash:documentAiDisclosure(plan,"actor:1:staff").hash,providerConsent:true}),/REFRESH_REQUIRED/);
});
