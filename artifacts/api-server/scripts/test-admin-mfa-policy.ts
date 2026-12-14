import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adminMfaPilotAvailable, adminMfaRequired, adminMfaStagingAvailable, authenticatorUri, createAuthenticatorKey, createRecoveryCodes,
  isAdminMfaPilot, matchAuthenticatorCode, recoveryCodeHash,
} from "../src/lib/adminMfaPolicy";

const staging = {
  ADMIN_MFA_STAGING_PILOT: "true", NODE_ENV: "production",
  APP_BASE_URL: "https://staging.findandstudy.com", BASE_URL: "https://staging.findandstudy.com",
  RELEASE_ID: "staging-20261208T123456Z-0123456789ab",
  ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false",
  DATABASE_URL: "postgresql://fas_app:fixture@db:5432/fasos_staging",
};

test("only the isolated staging target can enable the named pilot", () => {
  assert.equal(adminMfaPilotAvailable(staging), true);
  for (const key of Object.keys(staging)) assert.equal(adminMfaPilotAvailable({ ...staging, [key]: undefined }), false);
  assert.equal(adminMfaPilotAvailable({ ...staging, DATABASE_URL: "postgresql://fas_app@db/fasos_apply" }), false);
  assert.equal(isAdminMfaPilot({ email: "audit-superadmin@audit.test", replitId: "audit-superadmin" }), false);
  assert.equal(isAdminMfaPilot({ email: "mfa-pilot@example.invalid", replitId: null }), true);
  assert.equal(isAdminMfaPilot({ email: "renamed@example.invalid", replitId: "staging-admin-mfa-pilot-v1" }), true);
});

test("staging always requires both administrator roles, independently of pilot or setup readiness", () => {
  const guarded = { ...staging, RELEASE_ID: staging.RELEASE_ID + "-guard", ADMIN_MFA_STAGING_PILOT: "false" };
  assert.equal(adminMfaStagingAvailable(guarded), true);
  assert.equal(adminMfaPilotAvailable(guarded), false);
  const account = { email: "admin@example.invalid", replitId: null };
  for (const role of ["admin", "super_admin"]) {
    assert.equal(adminMfaRequired({ ...account, role }, guarded), true);
    assert.equal(adminMfaRequired({ ...account, role }, { NODE_ENV: "production" }), false);
    for (const key of Object.keys(guarded).filter(key => key !== "ADMIN_MFA_STAGING_PILOT")) {
      const broken = { ...guarded, [key]: undefined };
      assert.equal(adminMfaRequired({ ...account, role }, broken), true);
      assert.equal(adminMfaStagingAvailable(broken), false);
    }
  }
  for (const role of ["staff", "manager", "agent", "agent_staff", "sub_agent", "student", "institution_user"]) {
    assert.equal(adminMfaRequired({ ...account, role }, guarded), false);
  }
  assert.equal(adminMfaStagingAvailable({ ...guarded, RELEASE_ID: guarded.RELEASE_ID + "-extra" }), false);
});

test("six-digit Authenticator codes match RFC 6238 SHA-1 vectors and respect drift and replay", () => {
  const key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(matchAuthenticatorCode(key, "287082", 59_000, -1), 1);
  assert.equal(matchAuthenticatorCode(key, "287082", 60_000, -1), 1);
  assert.equal(matchAuthenticatorCode(key, "287082", 60_000, 1), null);
  assert.equal(matchAuthenticatorCode(key, "287082", 90_000, -1), null);
  assert.equal(matchAuthenticatorCode(key, "081804", 1_111_111_109_000, -1), 37_037_036);
  assert.equal(matchAuthenticatorCode(key, "12345", 59_000, -1), null);
});

test("enrollment generates a local Authenticator URI and ten high-entropy normalized backup codes", () => {
  const key = createAuthenticatorKey();
  assert.match(key, /^[A-Z2-7]{32}$/);
  const uri = new URL(authenticatorUri(key, "mfa-pilot@example.invalid"));
  assert.equal(uri.protocol, "otpauth:");
  assert.equal(uri.hostname, "totp");
  assert.equal(uri.searchParams.get("secret"), key);
  assert.equal(uri.searchParams.get("digits"), "6");
  assert.equal(uri.searchParams.get("period"), "30");
  const codes = createRecoveryCodes();
  assert.equal(new Set(codes).size, 10);
  assert.equal(recoveryCodeHash(codes[0].toLowerCase().replaceAll("-", " ")), recoveryCodeHash(codes[0]));
  assert.notEqual(recoveryCodeHash(codes[0]), recoveryCodeHash(codes[1]));
  assert.equal(recoveryCodeHash("287082"), null);
});
