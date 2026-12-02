import test from "node:test";
import assert from "node:assert/strict";
import { recordContractInvitationAcceptance } from "../src/lib/contractInvitationReceipt";
import { escapeBrandingHtml } from "../src/lib/contractBranding";

test("SMTP-accepted invitations record the delivery counter once", async () => {
  const calls: string[] = [];
  assert.equal(await recordContractInvitationAcceptance(async () => { calls.push("accepted"); return true; }, async () => { calls.push("counter"); }), true);
  assert.deepEqual(calls, ["accepted", "counter"]);
});
for (const result of [false, undefined, null, "true"]) test(`unconfirmed result ${String(result)} never advances invitation counters`, async () => {
  let marks = 0;
  assert.equal(await recordContractInvitationAcceptance(async () => result as boolean, async () => { marks++; }), false);
  assert.equal(marks, 0);
});
test("transport and receipt persistence errors are not converted to successful delivery", async () => {
  let marks = 0;
  await assert.rejects(recordContractInvitationAcceptance(async () => { throw Error("SMTP_UNKNOWN"); }, async () => { marks++; }), /SMTP_UNKNOWN/);
  assert.equal(marks, 0);
  await assert.rejects(recordContractInvitationAcceptance(async () => true, async () => { throw Error("RECEIPT_WRITE_FAILED"); }), /RECEIPT_WRITE_FAILED/);
});
test("agency OTP names remain text rather than injected HTML", () => {
  assert.equal(escapeBrandingHtml('<a href="https://example.invalid">TEST & name</a>'), '&lt;a href=&quot;https://example.invalid&quot;&gt;TEST &amp; name&lt;/a&gt;');
});
