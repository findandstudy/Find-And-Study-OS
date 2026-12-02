import test, { after } from "node:test";
import assert from "node:assert/strict";
import { smtpConnectionErrorCode, smtpConnectionTestAllowed } from "../src/lib/smtpConnectionPolicy";
import { emailDeliveryAllowed } from "../src/lib/emailDeliveryPolicy";
import { smtpDiagnosticCode, smtpDiagnosticMessage } from "../../edcons/src/lib/smtpDiagnostics";

const saved = { ...process.env };
process.env.DATABASE_URL = "postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local";
const { verifyEmailSenderConnection } = await import("../src/lib/notifications/emailSenderAccounts");
after(() => { for (const key of ["DATABASE_URL", "NODE_ENV", "ALLOW_LIVE_INTEGRATIONS", "EMAIL_DELIVERY_DISABLED", "SMTP_CONNECTION_TEST_ENABLED"]) {
  if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
} });
const config = { host: "smtp.example.test", port: 587, username: "fixture@example.test", password: "synthetic-secret" };

test("scoped production probe does not enable mail sending, test environments, or malformed flags", () => {
  const env = { NODE_ENV: "production", ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", SMTP_CONNECTION_TEST_ENABLED: "true" };
  assert.equal(smtpConnectionTestAllowed(env), true);
  assert.equal(emailDeliveryAllowed(env), false);
  for (const flag of ["TRUE", " true ", "", "false", "invalid"])
    assert.equal(smtpConnectionTestAllowed({ ...env, SMTP_CONNECTION_TEST_ENABLED: flag }), false);
  assert.equal(smtpConnectionTestAllowed({ ...env, NODE_ENV: "test" }), false);
  assert.equal(smtpConnectionTestAllowed({ ...env, NODE_ENV: "development" }), false);
});

test("connection-only probe closes transport while delivery and approval remain disabled", async () => {
  Object.assign(process.env, { NODE_ENV: "production", ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", SMTP_CONNECTION_TEST_ENABLED: "true" });
  let creates = 0, verifies = 0, closes = 0;
  const create = async () => { creates++; return { async verify() { verifies++; }, close() { closes++; } }; };
  await verifyEmailSenderConnection(8001, config, create, 1000, "connection-test");
  assert.deepEqual([creates, verifies, closes], [1, 1, 1]);
  assert.equal(emailDeliveryAllowed(), false);
  await assert.rejects(verifyEmailSenderConnection(8002, config, create), /EMAIL_VERIFICATION_DISABLED/);
  assert.equal(creates, 1);
  await assert.rejects(verifyEmailSenderConnection(8001, config, create, 1000, "connection-test"), /RATE_LIMITED/);
});

test("provider errors become allowlisted diagnostics and never expose credentials", async () => {
  const secret = "synthetic-password-never-return";
  await assert.rejects(verifyEmailSenderConnection(8003, config, async () => ({ async verify() {
    throw Object.assign(new Error(secret), { code: "EAUTH" });
  }, close() {} }), 1000, "connection-test"), { message: "SMTP_AUTH_FAILED" });
  assert.equal(smtpConnectionErrorCode({ code: "ERR_TLS_CERT_ALTNAME_INVALID", message: secret }), "SMTP_TLS_FAILED");
  assert.equal(smtpConnectionErrorCode({ code: "ENOTFOUND", message: secret }), "SMTP_DNS_FAILED");
  assert.equal(smtpConnectionErrorCode({ code: "ETIMEDOUT", message: secret }), "SMTP_CONNECTION_TIMEOUT");
  assert.equal(smtpConnectionErrorCode({ message: "unsafe_smtp_destination" }), "SMTP_DESTINATION_BLOCKED");
  assert.equal(smtpDiagnosticCode({ data: { error: secret } }), "SMTP_CONNECTION_FAILED");
  assert.ok(!smtpDiagnosticMessage(secret, key => key).includes(secret));
});
