import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ADMIN_MFA_PILOT_EMAIL = "mfa-pilot@example.invalid";
export const ADMIN_MFA_PILOT_IDENTITY = "staging-admin-mfa-pilot-v1";
export const ADMIN_MFA_ORIGIN = "https://staging.findandstudy.com";
export const ADMIN_MFA_CHALLENGE_COOKIE = "__Host-fas-admin-mfa";
export const ADMIN_MFA_CHALLENGE_MS = 5 * 60_000;

type PilotIdentity = { email: string | null; replitId: string | null };

export function isAdminMfaPilot(user: PilotIdentity): boolean {
  return user.replitId === ADMIN_MFA_PILOT_IDENTITY || user.email === ADMIN_MFA_PILOT_EMAIL;
}

// Requiring a factor and being able to issue it are intentionally independent.
// Losing a staging configuration value must never enable password-only login.
export function adminMfaRequired(user: PilotIdentity & { role: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (isAdminMfaPilot(user)) return true;
  if (user.role !== "admin" && user.role !== "super_admin") return false;
  return env.APP_BASE_URL === ADMIN_MFA_ORIGIN || env.BASE_URL === ADMIN_MFA_ORIGIN
    || env.RELEASE_ID?.startsWith("staging-") === true;
}

export function adminMfaStagingAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "production"
    || env.APP_BASE_URL !== ADMIN_MFA_ORIGIN || env.BASE_URL !== ADMIN_MFA_ORIGIN
    || !/^staging-\d{8}T\d{6}Z-[a-f0-9]{12}(?:-guard)?$/.test(env.RELEASE_ID ?? "")
    || env.ALLOW_LIVE_INTEGRATIONS !== "false" || env.EMAIL_DELIVERY_DISABLED !== "true"
    || env.BACKGROUND_JOBS_ENABLED !== "false") return false;
  try {
    const url = new URL(env.DATABASE_URL ?? "");
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "db"
      && (url.port || "5432") === "5432" && url.pathname === "/fasos_staging"
      && url.username === "fas_app" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function adminMfaPilotAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ADMIN_MFA_STAGING_PILOT === "true" && adminMfaStagingAvailable(env);
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function createAuthenticatorKey(): string {
  const secret = randomBytes(20);
  let bits = 0;
  let value = 0;
  let key = "";
  for (const byte of secret) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      key += alphabet[(value >>> bits) & 31];
    }
  }
  return key;
}

export function authenticatorUri(key: string, email: string): string {
  const issuer = "Find & Study Staging";
  const label = encodeURIComponent(issuer) + ":" + encodeURIComponent(email);
  const query = new URLSearchParams({ secret: key, issuer, algorithm: "SHA1", digits: "6", period: "30" });
  return "otpauth://totp/" + label + "?" + query;
}

/** RFC 6238 SHA-1 profile supported by Authenticator apps. Accept one clock step of drift. */
export function matchAuthenticatorCode(key: string, code: string, now: number, afterCounter: number): number | null {
  if (!/^[A-Z2-7]{32}$/.test(key) || !/^\d{6}$/.test(code)) return null;
  const secret = Buffer.alloc(20);
  let offset = 0;
  let bits = 0;
  let value = 0;
  for (const char of key) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      secret[offset++] = (value >>> bits) & 255;
    }
  }
  const input = Buffer.from(code, "ascii");
  const current = Math.floor(now / 30_000);
  let match: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    if (step < 0 || step <= afterCounter) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", secret).update(counter).digest();
    const truncated = digest.readUInt32BE(digest[19] & 15) & 0x7fffffff;
    const expected = Buffer.from(String(truncated % 1_000_000).padStart(6, "0"), "ascii");
    if (timingSafeEqual(input, expected)) match = step;
  }
  return match;
}

export function adminMfaDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function createRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const code = randomBytes(10).toString("hex").toUpperCase();
    return [code.slice(0, 5), code.slice(5, 10), code.slice(10, 15), code.slice(15)].join("-");
  });
}

export function recoveryCodeHash(code: string): string | null {
  const normalized = code.trim().toUpperCase().replace(/[-\s]/g, "");
  return /^[0-9A-F]{20}$/.test(normalized) ? adminMfaDigest(normalized) : null;
}
