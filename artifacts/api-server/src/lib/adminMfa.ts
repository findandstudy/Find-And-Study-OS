import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, adminMfaChallengesTable, adminMfaCredentialsTable, auditLogsTable, usersTable } from "@workspace/db";
import { decryptString, encryptString, isEncrypted, isEncryptionKeyConfigured } from "./encryption";
import { checkAndIncrementRateLimit } from "./pgRateLimiter";
import { checkSessionPackage, type LoginAccess } from "./crmCeiling";
import { issueSession, deleteSessionsForUser, type SessionData } from "./replitAuth";
import {
  ADMIN_MFA_CHALLENGE_MS, ADMIN_MFA_PILOT_EMAIL, ADMIN_MFA_PILOT_IDENTITY,
  adminMfaDigest, adminMfaPilotAvailable, adminMfaRequired, adminMfaStagingAvailable, authenticatorUri, createAuthenticatorKey,
  createRecoveryCodes, isAdminMfaPilot, matchAuthenticatorCode, recoveryCodeHash,
} from "./adminMfaPolicy";

type Account = typeof usersTable.$inferSelect;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function eligible(user: Account | undefined): user is Account & { email: string; passwordHash: string } {
  if (!user?.isActive || !user.emailVerified || user.deletedAt !== null || !user.email?.trim()
    || !user.passwordHash || !isEncryptionKeyConfigured()) return false;
  if (isAdminMfaPilot(user)) {
    return user.email === ADMIN_MFA_PILOT_EMAIL && user.replitId === ADMIN_MFA_PILOT_IDENTITY
      && user.role === "super_admin" && adminMfaPilotAvailable();
  }
  return (user.role === "admin" || user.role === "super_admin") && adminMfaStagingAvailable();
}

// A change of account, password or authority invalidates an in-flight challenge.
function challengeBinding(user: Account): string {
  return adminMfaDigest(JSON.stringify([user.id, user.email, user.replitId, user.passwordHash,
    user.role, user.branchId, user.managingAgentId]));
}

export async function adminMfaSessionAllowed(user: Account, session: SessionData, tx?: Pick<Transaction, "select">): Promise<boolean> {
  if (!adminMfaRequired(user)) return session.adminMfaVersion === undefined;
  if (!eligible(user) || !session.adminMfaVersion || session.originalSid !== undefined
    || session.user.id !== user.id || session.user.role !== user.role || session.user.email !== user.email) return false;
  const query = (tx ?? db).select({ version: adminMfaCredentialsTable.version })
    .from(adminMfaCredentialsTable).where(eq(adminMfaCredentialsTable.userId, user.id));
  const [credential] = await (tx ? query.for("share") : query);
  return credential?.version === session.adminMfaVersion;
}

export async function beginAdminMfa(user: Account) {
  if (!eligible(user)) return null;
  return db.transaction(async tx => {
    const [current] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id)).for("update");
    if (!eligible(current) || challengeBinding(current) !== challengeBinding(user)) return null;
    await checkSessionPackage(tx,current,false);
    const [credential] = await tx.select({ version: adminMfaCredentialsTable.version })
      .from(adminMfaCredentialsTable).where(eq(adminMfaCredentialsTable.userId, user.id));
    const token = randomBytes(32).toString("hex");
    const key = credential ? null : createAuthenticatorKey();
    const row = {
      userId: current.id,
      tokenHash: adminMfaDigest(token),
      passwordFingerprint: challengeBinding(current),
      credentialVersion: credential?.version ?? null,
      setupSecretEncrypted: key ? encryptString(key) : null,
      expiresAt: new Date(Date.now() + ADMIN_MFA_CHALLENGE_MS),
    };
    await tx.insert(adminMfaChallengesTable).values(row).onConflictDoUpdate({
      target: adminMfaChallengesTable.userId, set: row,
    });
    return {
      token,
      prompt: key
        ? { step: "setup" as const, setupKey: key, uri: authenticatorUri(key, current.email) }
        : { step: "verify" as const },
    };
  });
}

type Verification =
  | { status: "expired" | "invalid" | "rate_limited" }
  | { status: "verified"; user: Account; sid: string; access: LoginAccess | undefined; recoveryCodes: string[] | undefined };

