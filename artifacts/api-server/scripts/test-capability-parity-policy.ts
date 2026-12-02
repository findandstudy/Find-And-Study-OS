import assert from "node:assert/strict";
import test from "node:test";
import { signedContractRollout, contractIdFromQueueKey } from "../src/lib/signedContractRolloutPolicy";
import { resolveSessionIssuedAt, isAbsoluteSessionExpired } from "../src/lib/sessionLifetime";
import { agencyEmailProofExpired, agencyEmailProofRequired } from "../../edcons/src/lib/agencyEmailVerification";
import { issueAgentApplicationEmailProof, readAgentApplicationEmailProof, agentApplicationUploadPrefix } from "../src/lib/agentApplicationTokens";
const date = new Date("2026-12-02T12:00:00.000Z");
const row = { id: 41, signerEmail: "test@findandstudy.com", signedAt: date, deliveryRequestedAt: date };
const env = { NODE_ENV: "production", EMAIL_DELIVERY_DISABLED: "false", ALLOW_LIVE_INTEGRATIONS: "true", SIGNED_CONTRACT_DELIVERY_MODE: "send", SIGNED_CONTRACT_SMTP_ENABLED: "true", SIGNED_CONTRACT_SMTP_SCOPE: "canary", SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID: "41", SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT: row.signerEmail };
test("existing behavior is preserved while explicit off/malformed configuration denies", () => {
  assert.equal(signedContractRollout(row, {}),"send");
  for(const value of ["off","SEND","","invalid"]) assert.equal(signedContractRollout(row,{...env,SIGNED_CONTRACT_DELIVERY_MODE:value}),"off");
});
test("prepare cannot grant send even while ordinary delivery is closed", () => {
  assert.equal(signedContractRollout(row,{...env,SIGNED_CONTRACT_DELIVERY_MODE:"prepare",EMAIL_DELIVERY_DISABLED:"true"}),"prepare");
  for(const change of [{NODE_ENV:"test"},{EMAIL_DELIVERY_DISABLED:"true"},{ALLOW_LIVE_INTEGRATIONS:"false"},{SIGNED_CONTRACT_SMTP_ENABLED:"false"},{SIGNED_CONTRACT_SMTP_SCOPE:"all"}])
    assert.equal(signedContractRollout(row,{...env,...change}),"off");
});
test("canary selects exactly one contract and one mailbox", () => {
  assert.equal(signedContractRollout(row,env),"send");
  for(const change of [{SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID:"42"},{SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID:"041"},{SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID:"2147483648"},{SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT:"other@findandstudy.com"},{SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT:"a@findandstudy.com,b@findandstudy.com"}])
    assert.equal(signedContractRollout(row,{...env,...change}),"off");
});
test("future rollout requires both signature and durable intent after a canonical cutoff", () => {
  const future={...env,SIGNED_CONTRACT_SMTP_SCOPE:"future",SIGNED_CONTRACT_SMTP_FUTURE_FROM:"2026-12-02T12:00:00.000Z"};
  assert.equal(signedContractRollout(row,future),"send");
  assert.equal(signedContractRollout({...row,signedAt:new Date(date.getTime()-1)},future),"off");
  assert.equal(signedContractRollout({...row,deliveryRequestedAt:new Date(date.getTime()-1)},future),"off");
  assert.equal(signedContractRollout({...row,deliveryRequestedAt:null},future),"off");
  for(const value of ["", "2026-02-30T12:00:00.000Z", "2026-12-02", "2026-12-02T12:00:00+03:00"])
    assert.equal(signedContractRollout(row,{...future,SIGNED_CONTRACT_SMTP_FUTURE_FROM:value}),"off");
});
test("queue identities reject variants rather than broad prefix matching", () => {
  assert.equal(contractIdFromQueueKey("signed-contract:41:signer:v1"),41);
  for(const key of [null,"signed-contract:041:signer:v1","signed-contract:41:admin:v1","signed-contract:41:signer:v1:extra"])
    assert.equal(contractIdFromQueueKey(key),null);
});
test("proof expiry is inclusive and backend proof rejection is distinct from unrelated errors", () => {
  assert.equal(agencyEmailProofExpired(100,99),false);assert.equal(agencyEmailProofExpired(100,100),true);
  assert.equal(agencyEmailProofExpired(null,99),true);assert.equal(agencyEmailProofExpired(NaN,99),true);
  assert.equal(agencyEmailProofRequired({data:{code:"EMAIL_VERIFICATION_REQUIRED"}}),true);
  assert.equal(agencyEmailProofRequired({data:{error:"FORBIDDEN"}}),false);
});
test("real signed email proof expires and re-verification retains the same document namespace", () => {
  const clock = Date.now, now = clock(), email = "parity-test@findandstudy.com";
  const previousSecret = process.env.AGENT_APPLICATION_TOKEN_SECRET;
  try {
    process.env.AGENT_APPLICATION_TOKEN_SECRET = "isolated-parity-fixture-secret";
    Date.now = () => now;
    const token = issueAgentApplicationEmailProof(email), before = agentApplicationUploadPrefix(email);
    assert.equal(readAgentApplicationEmailProof(token)?.expiresAt, now + 30 * 60_000);
    Date.now = () => now + 30 * 60_000;
    assert.equal(readAgentApplicationEmailProof(token), null);
    assert.equal(readAgentApplicationEmailProof(token + "tamper"), null);
    const renewed = issueAgentApplicationEmailProof(email);
    assert.equal(readAgentApplicationEmailProof(renewed)?.email, email);
    assert.equal(agentApplicationUploadPrefix(email), before);
    assert.notEqual(agentApplicationUploadPrefix("other@findandstudy.com"), before);
  } finally {
    Date.now = clock;
    if (previousSecret === undefined) delete process.env.AGENT_APPLICATION_TOKEN_SECRET;
    else process.env.AGENT_APPLICATION_TOKEN_SECRET = previousSecret;
  }
});
test("Apply session timestamps cannot restart or lengthen the staging 24 hour bound", () => {
  const now=Date.now(),old=now-25*3600_000;
  assert.equal(resolveSessionIssuedAt(undefined,now,old),old);
  assert.equal(resolveSessionIssuedAt(now,now,old),old);
  assert.equal(isAbsoluteSessionExpired(resolveSessionIssuedAt(undefined,now,old),now),true);
  assert.equal(resolveSessionIssuedAt(now-100,now,now+1),now-100);
});
