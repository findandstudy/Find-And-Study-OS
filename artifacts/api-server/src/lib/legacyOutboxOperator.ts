import { createHash } from "node:crypto";
import type { Request } from "express";
import { eq, sql } from "drizzle-orm";
import { usersTable, sessionsTable } from "@workspace/db";
import { SESSION_COOKIE } from "./replitAuth";
import { isAbsoluteSessionExpired } from "./sessionLifetime";
import { writeAuditInTransaction, type AuditTransaction } from "./transactionAudit";

export class OutboxOperatorError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
export type OperatorJob = { id: string; kind: string; status: string; attempts: number; created_at: Date; next_attempt_at: Date; completed_at: Date | null; last_error_code: string | null; claims: number; ambiguous: number };
/** Deliberately conservative: manual retry never re-executes a provider side
 * effect or a reconcile command. Uncertain delivery requires reconciliation. */
export function outboxActions(job: Pick<OperatorJob, "status" | "kind" | "claims" | "ambiguous" | "attempts">): Array<"retry" | "cancel"> {
  if (job.status === "running" || job.status === "done" || job.status === "cancelled") return [];
  if (!["dead", "review", "queued"].includes(job.status)) return [];
  const actions: Array<"retry" | "cancel"> = ["cancel"];
  if (job.status === "dead" && job.kind === "notification" && job.claims === 0 && job.ambiguous === 0 && job.attempts === 8) actions.unshift("retry");
  return actions;
}
export function outboxFingerprint(job: OperatorJob): string {
  return createHash("sha256").update(JSON.stringify([job.id, job.kind, job.status, job.attempts, job.created_at, job.next_attempt_at, job.completed_at, job.last_error_code, job.claims, job.ambiguous])).digest("hex");
}
/** Fresh, direct Super Admin session and explicit settings revocations are
 * checked inside the command transaction. No bearer or impersonation writes. */
export async function lockOutboxOperator(req: Request, tx: AuditTransaction, write: boolean) {
  const deny = (): never => { throw new OutboxOperatorError(403, "OUTBOX_ACCESS_DENIED"); };
  if (!req.user || req.user.role !== "super_admin" || req.apiTokenAuth || req.headers.authorization !== undefined) return deny();
  const sid = req.cookies?.[SESSION_COOKIE];
  if (typeof sid !== "string" || !/^[a-f0-9]{64}$/.test(sid)) return deny();
  const [actor] = await tx.select({ id: usersTable.id, role: usersTable.role, active: usersTable.isActive, deleted: usersTable.deletedAt,
    overrides: sql<unknown>`CASE WHEN ${usersTable.permissionOverrides} IS NULL THEN NULL WHEN octet_length(${usersTable.permissionOverrides}::text)<=65536 THEN ${usersTable.permissionOverrides} ELSE '{"invalid":null}'::jsonb END` })
    .from(usersTable).where(eq(usersTable.id, req.user.id)).for("share");
  if (!actor?.active || actor.deleted || actor.role !== "super_admin") return deny();
  const overrides = actor.overrides;
  if (overrides !== null && (typeof overrides !== "object" || Array.isArray(overrides) || Object.keys(overrides).length > 500
    || Object.entries(overrides).some(([key, value]) => key.length > 120 || typeof value !== "boolean"))) return deny();
  if (overrides && ((overrides as Record<string, boolean>)["settings.view"] === false || write && (overrides as Record<string, boolean>)["settings.edit"] === false)) return deny();
  const [session] = await tx.select({ owner: sessionsTable.userId, expire: sessionsTable.expire,
    impersonated: sql<boolean>`${sessionsTable.sess} ? 'originalSid' OR ${sessionsTable.sess} ? 'originalUser'`,
    userId: sql<unknown>`${sessionsTable.sess}->'user'->'id'`, role: sql<unknown>`${sessionsTable.sess}->'user'->'role'`,
    issuedAt: sql<unknown>`${sessionsTable.sess}->'issued_at'` }).from(sessionsTable).where(eq(sessionsTable.sid, sid)).for("share");
  if (!session || session.owner !== actor.id || session.userId !== actor.id || session.role !== actor.role || session.impersonated
    || session.expire.getTime() <= Date.now() || typeof session.issuedAt !== "number" || !Number.isSafeInteger(session.issuedAt) || session.issuedAt <= 0 || session.issuedAt > Date.now() || isAbsoluteSessionExpired(session.issuedAt)) return deny();
  return actor;
}
export async function outboxOperatorReceipt(tx: AuditTransaction, actorId: number, job: OperatorJob, action: "retry" | "cancel", reason: string, requestKey: string, fingerprint: string) {
  await tx.execute(sql`INSERT INTO legacy_outbox_operator_receipts(request_key,actor_user_id,outbox_id,action,reason_code,expected_hash)
    VALUES(${requestKey}::uuid,${actorId},${job.id}::uuid,${action},${reason},${fingerprint})`);
  await writeAuditInTransaction(tx, actorId, "legacy_outbox_operator", "notification_outbox", undefined,
    { operationId: job.id, action, reasonCode: reason, requestKey, expectedHash: fingerprint });
}
