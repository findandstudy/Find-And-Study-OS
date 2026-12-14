import crypto from "crypto";
import { checkSessionPackage } from "./crmCeiling";
import { type Request, type Response } from "express";
import { db, sessionsTable, usersTable, apiTokensTable, adminMfaChallengesTable, adminMfaCredentialsTable } from "@workspace/db";
import { adminMfaRequired, adminMfaStagingAvailable } from "./adminMfaPolicy";
import { eq, asc, and, sql, isNull } from "drizzle-orm";
import { getClearCookieOptions } from "./cookieOptions";
import {
  getBoundedSessionExpiry,
  isAbsoluteSessionExpired,
  resolveSessionIssuedAt,
} from "./sessionLifetime";

export const SESSION_COOKIE = "sid";

/**
 * Idle timeout: session expires 8 hours after the last authenticated request.
 *
 * The previous 30-minute window caused frequent "Authentication required"
 * 401s when a tab sat in the background long enough for the browser to
 * throttle the activity-tracker heartbeat (or when the laptop slept).
 * 8 hours covers a normal staff workday while still bounding stolen-cookie
 * exposure; the session is also slid forward on every authenticated
 * request via authMiddleware, so active users never get logged out.
 */
export const IDLE_TIMEOUT = 8 * 60 * 60 * 1000;

/** Backward-compatible alias — do not remove (imported by routes). */
export const SESSION_TTL = IDLE_TIMEOUT;

/** Maximum concurrent sessions allowed per user. */
export const MAX_SESSIONS_PER_USER = 3;

export interface SessionUser {
  id: number;
  replitId: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string;
  avatarUrl: string | null;
  language: string;
  isActive: boolean;
  emailVerified: boolean;
  phone?: string | null;
  agentStaffPermissions?: string[];
  /**
   * Request-local authorization context populated from the already-fetched
   * users row. These properties are defined as non-enumerable by the auth
   * middleware, so they are available to server-side guards without becoming
   * part of session or API response payloads.
   */
  effectivePermissions?: string[];
  branchId?: number | null;
  managingAgentId?: number | null;
}

export interface SessionData {
  user: SessionUser;
  access_token: string;
  /** Captured from the locked account, never from the login payload. */
  authority?: { branchId: number | null; managingAgentId: number | null };
  adminMfaVersion?: string;
  refresh_token?: string;
  expires_at?: number;
  /** Server-issued epoch milliseconds used for the non-sliding hard timeout. */
  issued_at?: number;
  /**
   * If this session was created via impersonation, this points to the
   * original (admin) session id so the user can return to it.
   */
  originalSid?: string;
}

/**
 * Create a new session.
 *
 * If `userId` is supplied:
 *   - Counts active sessions belonging to that user.
 *   - Deletes the oldest session(s) so at most MAX_SESSIONS_PER_USER - 1
 *     remain before inserting the new one (ensuring max = MAX_SESSIONS_PER_USER).
 *
 * Impersonation sessions (userId = undefined) bypass the limit and are not
 * counted toward any user's quota.
 */
type SessionTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function createSession(data: SessionData, userId?: number, executor?: SessionTx): Promise<string> {
  if (!executor) return db.transaction(tx => createSession(data, userId, tx));
  return (await issueSession(data, userId, executor)).sid;
}

