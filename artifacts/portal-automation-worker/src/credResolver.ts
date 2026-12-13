/**
 * credResolver.ts — portal-automation-worker
 *
 * DB-first credential resolver (mirrors api-server/lib/portalCreds.ts logic).
 * Uses inline AES-256-GCM decrypt (same algorithm as lib/encryption.ts in
 * api-server) to avoid cross-package coupling.
 *
 * Resolution order:
 *  1. portal_credentials DB row (decrypted)
 *  2. env vars: ${portalKey}_EMAIL/_USER + _PASSWORD
 *  3. env vars: ${adapterKey}_EMAIL/_USER + _PASSWORD  (legacy fallback)
 */

import crypto from "node:crypto";
import { and, eq, isNull, isNotNull } from "drizzle-orm";
import { db, pool, portalCredentialsTable } from "@workspace/db";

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

// ---------------------------------------------------------------------------
// Internal: env-based lookup
// ---------------------------------------------------------------------------
function envCreds(key: string): ResolvedCreds | null {
  const K    = key.toUpperCase().replace(/-/g, "_");
  const user = process.env[`${K}_EMAIL`] ?? process.env[`${K}_USER`] ?? "";
  const pass = process.env[`${K}_PASSWORD`] ?? "";
  return user && pass ? { user, password: pass } : null;
}

// ---------------------------------------------------------------------------
// resolvePortalCreds — DB-first, env fallback, throws when nothing found
// ---------------------------------------------------------------------------
export async function resolvePortalCreds(
  portalKey: string,
  adapterKey?: string,
): Promise<ResolvedCreds> {
  // Shared management jobs cannot consume a partner organization's account.
  // Resolve the canonical key first, even for legacy callers without an adapter.
  let canonical = adapterKey;
  if (!canonical) {
    const mapping = await pool.query(
      "select adapter_key from portal_universities where university_key = $1 and deleted_at is null limit 2",
      [portalKey],
    );
    if (mapping.rows.length > 1) throw new Error("Ambiguous portal binding");
    canonical = mapping.rows[0]?.adapter_key ?? portalKey;
  }
  for (const key of new Set([canonical || portalKey, portalKey])) {
    const [row, second] = await db.select().from(portalCredentialsTable)
      .where(and(isNull(portalCredentialsTable.organizationId), eq(portalCredentialsTable.portalKey, key)))
      .orderBy(isNotNull(portalCredentialsTable.deletedAt)).limit(2);
    if (!row) continue;
    if (row.deletedAt || !row.isActive || second?.deletedAt === null) throw new Error("Portal credentials unavailable");
    const user = decrypt(row.usernameEnc);
    const password = decrypt(row.passwordEnc);
    const extra = row.extraEnc !== null ? JSON.parse(decrypt(row.extraEnc)) : undefined;
    if (!user.trim() || !password || (extra !== undefined &&
        (!extra || typeof extra !== "object" || Array.isArray(extra)))) throw new Error("Invalid portal credentials");
    return { user, password, extra };
  }

  const c = envCreds(canonical || portalKey) ?? envCreds(portalKey);
  if (c) return c;

  throw new Error(
    `[credResolver] No credentials for portal key "${portalKey}". ` +
    `Configure via the admin panel or set ${portalKey.toUpperCase()}_EMAIL + _PASSWORD in .env`,
  );
}
