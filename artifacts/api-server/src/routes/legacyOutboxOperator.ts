import { crmAction } from "../lib/auth";
import { Router, type IRouter } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../lib/auth";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { backgroundJobsEnabled } from "../lib/backgroundJobs";
import { legacyNotificationOutboxRuntime } from "../lib/legacyNotificationOutbox";
import { lockOutboxOperator, outboxActions, outboxFingerprint, outboxOperatorReceipt, OutboxOperatorError, type OperatorJob } from "../lib/legacyOutboxOperator";

const router: IRouter = Router();
const windowMs = 15 * 60000;
const limit = rateLimit({ windowMs, max: 90, store: new PgRateLimitStore(windowMs, "outbox-operator"), keyGenerator: req => `user:${req.user!.id}`, standardHeaders: true, legacyHeaders: false });
const statuses = z.enum(["dead", "review", "queued", "running", "done", "cancelled"]);
const uuid = z.string().uuid().transform(value => value.toLowerCase());
const command = z.object({ requestKey: uuid, expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(["retry", "cancel"]), reasonCode: z.enum(["TRANSIENT_FAILURE_REVIEWED", "NO_LONGER_REQUIRED", "MANUAL_RECONCILIATION_REQUIRED"]), confirm: z.literal(true) }).strict();
const fields = sql`o.id,o.kind,o.status,o.attempts,o.created_at,o.next_attempt_at,o.completed_at,
  CASE WHEN o.last_error_code IN ('DISPATCH_FAILED','ACTOR_AUTHORITY_CHANGED','OPERATOR_CANCELLED') THEN o.last_error_code ELSE NULL END AS last_error_code,
  (SELECT count(*)::int FROM legacy_notification_delivery_claims c WHERE c.outbox_id=o.id) AS claims,
  (SELECT count(*)::int FROM legacy_notification_delivery_claims c WHERE c.outbox_id=o.id AND c.state IN ('attempting','review')) AS ambiguous`;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function limits(tx: Tx) { await tx.execute(sql`SET LOCAL statement_timeout='5s'`); await tx.execute(sql`SET LOCAL lock_timeout='2s'`); }
const conflict = (): never => { throw new OutboxOperatorError(409, "OUTBOX_CONTEXT_CHANGED"); };
function view(job: OperatorJob, retried: boolean) {
  return { id: job.id, kind: job.kind, status: job.status, attempts: job.attempts, createdAt: job.created_at, nextAttemptAt: job.next_attempt_at,
    completedAt: job.completed_at, errorCode: job.last_error_code, externalClaims: job.claims, ambiguousClaims: job.ambiguous,
    expectedHash: outboxFingerprint(job), actions: outboxActions(job).filter(action => action !== "retry" || !retried) };
}
router.get("/admin/notification-outbox", crmAction("settings.view"), requireAuth, limit, async (req, res, next): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const query = z.object({ status: statuses.default("dead"), cursor: uuid.optional() }).strict().safeParse(req.query);
  if (!query.success) { res.status(400).json({ error: "OUTBOX_INVALID_INPUT" }); return; }
  try {
    const result = await db.transaction(async tx => {
      await limits(tx); await lockOutboxOperator(req, tx, false);
      // Bounded keyset pagination. UUID order is intentionally stable, not an
      // assertion of chronological sequence. No message/contact/payload leaks.
      const rows = await tx.execute(sql`SELECT ${fields},EXISTS(SELECT 1 FROM legacy_outbox_operator_receipts r WHERE r.outbox_id=o.id AND r.action='retry') AS retried
        FROM legacy_notification_outbox o WHERE o.status=${query.data.status}
        ${query.data.cursor ? sql`AND o.id > ${query.data.cursor}::uuid` : sql``} ORDER BY o.id LIMIT 26`);
      const jobs = rows.rows as unknown as Array<OperatorJob & { retried: boolean }>;
      return { rows: jobs.slice(0,25).map(job => view(job,job.retried)), nextCursor: jobs.length>25 ? jobs[24].id : null,
        ...legacyNotificationOutboxRuntime(), generalSchedulersEnabled: backgroundJobsEnabled(), ordering: "operation_id", reconciliationRequired: true };
    });
    res.json(result);
  } catch (error) { if (error instanceof OutboxOperatorError) res.status(error.status).json({ error: error.code }); else next(error); }
});
router.post("/admin/notification-outbox/:id/command", crmAction("settings.edit"), requireAuth, limit, async (req, res, next): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const id = uuid.safeParse(req.params.id), input = command.safeParse(req.body);
  if (!id.success || !input.success || (input.data.action === "retry") !== (input.data.reasonCode === "TRANSIENT_FAILURE_REVIEWED")) {
    res.status(400).json({ error: "OUTBOX_INVALID_INPUT" }); return;
  }
  try {
    const result = await db.transaction(async tx => {
      await limits(tx);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'outbox-command:'+req.user!.id+':'+input.data.requestKey},0))`);
      const actor = await lockOutboxOperator(req, tx, true);
      // A permission or session can expire while a concurrent request holds
      // this idempotency key. The same authority is required for replays.
      const previous = await tx.execute(sql`SELECT outbox_id,action,reason_code,expected_hash FROM legacy_outbox_operator_receipts WHERE actor_user_id=${actor.id} AND request_key=${input.data.requestKey}::uuid`);
      if (previous.rows.length) {
        const p=previous.rows[0]; if (p.outbox_id!==id.data || p.action!==input.data.action || p.reason_code!==input.data.reasonCode || p.expected_hash!==input.data.expectedHash) return conflict();
        return { operationId:id.data, action:input.data.action, replay:true };
      }
      // Fence the worker claim and any external-claim insertion before reading
      // current state. Never take over a live or expired running lease here.
      const locked=await tx.execute(sql`SELECT id FROM legacy_notification_outbox WHERE id=${id.data}::uuid FOR UPDATE`);
      if (!locked.rows.length) throw new OutboxOperatorError(404,"OUTBOX_NOT_FOUND");
      const rows=await tx.execute(sql`SELECT ${fields} FROM legacy_notification_outbox o WHERE o.id=${id.data}::uuid`);
      const job=rows.rows[0] as unknown as OperatorJob;
      if (outboxFingerprint(job)!==input.data.expectedHash || !outboxActions(job).includes(input.data.action)) return conflict();
      if (input.data.action==="retry") {
        const old=await tx.execute(sql`SELECT id FROM legacy_outbox_operator_receipts WHERE outbox_id=${id.data}::uuid AND action='retry' LIMIT 1`);
        if(old.rows.length) return conflict();
        // Keep attempts=8: only ONE explicit extra attempt; a failed worker
        // attempt returns to dead. Existing worker revalidates original actor,
        // recipients, preferences and provider policy immediately before work.
        await tx.execute(sql`UPDATE legacy_notification_outbox SET status='queued',next_attempt_at=now(),completed_at=NULL,last_error_code=NULL WHERE id=${id.data}::uuid`);
      } else await tx.execute(sql`UPDATE legacy_notification_outbox SET status='cancelled',completed_at=now(),last_error_code='OPERATOR_CANCELLED' WHERE id=${id.data}::uuid`);
      await outboxOperatorReceipt(tx,actor.id,job,input.data.action,input.data.reasonCode,input.data.requestKey,input.data.expectedHash);
      return { operationId:id.data,action:input.data.action,replay:false };
    });
    res.json(result);
  } catch (error) { if(error instanceof OutboxOperatorError) res.status(error.status).json({error:error.code});else next(error); }
});
export default router;
