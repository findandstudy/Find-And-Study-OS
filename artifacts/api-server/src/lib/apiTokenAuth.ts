import { db, apiTokensTable, usersTable } from "@workspace/db";
import { and, eq, exists, gt, isNull, lt, or, sql } from "drizzle-orm";
import { hashToken, isScopeList } from "./apiToken";
import { adminMfaRequired } from "./adminMfaPolicy";

// Pull the plain API token out of an "Authorization: Bearer <token>" header.
// Only our own token format ("fas_live_…") is intercepted; any other Bearer
// value returns null so the request falls through to normal session auth.
export function extractBearerToken(authHeader: string | string[] | undefined): string | null {
  const header = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (!token.startsWith("fas_live_")) return null;
  return token;
}

export type ApiTokenLookup = {
  token: typeof apiTokensTable.$inferSelect;
  dbUser: typeof usersTable.$inferSelect;
  scopes: string[];
};

// Resolve a plain token to its DB row + owning user, enforcing validity
// (not revoked, not expired, owner active and not soft-deleted). Returns null
// for any failure so the caller can answer a uniform 401. Lookup is by hash —
// the plain value is never stored. last_used_at is touched fire-and-forget.
export async function lookupApiToken(plain: string): Promise<ApiTokenLookup | null> {
  const hash = hashToken(plain);
  const validToken = and(eq(apiTokensTable.tokenHash, hash), isNull(apiTokensTable.revokedAt),
    or(isNull(apiTokensTable.expiresAt), gt(apiTokensTable.expiresAt, sql`now()`)));
  const activeOwner = and(eq(usersTable.id, apiTokensTable.userId),
    isNull(usersTable.deletedAt), eq(usersTable.isActive, true));
  const [match] = await db.select({ token: apiTokensTable, dbUser: usersTable })
    .from(apiTokensTable).innerJoin(usersTable, activeOwner).where(validToken).limit(1);
  if (!match || !isScopeList(match.token.scopes) || adminMfaRequired(match.dbUser)) return null;
  const { token, dbUser } = match;

  // Telemetry is approximate to one minute. An old callback must never touch a
  // rotated/revoked token or a deactivated or reassigned owner, even in a race.
  if (!token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() >= 60_000) {
    setImmediate(() => {
      db.update(apiTokensTable)
        .set({ lastUsedAt: sql`now()` })
        .where(and(validToken, eq(apiTokensTable.id, token.id), eq(apiTokensTable.userId, dbUser.id),
          exists(db.select({ id: usersTable.id }).from(usersTable).where(activeOwner)),
          or(isNull(apiTokensTable.lastUsedAt), lt(apiTokensTable.lastUsedAt, sql`now() - interval '1 minute'`))))
        .catch(() => {});
    });
  }
  return { token, dbUser, scopes: token.scopes };
}
