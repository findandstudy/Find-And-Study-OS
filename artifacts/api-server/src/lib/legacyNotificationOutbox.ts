import { randomUUID } from "node:crypto";
import { db, pool, usersTable } from "@workspace/db";
import { sql, eq, and, isNull } from "drizzle-orm";
import { agencyMemberSwitches, getEffectivePermissionSet } from "./permissions";
import { notificationPreferenceAllows } from "@workspace/api-zod";
import { scopedNotificationRecipients } from "./notifications/notificationScope";
import { STAFF_ROLES } from "./roles";
import { assertCanAccessStudent } from "./studentAccess";
import type { DispatchContext, DurableNotificationDelivery } from "./notificationDispatcher";
import { writeAuditInTransaction, type AuditTransaction } from "./transactionAudit";
import { logOperationalError } from "./operationalLog";

/** Only persisted, bounded user notifications; executable callbacks and signer delivery stay outside this queue. */
export async function enqueueLegacyNotification(tx: AuditTransaction, context: DispatchContext, kind: "notification" | "application_reconcile" | "student_reconcile" | "document_reconcile" = "notification"): Promise<string> {
  if (!Number.isSafeInteger(context.actorUserId) || context.actorUserId! <= 0 || !/^[a-z][a-z0-9_.]{1,100}$/.test(context.event)
    || context.externalEmail || context.externalEmailFallback) throw new Error("Invalid durable notification intent");
  const payload = JSON.stringify(context, (_key, value) => {
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") throw new Error("Non-serializable notification intent");
    return value;
  });
  if (Buffer.byteLength(payload) > 60_000) throw new Error("Notification intent exceeds limit");
  const id = randomUUID();
  const inserted = await tx.execute(sql`INSERT INTO legacy_notification_outbox(id,kind,actor_user_id,actor_role,payload)
    SELECT ${id}::uuid,${kind},id,role,${payload}::jsonb || jsonb_build_object(
      '_source',jsonb_build_object('branch',branch_id,'agency',managing_agent_id))
    FROM users WHERE id=${context.actorUserId} AND is_active=true AND deleted_at IS NULL RETURNING id`);
  if (!inserted.rowCount) throw new Error("Durable intent actor is inactive");
  return id;
}

export async function enqueueLegacyApplicationReconcile(tx: AuditTransaction, applicationId: number, studentId: number, stage: string, actorUserId: number): Promise<string> {
  return enqueueLegacyNotification(tx,{event:"application.reconcile",title:"",body:"",actorUserId,data:{applicationId,studentId,stage}},"application_reconcile");
}
export async function enqueueLegacyStudentReconcile(tx: AuditTransaction, studentId: number, stage: string, actorUserId: number): Promise<string> {
  return enqueueLegacyNotification(tx,{event:"student.reconcile",title:"",body:"",actorUserId,data:{studentId,stage}},"student_reconcile");
}
export async function enqueueLegacyDocumentReconcile(tx: AuditTransaction, documentId: number, studentId: number, applicationId: number | null, type: string, actorUserId: number, respondingToNoteId: number | null): Promise<string> {
  return enqueueLegacyNotification(tx,{event:"document.reconcile",title:"",body:"",actorUserId,data:{documentId,studentId,applicationId,type,respondingToNoteId}},"document_reconcile");
}

type Job = { id: string; kind: "notification" | "application_reconcile" | "student_reconcile" | "document_reconcile"; actor_user_id: number | null; actor_role: string; payload: DispatchContext & { _source?: { branch:number|null; agency:number|null } }; claim_token: string; attempts: number };

