/**
 * portalCredentials.ts (api-server)
 *
 * DB helper for writing and reading encrypted portal credentials.
 *
 * Rules:
 *  - Credentials are stored ENCRYPTED (AES-256-GCM via lib/encryption.ts).
 *  - Plain-text values are NEVER written to DB or returned via API.
 *  - setPortalCredentials — used by management routes to upsert credentials.
 *  - getPortalCredentials — INTERNAL USE ONLY (worker/process pipeline).
 *    Never call from a route response.
 *  - Unique index is (organizationId, portalKey). PostgreSQL does NOT trigger
 *    unique conflicts when organizationId is NULL, so we do a manual
 *    check-then-insert-or-update instead of onConflictDoUpdate.
 */

import { and, eq, isNull, isNotNull, sql } from "drizzle-orm";
import { db, portalCredentialsTable } from "@workspace/db";
import { encryptString, decryptString, isEncrypted } from "./encryption.js";

type PortalCredentialDb = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class PortalCredentialConflict extends Error {}

function credentialScope(org: number | null, key: string) {
  if ((org !== null && (!Number.isSafeInteger(org) || org <= 0)) ||
      typeof key !== "string" || !key.trim() || key !== key.trim() || key.length > 256) {
    throw new PortalCredentialConflict();
  }
  return and(
    org === null ? isNull(portalCredentialsTable.organizationId) : eq(portalCredentialsTable.organizationId, org),
    eq(portalCredentialsTable.portalKey, key),
  );
}

// NULL organization is a single legacy account namespace, never a wildcard.
// A row lock alone cannot serialize two simultaneous first inserts.
export async function lockPortalCredentialScope(tx: PortalCredentialDb, org: number | null, key: string) {
  const scope = credentialScope(org, key);
  const identity = JSON.stringify(["portal-credentials", org, key]);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${identity}, 0))`);
  return scope;
}

// ---------------------------------------------------------------------------
// setPortalCredentials — upsert encrypted credentials
// ---------------------------------------------------------------------------

export async function setPortalCredentials(
  organizationId: number | null,
  portalKey: string,
  {
    username,
    password,
    extra,
  }: {
    username: string;
    password: string;
    extra?: Record<string, unknown>;
  },
  executor: PortalCredentialDb,
): Promise<void> {
  if (!username.trim() || !password || isEncrypted(username) || isEncrypted(password)) {
    throw new PortalCredentialConflict();
  }
  const scope = await lockPortalCredentialScope(executor, organizationId, portalKey);
  const usernameEnc = encryptString(username);
  const passwordEnc = encryptString(password);
  const extraEnc    = extra ? encryptString(JSON.stringify(extra)) : null;

  // Reuse a tombstone on rotation for installations with a unique key.
  const rows = await executor.select({ id: portalCredentialsTable.id, deletedAt: portalCredentialsTable.deletedAt })
    .from(portalCredentialsTable).where(scope)
    .orderBy(isNotNull(portalCredentialsTable.deletedAt), sql`${portalCredentialsTable.id} desc`)
    .limit(2).for("update");
  const [existing, second] = rows;
  if (second?.deletedAt === null) throw new PortalCredentialConflict();
  if (existing) {
    const [saved] = await executor
      .update(portalCredentialsTable)
      .set({
        usernameEnc,
        passwordEnc,
        extraEnc:  extraEnc ?? null,
        isActive:  true,
        deletedAt: null,
        updatedAt: new Date(),
      })
      .where(and(scope, eq(portalCredentialsTable.id, existing.id)))
      .returning({ id: portalCredentialsTable.id });
    if (!saved) throw new PortalCredentialConflict();
  } else {
    await executor.insert(portalCredentialsTable).values({
      organizationId,
      portalKey,
      usernameEnc,
      passwordEnc,
      ...(extraEnc !== null ? { extraEnc } : {}),
      isActive: true,
    });
  }
}

// ---------------------------------------------------------------------------
// getPortalCredentials — INTERNAL USE ONLY (worker/process pipeline)
// Never expose decrypted credentials in route responses.
// ---------------------------------------------------------------------------

export async function getPortalCredentials(
  organizationId: number | null,
  portalKey: string,
): Promise<{ username: string; password: string; extra?: Record<string, unknown> } | null> {
  const [row, second] = await db.select().from(portalCredentialsTable)
    .where(credentialScope(organizationId, portalKey))
    .orderBy(isNotNull(portalCredentialsTable.deletedAt))
    .limit(2);
  if (!row) return null;
  // An explicit revocation must also block fallback to an old environment secret.
  if (row.deletedAt || !row.isActive || second?.deletedAt === null ||
      !isEncrypted(row.usernameEnc) || !isEncrypted(row.passwordEnc) ||
      (row.extraEnc !== null && !isEncrypted(row.extraEnc))) throw new PortalCredentialConflict();

  const username = decryptString(row.usernameEnc);
  const password = decryptString(row.passwordEnc);
  const extra = row.extraEnc ? JSON.parse(decryptString(row.extraEnc)) : undefined;
  if (!username.trim() || !password || (extra !== undefined &&
      (!extra || typeof extra !== "object" || Array.isArray(extra)))) throw new PortalCredentialConflict();
  return { username, password, extra };
}