export async function issueSession(data: SessionData, userId: number | undefined, executor: SessionTx) {
  if (!Number.isSafeInteger(data.user.id) || data.user.id <= 0 || (userId ?? data.user.id) !== data.user.id) {
    throw new Error("Invalid session subject");
  }
  if ((userId !== undefined && data.originalSid !== undefined) ||
      (userId === undefined && (typeof data.originalSid !== "string" || !/^[a-f0-9]{64}$/.test(data.originalSid) || data.issued_at === undefined)) ||
      (data.issued_at !== undefined && (!Number.isSafeInteger(data.issued_at) || data.issued_at <= 0 ||
        data.issued_at > Date.now() || isAbsoluteSessionExpired(data.issued_at)))) {
    throw new Error("Invalid session binding");
  }
  // Capture both normal and delegated users. A change of organisation must
  // require fresh authentication even when the user's role stays the same.
  const [owner] = await executor.select().from(usersTable)
    .where(eq(usersTable.id, data.user.id)).for(userId === undefined ? "share" : "update");
  if (!owner || owner.deletedAt || owner.role !== data.user.role) throw new Error("Session subject changed");
  if (adminMfaRequired(owner)) {
    if (!userId || !owner.isActive || !owner.emailVerified || !data.adminMfaVersion ||
        owner.email !== data.user.email || !adminMfaStagingAvailable()) throw new Error("Administrator proof required");
    const [proof] = await executor.select({ version: adminMfaCredentialsTable.version })
      .from(adminMfaCredentialsTable).where(eq(adminMfaCredentialsTable.userId, userId)).for("share");
    if (proof?.version !== data.adminMfaVersion) throw new Error("Administrator proof expired");
  } else if (data.adminMfaVersion !== undefined) throw new Error("Unexpected administrator proof");
  const access = await checkSessionPackage(executor, owner, userId === undefined);
  if (userId !== undefined) {
    const existing = await executor
      .select({ sid: sessionsTable.sid })
      .from(sessionsTable)
      .where(
        and(
          eq(sessionsTable.userId, userId),
          sql`${sessionsTable.expire} > NOW()`,
        ),
      )
      .orderBy(asc(sessionsTable.expire));

    const overflow = existing.length - (MAX_SESSIONS_PER_USER - 1);
    if (overflow > 0) {
      const toDelete = existing.slice(0, overflow);
      for (const s of toDelete) {
        await executor.delete(sessionsTable).where(eq(sessionsTable.sid, s.sid));
      }
    }
  }

  const sid = crypto.randomBytes(32).toString("hex");
  const issuedAt = resolveSessionIssuedAt(data.issued_at, Date.now(), (data as SessionData & { sessionCreatedAt?: unknown }).sessionCreatedAt);
  const storedData: SessionData = { ...data, issued_at: issuedAt,
    authority: { branchId: owner.branchId, managingAgentId: owner.managingAgentId } };
  await executor.insert(sessionsTable).values({
    sid,
    sess: storedData as unknown as Record<string, unknown>,
    expire: new Date(getBoundedSessionExpiry(issuedAt, IDLE_TIMEOUT)),
    userId: userId ?? null,
  });
  return { sid, access };
}

export function sameSessionAuthority(session: SessionData, actor: {
  role: string; branchId: number | null; managingAgentId: number | null;
}): boolean {
  if (session.user.role !== actor.role) return false;
  // Students own their profile independently of staff branch assignments.
  if (actor.role === "student") return true;
  const binding = session.authority ?? session.user;
  return (binding.branchId ?? null) === actor.branchId && (binding.managingAgentId ?? null) === actor.managingAgentId;
}