async function actorCanContinue(job: Job): Promise<boolean> {
  if (!job.actor_user_id || job.payload.actorUserId !== job.actor_user_id) return false;
  const [actor] = await db.select().from(usersTable).where(and(eq(usersTable.id,job.actor_user_id),eq(usersTable.isActive,true),isNull(usersTable.deletedAt)));
  if (!actor || actor.role !== job.actor_role) return false;
  const source = job.payload._source;
  if (source && (actor.branchId !== source.branch || actor.managingAgentId !== source.agency)) return false;
  if (!source && actor.role !== "super_admin") return false;
  const documentEvent = job.kind === "document_reconcile" || job.payload.event.startsWith("student.document_");
  const grants = await getEffectivePermissionSet(actor);
  if ((STAFF_ROLES as readonly string[]).includes(actor.role) &&
      ((documentEvent && !grants.has("documents.view")) ||
       (!documentEvent && job.payload.event.startsWith("application.") && !grants.has("applications.view")) ||
       (!documentEvent && job.payload.event.startsWith("student.") && !grants.has("students.view")))) return false;
  if (actor.role === "agent_staff") {
    const permission = job.kind === "document_reconcile" || job.payload.event.startsWith("student.document_") ? "documents"
      : job.kind === "application_reconcile" || job.payload.event.startsWith("application.") ? "applications" : "students";
    if (!agencyMemberSwitches(actor.agentStaffPermissions, actor.permissionOverrides).has(permission)) return false;
  }
  let studentId = job.payload.data?.studentId;
  const path = job.payload.actionUrl?.match(/^\/(?:staff|admin)\/(students|applications)\/(\d+)(?:\/|$)/);
  if (!studentId && path?.[1] === "students") studentId = Number(path[2]);
  const applicationId = job.payload.data?.applicationId ?? (path?.[1] === "applications" ? Number(path[2]) : null);
  if (applicationId != null) {
    if (!Number.isSafeInteger(applicationId) || Number(applicationId) <= 0 ||
        (path?.[1] === "applications" && Number(path[2]) !== applicationId)) return false;
    const result = await pool.query(`SELECT a.student_id, a.agent_id, a.branch_id,
        coalesce(a.assigned_to_id,s.assigned_to_id) as assignee
      FROM applications a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL AND s.branch_id=a.branch_id
      JOIN branches b ON b.id=a.branch_id AND b.archived_at IS NULL
      WHERE a.id=$1 AND a.deleted_at IS NULL AND s.agent_id IS NOT DISTINCT FROM a.agent_id`, [applicationId]);
    const row = result.rows[0];
    if (!row || (studentId != null && studentId !== row.student_id)) return false;
    if ((STAFF_ROLES as readonly string[]).includes(actor.role) && actor.role !== "super_admin" &&
        (actor.branchId !== row.branch_id || (row.assignee !== actor.id &&
          !grants.has(row.assignee == null ? "records.view_unassigned" : "records.view_others")))) return false;
    studentId = row.student_id;
  }
  if (studentId != null) {
    if (!Number.isSafeInteger(studentId) || Number(studentId) <= 0 ||
        (path?.[1] === "students" && Number(path[2]) !== studentId)) return false;
    return (await assertCanAccessStudent({user:actor} as any,Number(studentId), documentEvent ? "document" : "profile")).ok;
  }
  return job.kind === "notification";
}

async function documentBindingCurrent(data: Record<string,unknown> | undefined, reviewer?: number | null): Promise<boolean> {
  if (!Number.isSafeInteger(data?.documentId) || !Number.isSafeInteger(data?.studentId)) return false;
  const result=await pool.query(`SELECT d.id FROM documents d JOIN students s ON s.id=d.student_id WHERE d.id=$1 AND d.student_id=$2
    AND d.application_id IS NOT DISTINCT FROM $3::integer AND d.deleted_at IS NULL AND s.deleted_at IS NULL
    AND ($4::boolean = false OR (d.status='approved' AND d.reviewed_by=$5 AND d.type=$6))`,
    [data!.documentId,data!.studentId,data!.applicationId??null,reviewer !== undefined,reviewer??null,data!.type??null]);
  return !!result.rowCount;
}

async function reconcileApplication(job: Job): Promise<void> {
  const data=job.payload.data;
  if (!Number.isSafeInteger(data?.applicationId) || !Number.isSafeInteger(data?.studentId) || typeof data?.stage!=="string") throw new Error("Invalid application intent");
  const {rows}=await pool.query(`SELECT a.id,a.student_id,a.stage,a.university_id,a.university_name FROM applications a
    JOIN students s ON s.id=a.student_id WHERE a.id=$1 AND a.student_id=$2 AND a.stage=$3 AND a.deleted_at IS NULL AND s.deleted_at IS NULL`,[data!.applicationId,data!.studentId,data!.stage]);
  const app=rows[0]; if (!app) return;
  const {maybeReconcileVisaApplication}=await import("./visaPreparation/lifecycle");
  const {maybeEnqueuePortalSubmission}=await import("./portalAutoTrigger");
  const {maybeFanOutSitStudentForApplication}=await import("../routes/portalAutomation");
  await maybeReconcileVisaApplication(app.id,job.actor_user_id!);
  await maybeEnqueuePortalSubmission({applicationId:app.id,studentId:app.student_id,newStage:app.stage,universityId:app.university_id,universityName:app.university_name,actorUserId:job.actor_user_id!});
  await maybeFanOutSitStudentForApplication(app.id,job.actor_user_id!);
}

