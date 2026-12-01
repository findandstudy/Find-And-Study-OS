import test from "node:test";
import assert from "node:assert/strict";
import { effectiveCommissionStaff, withoutUnassignedAgentCommission } from "../src/lib/commissionFormPolicy";

test("explicit commission staff wins; missing application staff falls back to student", () => {
  assert.equal(effectiveCommissionStaff(7, 8, 9), 7);
  assert.equal(effectiveCommissionStaff(null, 8, 9), 8);
  assert.equal(effectiveCommissionStaff(null, null, 9), 9);
  assert.equal(effectiveCommissionStaff(null, undefined, null), null);
});
test("direct student has no agent/subagent obligation despite stale rates or amounts", () => {
  const input = { agentId: null, agentCommissionRate: 70, agentCommissionAmount: 182, subAgentId: 4, subAgentCommissionAmount: 30, agentPaid: 0, subAgentPaid: 0 };
  const result = withoutUnassignedAgentCommission(input);
  assert.equal(result.agentCommissionAmount, 0);
  assert.equal(result.agentCommissionRate, 0);
  assert.equal(result.subAgentCommissionAmount, 0);
  assert.equal(result.subAgentId, null);
  assert.equal(260 - result.agentCommissionAmount - 50, 210);
  assert.equal(input.agentCommissionAmount, 182, "projection must not mutate input");
});
test("existing agent agreement is preserved", () => {
  const input = {agentId: 4, agentCommissionRate: 70, agentCommissionAmount: 182, agentPaid: 100};
  assert.equal(withoutUnassignedAgentCommission(input), input);
});
test("detaching cannot erase an actual historical payout", () => {
  assert.throws(() => withoutUnassignedAgentCommission({agentId:null, agentPaid:20}), /Historical agent payments/);
  assert.throws(() => withoutUnassignedAgentCommission({agentId:null, subAgentPaid:20}), /Historical agent payments/);
});
