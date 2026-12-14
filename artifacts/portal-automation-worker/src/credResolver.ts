/**
 * credResolver.ts — portal-automation-worker
 *
 * Worker jobs must resolve the exact shared credential revision that was
 * verified for the current adapter. Legacy maintenance scripts resolve the
 * registered mapping but can never select a different organization.
 */

import crypto from "node:crypto";
import { and, eq, isNull, isNotNull } from "drizzle-orm";
import { db, pool, portalCredentialsTable } from "@workspace/db";
import type { PortalPartnerVerificationBinding } from "@workspace/portal-runner";

// ---------------------------------------------------------------------------
// Inline decrypt — same AES-256-GCM scheme as api-server/lib/encryption.ts
// ---------------------------------------------------------------------------
const ALGO    = "aes-256-gcm";
const IV_LEN  = 12;
const TAG_LEN = 16;
const PREFIX  = "enc::v1::";

function getKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY ?? process.env.SESSION_SECRET ?? "";
  if (!raw) throw new Error("[credResolver] ENCRYPTION_KEY is required for decrypting portal credentials");
  return crypto.createHash("sha256").update(raw).digest();
}

function decrypt(value: string): string {
  if (!value.startsWith(PREFIX)) throw new Error("Invalid portal credential format");
  const key = getKey();
  const buf  = Buffer.from(value.slice(PREFIX.length), "base64");
  const iv   = buf.subarray(0, IV_LEN);
  const tag  = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ct   = buf.subarray(IV_LEN + TAG_LEN);
  const d    = crypto.createDecipheriv(ALGO, key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export interface ResolvedCreds {
  user: string;
  password: string;
  extra?: Record<string, unknown>;
}

export async function resolveVerifiedPortalCreds(binding: PortalPartnerVerificationBinding): Promise<ResolvedCreds> {
  return resolveRegistered(binding.universityKey, binding.adapterKey, binding);
}

export async function resolvePortalCreds(portalKey: string, adapterKey?: string): Promise<ResolvedCreds> {
  return resolveRegistered(portalKey, adapterKey);
}

async function resolveRegistered(portalKey: string, adapterKey?: string, binding?: PortalPartnerVerificationBinding) {
  const unavailable = () => new Error("PORTAL_CREDENTIAL_BINDING_UNAVAILABLE");
  if (!portalKey.trim()) throw unavailable();
  // Never trust a caller-supplied adapter name as authority for another account.
  const mapping = await pool.query(
    "select id,adapter_key,verification_generation from portal_universities where university_key=$1 and deleted_at is null limit 2",
    [portalKey],
  );
  const partner = mapping.rows[0];
  if (mapping.rows.length !== 1 || !partner?.adapter_key?.trim() ||
      (adapterKey != null && partner.adapter_key !== adapterKey)) throw unavailable();
  if (binding && (binding.portalUniversityId !== partner.id ||
      binding.verificationGeneration !== partner.verification_generation ||
      !binding.runtimeReleaseId || binding.runtimeReleaseId !== process.env.RELEASE_ID?.trim())) throw unavailable();

  for (const key of new Set<string>([partner.adapter_key, portalKey])) {
    const [row, second] = await db.select().from(portalCredentialsTable)
      .where(and(isNull(portalCredentialsTable.organizationId), eq(portalCredentialsTable.portalKey, key)))
      .orderBy(isNotNull(portalCredentialsTable.deletedAt)).limit(2);
    if (!row) continue;
    if (row.deletedAt || !row.isActive || second?.deletedAt === null ||
        (binding && (row.id !== binding.credentialId ||
          row.updatedAt.getTime() !== binding.credentialUpdatedAt.getTime()))) throw unavailable();
    try {
      const user = decrypt(row.usernameEnc);
      const password = decrypt(row.passwordEnc);
      const extra = row.extraEnc !== null ? JSON.parse(decrypt(row.extraEnc)) : undefined;
      if (!user.trim() || !password || (extra !== undefined &&
          (!extra || typeof extra !== "object" || Array.isArray(extra)))) throw unavailable();
      return { user, password, extra };
    } catch { throw unavailable(); }
  }
  throw unavailable();
}