function delivery(job: Job): DurableNotificationDelivery {
  return {
    operationId: job.id,
    async claimExternal(userId, channel, destination) {
      // Dispatch can spend time rendering templates. Revalidate the original
      // actor and the proposed recipient again immediately before a claim.
      const ctx = job.payload;
      if (!destination || job.kind !== "notification" || userId === job.actor_user_id ||
          (ctx.recipientUserIds !== undefined && (!Array.isArray(ctx.recipientUserIds) ||
            !ctx.recipientUserIds.includes(userId))) || !await actorCanContinue(job) ||
          (ctx.data?.documentId != null && !await documentBindingCurrent(ctx.data))) return false;
      const [allowed] = await scopedNotificationRecipients(ctx,[userId]);
      if (!allowed || !notificationPreferenceAllows(ctx.event,allowed.notificationPreferences) ||
          !notificationPreferenceAllows(ctx.event,allowed.notificationPreferences,channel)) return false;
      return db.transaction(async tx => {
        const claimed = await tx.execute(sql`INSERT INTO legacy_notification_delivery_claims(outbox_id,user_id,channel)
          SELECT id,${userId},${channel} FROM legacy_notification_outbox
          WHERE id=${job.id}::uuid AND status='running' AND claim_token=${job.claim_token}::uuid AND lease_until>clock_timestamp()
            AND EXISTS (SELECT 1 FROM users u WHERE u.id=${userId} AND u.is_active AND u.deleted_at IS NULL
              AND u.role=${allowed.role} AND u.branch_id IS NOT DISTINCT FROM ${allowed.branchId}
              AND u.managing_agent_id IS NOT DISTINCT FROM ${allowed.managingAgentId}
              AND ${channel === "email" ? sql`u.email` : sql`u.phone_e164`}=${destination}
              AND u.notification_preferences IS NOT DISTINCT FROM ${allowed.notificationPreferences == null ? null : JSON.stringify(allowed.notificationPreferences)}::jsonb FOR SHARE)
          ON CONFLICT DO NOTHING RETURNING outbox_id`);
        if (!claimed.rowCount) return false;
        await writeAuditInTransaction(tx,job.actor_user_id,"legacy_outbox_external_attempt","notification_delivery",userId,{operationId:job.id,channel});
        return true;
      });
    },
    async outcome(userId, channel, status) {
      if (status === "attempting" || status === "recorded") return;
      await pool.query(`UPDATE legacy_notification_delivery_claims SET state=$4,outcome=$5
        WHERE outbox_id=$1 AND user_id=$2 AND channel=$3 AND state='attempting'
          AND EXISTS (SELECT 1 FROM legacy_notification_outbox o WHERE o.id=$1
            AND o.status='running' AND o.claim_token=$6 AND o.lease_until>clock_timestamp())`,
        [job.id,userId,channel,status === "unknown" ? "review" : "settled",status,job.claim_token]);
    },
  };
}