export async function getSession(sid: string): Promise<SessionData | null> {
  if (typeof sid !== "string" || !sid || sid.length > 256) return null;
  // Also covers long-lived streams which recheck a sid outside authMiddleware.
  const [result] = await db.select({ row: sessionsTable,
    verifiedFactor: sql<boolean>`CASE WHEN ${sessionsTable.sess}->>'adminMfaVersion' IS NOT NULL THEN
      ${usersTable.isActive} AND ${usersTable.emailVerified} AND ${usersTable.deletedAt} IS NULL AND EXISTS (
        SELECT 1 FROM ${adminMfaCredentialsTable}
        WHERE ${adminMfaCredentialsTable.userId} = ${sessionsTable.userId}
        AND ${adminMfaCredentialsTable.version}::text = ${sessionsTable.sess}->>'adminMfaVersion'
      ) ELSE FALSE END`,
    actor: {
    role: usersTable.role, branchId: usersTable.branchId, managingAgentId: usersTable.managingAgentId,
  } }).from(sessionsTable).leftJoin(usersTable, eq(usersTable.id, sessionsTable.userId))
    .where(eq(sessionsTable.sid, sid));
  const row = result?.row;
  const now = Date.now();
  if (!row || !(row.expire.getTime() > now)) return null;
  const data = row.sess as (SessionData & { sessionCreatedAt?: unknown }) | null;
  if (!data?.user || !Number.isSafeInteger(data.user.id) || data.user.id <= 0 ||
      typeof data.user.role !== "string" || !data.user.role) return null;
  if (data.originalSid === undefined) {
    if (row.userId !== data.user.id || !result.actor || !sameSessionAuthority(data, result.actor)) return null;
    // Streams and delegated parents also read sessions outside authMiddleware.
    if (adminMfaRequired(data.user)) {
      if (!data.adminMfaVersion || !adminMfaStagingAvailable() || result.verifiedFactor !== true) return null;
    } else if (data.adminMfaVersion !== undefined) return null;
  } else if (row.userId !== null || typeof data.originalSid !== "string" ||
      adminMfaRequired(data.user) || data.adminMfaVersion !== undefined ||
      !/^[a-f0-9]{64}$/.test(data.originalSid) || data.originalSid === sid) return null;

  // Never renew a missing, malformed or future issue time at first observation.
  const issued = data.issued_at === undefined ? data.sessionCreatedAt : data.issued_at;
  if (typeof issued !== "number" || !Number.isSafeInteger(issued) || issued <= 0 || issued > now) return null;
  const issuedAt = resolveSessionIssuedAt(issued, now, data.sessionCreatedAt);
  if (!Number.isSafeInteger(issuedAt) || isAbsoluteSessionExpired(issuedAt, now)) return null;
  if (data.issued_at !== issuedAt) {
    const [upgraded] = await db.update(sessionsTable)
      .set({ sess: { ...data, issued_at: issuedAt } })
      .where(and(eq(sessionsTable.sid, sid), eq(sessionsTable.sess, row.sess),
        sql`${sessionsTable.expire} > clock_timestamp()`))
      .returning({ sid: sessionsTable.sid });
    if (!upgraded) return null;
  }
  return { ...data, issued_at: issuedAt };
}

/**
 * Slide the session expiry forward by IDLE_TIMEOUT.
 * Calls are process-locally throttled so a busy browser does not turn every
 * authenticated request into a PostgreSQL write. User status/role is still
 * read on every request by authMiddleware, preserving immediate revocation.
 */
const SESSION_TOUCH_INTERVAL = 5 * 60 * 1000;
const MAX_TRACKED_SESSION_TOUCHES = 10_000;
const recentSessionTouches = new Map<string, number>();

export async function touchSession(sid: string, issuedAt: number, subject: SessionData): Promise<void> {
  const now = Date.now();
  if (subject.issued_at !== issuedAt || !Number.isSafeInteger(issuedAt) || issuedAt <= 0 ||
      issuedAt > now || isAbsoluteSessionExpired(issuedAt, now)) return;
  const lastTouch = recentSessionTouches.get(sid) ?? 0;
  if (now - lastTouch < SESSION_TOUCH_INTERVAL) return;

  // Mark before the asynchronous write to collapse concurrent requests for
  // the same session. A failed write is removed so the next request retries.
  recentSessionTouches.set(sid, now);
  if (recentSessionTouches.size > MAX_TRACKED_SESSION_TOUCHES) {
    const cutoff = now - SESSION_TOUCH_INTERVAL;
    for (const [trackedSid, touchedAt] of recentSessionTouches) {
      if (touchedAt < cutoff) recentSessionTouches.delete(trackedSid);
      if (recentSessionTouches.size <= MAX_TRACKED_SESSION_TOUCHES) break;
    }
    if (recentSessionTouches.size > MAX_TRACKED_SESSION_TOUCHES) {
      const oldest = recentSessionTouches.keys().next();
      if (!oldest.done) recentSessionTouches.delete(oldest.value);
    }
  }

  try {
    await db
      .update(sessionsTable)
      .set({ expire: new Date(getBoundedSessionExpiry(issuedAt, IDLE_TIMEOUT)) })
      .where(and(eq(sessionsTable.sid, sid), sql`${sessionsTable.sess}->>'issued_at' = ${String(issuedAt)}`,
        sql`${sessionsTable.sess}->'user'->>'id' = ${String(subject.user.id)}`,
        sql`${sessionsTable.sess}->'user'->>'role' = ${subject.user.role}`,
        sql`${sessionsTable.sess}->>'originalSid' IS NOT DISTINCT FROM ${subject.originalSid ?? null}::text`,
        subject.originalSid ? sql`${sessionsTable.userId} IS NULL` : eq(sessionsTable.userId, subject.user.id),
        sql`${sessionsTable.expire} > clock_timestamp()`));
  } catch (error) {
    recentSessionTouches.delete(sid);
    throw error;
  }
}