export async function verifyAdminMfa(input: {
  token: string;
  method: "totp" | "recovery";
  code: string;
  ip: string;
  makeSession: (user: Account, version: string) => SessionData;
}): Promise<Verification> {
  if (!adminMfaStagingAvailable() || !/^[a-f0-9]{64}$/.test(input.token)) return { status: "expired" };
  const tokenHash = adminMfaDigest(input.token);
  const byToken = eq(adminMfaChallengesTable.tokenHash, tokenHash);
  const [issued] = await db.select({ userId: adminMfaChallengesTable.userId, expiresAt: adminMfaChallengesTable.expiresAt })
    .from(adminMfaChallengesTable).where(byToken);
  if (!issued || issued.expiresAt.getTime() <= Date.now()) return { status: "expired" };
  const rateKey = "admin-mfa-verification:" + issued.userId;
  if (!await checkAndIncrementRateLimit(rateKey, 5, ADMIN_MFA_CHALLENGE_MS)) return { status: "rate_limited" };

  return db.transaction(async (tx): Promise<Verification> => {
    const [user] = await tx.select().from(usersTable).where(eq(usersTable.id, issued.userId)).for("update");
    const [challenge] = await tx.select().from(adminMfaChallengesTable).where(byToken).for("update");
    const now = Date.now();
    if (!eligible(user) || !challenge || challenge.userId !== user.id || challenge.expiresAt.getTime() <= now
      || challenge.passwordFingerprint !== challengeBinding(user)) return { status: "expired" };
    const [credential] = await tx.select().from(adminMfaCredentialsTable)
      .where(eq(adminMfaCredentialsTable.userId, user.id)).for("update");
    const setup = !credential;
    if (challenge.credentialVersion !== (credential?.version ?? null)) return { status: "expired" };
    const encryptedSecret = credential?.secretEncrypted ?? challenge.setupSecretEncrypted;
    if (!encryptedSecret || !isEncrypted(encryptedSecret)) return { status: "expired" };
    const recoveryHash = input.method === "recovery" ? recoveryCodeHash(input.code) : null;
    const recovered = !!recoveryHash && (credential?.recoveryHashes.includes(recoveryHash) ?? false);
    const acceptedCounter = input.method === "totp"
      ? matchAuthenticatorCode(decryptString(encryptedSecret), input.code, now, credential?.lastTotpCounter ?? -1)
      : null;
    if (acceptedCounter === null && !recovered) {
      await auditAdminMfa(tx, user.id, "auth.mfa.challenge.failure", input.ip);
      return { status: "invalid" };
    }

    const version = credential?.version ?? randomUUID();
    let recoveryCodes: string[] | undefined;
    if (setup) {
      recoveryCodes = createRecoveryCodes();
      await tx.insert(adminMfaCredentialsTable).values({
        userId: user.id, version, secretEncrypted: encryptedSecret, lastTotpCounter: acceptedCounter!,
        recoveryHashes: recoveryCodes.map(code => recoveryCodeHash(code)!),
      });
      await deleteSessionsForUser(user.id, undefined, tx);
    } else {
      const [updated] = await tx.update(adminMfaCredentialsTable).set({
        lastTotpCounter: acceptedCounter ?? credential.lastTotpCounter,
        recoveryHashes: recovered ? credential.recoveryHashes.filter(hash => hash !== recoveryHash) : credential.recoveryHashes,
      }).where(and(eq(adminMfaCredentialsTable.userId, user.id), eq(adminMfaCredentialsTable.version, version)))
        .returning({ userId: adminMfaCredentialsTable.userId });
      if (!updated) throw new Error("MFA credential changed");
    }
    const [consumed] = await tx.delete(adminMfaChallengesTable).where(and(byToken,
      eq(adminMfaChallengesTable.userId, user.id), sql`${adminMfaChallengesTable.expiresAt} > clock_timestamp()`))
      .returning({ userId: adminMfaChallengesTable.userId });
    if (!consumed) throw new Error("MFA challenge no longer valid");
    await tx.execute(sql`DELETE FROM pg_rate_limits WHERE key = ${rateKey}`);
    // Recheck approval inside the same transaction. A denial rolls back the
    // challenge, factor, recovery-code use and any session rotation together.
    const { sid, access } = await issueSession(input.makeSession(user, version), user.id, tx);
    await auditAdminMfa(tx, user.id, setup ? "auth.mfa.enrolled"
      : recovered ? "auth.mfa.recovery_used" : "auth.mfa.challenge.success", input.ip);
    return { status: "verified", user, sid, access, recoveryCodes };
  });
}

function auditAdminMfa(tx: Transaction, userId: number, action: string, ip: string) {
  return tx.insert(auditLogsTable).values({ userId, action, resource: "user", resourceId: userId, ipAddress: ip });
}