let running: Promise<number> | null = null;
/** Lease fencing + unique recipient records recover process crashes without duplicate in-app or automatic uncertain external sends. */
export function drainLegacyNotificationOutbox(options?: { dispatch?: typeof import("./notificationDispatcher").dispatchNotification; limit?: number }): Promise<number> {
  if (running) return running;
  const limit = options?.limit ?? 4;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) return Promise.reject(new Error("Invalid outbox batch size"));
  running = (async () => {
    const dispatch = options?.dispatch ?? (await import("./notificationDispatcher")).dispatchNotification;
    let count = 0;
    for (;count<limit;count++) {
      const token = randomUUID();
      const { rows } = await pool.query<Job>(`WITH candidate AS (
        SELECT id FROM legacy_notification_outbox WHERE (status='queued' AND next_attempt_at<=now()) OR
          (status='running' AND lease_until<now()) ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1
      ) UPDATE legacy_notification_outbox o SET status='running',claim_token=$1,lease_until=now()+interval '90 seconds',attempts=LEAST(attempts+1,8)
        FROM candidate c WHERE o.id=c.id RETURNING o.*`,[token]);
      const job=rows[0]; if (!job) break;
      const heartbeat=setInterval(()=> { void pool.query(`UPDATE legacy_notification_outbox SET lease_until=now()+interval '90 seconds' WHERE id=$1 AND claim_token=$2 AND status='running'`,[job.id,token]).catch(error=>logOperationalError("audit.write_failed",error)); },15_000); heartbeat.unref();
      try {
        if (!await actorCanContinue(job)) {
          await pool.query(`UPDATE legacy_notification_outbox SET status='cancelled',claim_token=NULL,lease_until=NULL,last_error_code='ACTOR_AUTHORITY_CHANGED',completed_at=now() WHERE id=$1 AND claim_token=$2`,[job.id,token]); continue;
        }
        if (job.kind === "document_reconcile") {
          const data=job.payload.data;
          // Old upload jobs cannot approve evidence or fulfill a newly created request.
          // Explicit requests were handled inside the review transaction.
          if (await documentBindingCurrent(data,job.actor_user_id)) {
            const {reEvaluateMandatoryDocs,reEvaluateMandatoryDocsForStudent}=await import("./mandatoryDocs");
            if (data!.applicationId) {
              await reEvaluateMandatoryDocs(data!.applicationId as number,job.actor_user_id);
            } else await reEvaluateMandatoryDocsForStudent(data!.studentId as number,job.actor_user_id);
          }
        } else if (job.kind === "student_reconcile") {
          const data=job.payload.data;
          if (!Number.isSafeInteger(data?.studentId) || typeof data?.stage!=="string") throw new Error("Invalid student intent");
          const current=await pool.query(`SELECT id FROM students WHERE id=$1 AND status=$2 AND deleted_at IS NULL`,[data!.studentId,data!.stage]);
          if (current.rowCount) {
            const {maybeReconcileVisaSubject}=await import("./visaPreparation/lifecycle");
            const {enqueueOnStageChange}=await import("./portalAutoTrigger");
            await maybeReconcileVisaSubject("student",String(data!.studentId),job.actor_user_id!);
            await enqueueOnStageChange({studentId:data!.studentId as number,newStage:data!.stage as string,actorUserId:job.actor_user_id!});
          }
        } else if (job.kind === "application_reconcile") await reconcileApplication(job);
        else if (!job.payload.data?.documentId || await documentBindingCurrent(job.payload.data)) await dispatch(job.payload,{durable:delivery(job)});
        await pool.query(`UPDATE legacy_notification_outbox o SET status=CASE WHEN EXISTS(
          SELECT 1 FROM legacy_notification_delivery_claims c WHERE c.outbox_id=o.id AND c.state IN ('attempting','review')) THEN 'review' ELSE 'done' END,
          claim_token=NULL,lease_until=NULL,completed_at=now(),last_error_code=NULL WHERE id=$1 AND claim_token=$2 AND status='running'`,[job.id,token]);
      } catch (error) {
        logOperationalError("audit.write_failed",error);
        await pool.query(`UPDATE legacy_notification_outbox SET status=CASE WHEN attempts>=8 THEN 'dead' ELSE 'queued' END,
          claim_token=NULL,lease_until=NULL,last_error_code='DISPATCH_FAILED',next_attempt_at=now()+interval '30 seconds' WHERE id=$1 AND claim_token=$2 AND status='running'`,[job.id,token]);
      } finally { clearInterval(heartbeat); }
    }
    return count;
  })().finally(()=>{running=null;});
  return running;
}

let registeredWorkers = 0;
/** Process-local registration is independent from the general scheduler flag.
 * It is not a heartbeat, provider readiness or delivery-success assertion. */
export function legacyNotificationOutboxRuntime() {
  return { workerRegistered: registeredWorkers > 0, inFlight: running !== null };
}
export function startLegacyNotificationOutbox(): () => void {
  // Internal intents only. Email/WhatsApp still pass their existing runtime, consent and sender gates.
  const tick=()=>{ void drainLegacyNotificationOutbox().catch(error=>logOperationalError("audit.write_failed",error)); };
  const timer=setInterval(tick,5_000); timer.unref(); registeredWorkers++; tick();
  let stopped = false;
  return ()=>{ if (stopped) return; stopped = true; clearInterval(timer); registeredWorkers--; };
}