export async function updateSession(
  sid: string,
  data: SessionData,
): Promise<void> {
  const current = await getSession(sid);
  if (!current || current.originalSid !== undefined) return;
  const issuedAt = data.issued_at ?? current.issued_at;
  if (!issuedAt || issuedAt !== current.issued_at || data.user.id !== current.user.id ||
      data.user.role !== current.user.role || data.originalSid !== undefined ||
      data.adminMfaVersion !== current.adminMfaVersion) return;
  // A refresh can change tokens only. Never accept a new subject or MFA grant.
  await db.update(sessionsTable)
    .set({
      sess: { ...current, access_token: data.access_token, refresh_token: data.refresh_token, expires_at: data.expires_at },
      expire: new Date(getBoundedSessionExpiry(issuedAt, IDLE_TIMEOUT)),
    })
    .where(and(eq(sessionsTable.sid, sid), eq(sessionsTable.userId, current.user.id),
      eq(sessionsTable.sess, current), sql`${sessionsTable.expire} > clock_timestamp()`));
}

export async function deleteSession(sid: string): Promise<void> {
  await db.delete(sessionsTable).where(eq(sessionsTable.sid, sid));
}

/**
 * Revoke every server-side session that authenticates AS the given user,
 * optionally preserving one session (the caller's current session).
 *
 * Matches both ordinary sessions (where the `user_id` column is set) and
 * impersonation sessions (where `user_id` is null but the session payload's
 * `user.id` identifies the impersonated account), so a password change/reset
 * truly closes the recovery boundary and a stolen cookie cannot survive it.
 */
export async function deleteSessionsForUser(
  userId: number,
  exceptSid?: string,
  executor: Pick<typeof db, "delete"> = db,
): Promise<void> {
  const matchesUser = sql`(${sessionsTable.userId} = ${userId} OR ${sessionsTable.sess}->'user'->>'id' = ${String(userId)})`;
  const where = exceptSid
    ? and(matchesUser, sql`${sessionsTable.sid} <> ${exceptSid}`)
    : matchesUser;
  await executor.delete(sessionsTable).where(where);
}

type AccountTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Call after locking the target user. Pending challenges are tied to the old
 * credential. Revocation leaves enrolled factors and other owners untouched. */
export async function revokeAccountGrants(tx: AccountTx, id: number) {
  await tx.update(apiTokensTable).set({ revokedAt: new Date() })
    .where(and(eq(apiTokensTable.userId, id), isNull(apiTokensTable.revokedAt)));
  await tx.delete(adminMfaChallengesTable).where(eq(adminMfaChallengesTable.userId, id));
}

export async function revokeAccountAccess(tx: AccountTx, id: number, keepSession?: string) {
  await deleteSessionsForUser(id, keepSession, tx);
  await revokeAccountGrants(tx, id);
}

export async function clearSession(
  res: Response,
  sid?: string,
  req?: Request,
): Promise<void> {
  if (sid) await deleteSession(sid);
  // When req is unavailable (e.g. background callers), fall back to a
  // synthesized request shape so we still match what was likely set.
  const reqLike = req ?? ({
    secure: process.env.NODE_ENV === "production",
    headers: {},
  } as Request);
  res.clearCookie(SESSION_COOKIE, getClearCookieOptions(reqLike));
}

export function getSessionId(req: Request): string | undefined {
  // API credentials are handled separately. Never fall back to a cookie when
  // another credential was sent, or interpret an arbitrary bearer as a SID.
  if (req.headers.authorization !== undefined) return undefined;
  const sid = req.cookies?.[SESSION_COOKIE];
  return typeof sid === "string" && sid.length > 0 && sid.length <= 256 ? sid : undefined;
}
