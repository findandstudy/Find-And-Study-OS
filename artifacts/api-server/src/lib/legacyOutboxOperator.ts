import { createHash } from "node:crypto";
import type { Request } from "express";
import { sql } from "drizzle-orm";
import { lockActorGrants, WriteAuthorityChanged } from "./writeAuthority";
import { SESSION_COOKIE } from "./replitAuth";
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
  // Recheck the direct login, MFA version, branch, live permissions and the
  // signed ceiling while the queue row and its receipt can still roll back.
  try {
    const { actor } = await lockActorGrants(tx, req,
      write ? ["settings.view", "settings.edit"] : ["settings.view"]);
    if (actor.role !== "super_admin") return deny();
    const overrides = actor.permissionOverrides;
    if (overrides != null && (Object.keys(overrides).length > 500 ||
        Object.keys(overrides).some(key => key.length > 120) ||
        Buffer.byteLength(JSON.stringify(overrides)) > 65536)) return deny();
    return { id: actor.id };
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) return deny();
    throw error;
  }
}
export async function outboxOperatorReceipt(tx: AuditTransaction, actorId: number, job: OperatorJob, action: "retry" | "cancel", reason: string, requestKey: string, fingerprint: string) {
  await tx.execute(sql`INSERT INTO legacy_outbox_operator_receipts(request_key,actor_user_id,outbox_id,action,reason_code,expected_hash)
    VALUES(${requestKey}::uuid,${actorId},${job.id}::uuid,${action},${reason},${fingerprint})`);
  await writeAuditInTransaction(tx, actorId, "legacy_outbox_operator", "notification_outbox", undefined,
    { operationId: job.id, action, reasonCode: reason, requestKey, expectedHash: fingerprint });
}
