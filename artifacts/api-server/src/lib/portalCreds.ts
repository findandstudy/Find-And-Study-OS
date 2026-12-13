/**
 * portalCreds.ts (api-server)
 *
 * DB-first credential resolver for portal universities.
 * Falls back to process.env when no DB row exists (backward compat).
 *
 * Rules:
 *  - Credentials are stored ENCRYPTED (AES-256-GCM via lib/encryption.ts).
 *  - Plain-text values are NEVER written to the DB or returned via API.
 *  - DB lookup key = portalKey (= portal_universities.universityKey).
 *  - Env fallback tries: ${portalKey}_* then ${adapterKey}_* (legacy).
 */

import { isNull, sql } from "drizzle-orm";
import { db, portalCredentialsTable } from "@workspace/db";
import { getPortalCredentials } from "./portalCredentials.js";

export interface ResolvedPortalCreds {
  user: string;
  password: string;
  extra?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Internal: env-based lookup
// ---------------------------------------------------------------------------
function envCreds(key: string): ResolvedPortalCreds | null {
  const K = key.toUpperCase().replace(/-/g, "_");
  const user = process.env[`${K}_EMAIL`] ?? process.env[`${K}_USER`] ?? "";
  const pass  = process.env[`${K}_PASSWORD`] ?? "";
  return user && pass ? { user, password: pass } : null;
}

// ---------------------------------------------------------------------------
// resolvePortalCreds — throws when no credentials found anywhere
// ---------------------------------------------------------------------------
export async function resolvePortalCreds(
  portalKey: string,
  adapterKey?: string,
): Promise<ResolvedPortalCreds> {
  // DB lookup: try adapterKey first (canonical), then portalKey (universityKey) as fallback.
  const dbKeys = adapterKey && adapterKey !== portalKey
    ? [adapterKey, portalKey]
    : [portalKey];

  for (const key of dbKeys) {
    const row = await getPortalCredentials(null, key);
    if (row) return { user: row.username, password: row.password, extra: row.extra };
  }

  const c = envCreds(adapterKey ?? portalKey) ?? envCreds(portalKey);
  if (c) return c;

  throw new Error(
    `[portalCreds] No credentials configured for portal key "${portalKey}". ` +
    `Add them via the panel or set ${(adapterKey ?? portalKey).toUpperCase()}_EMAIL + _PASSWORD in .env`,
  );
}

// ---------------------------------------------------------------------------
// checkHasPortalCredentials — safe boolean check (never throws)
// ---------------------------------------------------------------------------
export async function checkHasPortalCredentials(
  portalKey: string,
  adapterKey?: string,
): Promise<boolean> {
  try {
    await resolvePortalCreds(portalKey, adapterKey);
    return true;
  } catch {
    return false;
  }
}

// Project presence only. A revoked, ambiguous or unencrypted key is a
// definitive "no", while a missing key can still have a legacy env binding.
export async function batchPortalCredentialKeys() {
  const c = portalCredentialsTable;
  const rows = await db.select({
    key: c.portalKey,
    usable: sql<boolean>`count(*) filter (where ${c.deletedAt} is null) = 1
      and bool_or(${c.deletedAt} is null and ${c.isActive}
        and ${c.usernameEnc} like 'enc::v1::%' and ${c.passwordEnc} like 'enc::v1::%'
        and (${c.extraEnc} is null or ${c.extraEnc} like 'enc::v1::%'))`,
  }).from(c).where(isNull(c.organizationId)).groupBy(c.portalKey);
  const keys = new Map(rows.map(row => [row.key, row.usable === true]));
  return (portalKey: string, adapterKey = portalKey) =>
    keys.get(adapterKey) ?? keys.get(portalKey) ?? Boolean(envCreds(adapterKey) ?? envCreds(portalKey));
}
