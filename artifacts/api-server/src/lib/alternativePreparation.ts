import { db, applicationEligibilityReceiptsTable as receipts, applicationsTable, studentsTable, auditLogsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { assessStudentApplicationEligibility, readAlternativeEligibilityCandidates, readEligibilityCatalogs } from "@workspace/portal-runner/admission/applicationEligibilityRepository";
import { prepareAlternativeOffer } from "@workspace/portal-runner/admission/alternativeOffer";
import { ApplicationEligibilityError } from "./applicationEligibilityErrors";
import { currentAlternativeStudentVisibility } from "./alternativeCatalogVisibility";
import { logOperationalError } from "./operationalLog";

export function alternativePreparationEnabled(env: NodeJS.ProcessEnv = process.env) {
  try { return env.APP_BASE_URL === "https://staging.findandstudy.com" && new URL(env.DATABASE_URL ?? "").pathname === "/fasos_staging"; } catch { return false; }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function buildCurrentAlternativeDraft(tx: Tx, application: { id: number; studentId: number; programId: number | null }, previewAt?: string) {
  const now = new Date();
  const assessment = await assessStudentApplicationEligibility(application.studentId, application.programId, tx, true, now);
  if (!assessment.program) throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_NOT_AVAILABLE");
  const visibility = await currentAlternativeStudentVisibility(tx);
  const { candidates, limited } = await readAlternativeEligibilityCandidates(assessment.program, tx, true, visibility);
  const { catalogs } = await readEligibilityCatalogs(tx, true);
  return prepareAlternativeOffer({ applicationId: application.id, studentId: application.studentId, assessment, candidates, limited, catalogs, now, previewAt });
}

/** A DB row lock is the execution lease. A process/connection crash rolls back
 * the claim, attempt and draft together; SKIP LOCKED permits another process
 * to recover it. No actor impersonation, human grant or external IO exists in
 * this command. It can ONLY persist an unshared draft for its creation receipt.
 * Fixed query count, 2s statement / 1s lock limits, one job per drain/process.
 */
let inFlight: Promise<number> | null = null;
export function drainAlternativePreparation(): Promise<number> {
  if (inFlight) return inFlight;
  inFlight = db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout='2s'`);
    await tx.execute(sql`SET LOCAL lock_timeout='1s'`);
    await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout='5s'`);
    const identity = await tx.execute<{ name: string }>(sql`SELECT current_database() AS name`);
    const ownedTest = process.env.STAGING_AUDIT_DISPOSABLE === "1" && process.env.DATABASE_URL === "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local"
      && process.env.ALLOW_LIVE_INTEGRATIONS === "false" && process.env.EMAIL_DELIVERY_DISABLED === "true" && process.env.BACKGROUND_JOBS_ENABLED === "false";
    if (!(identity.rows[0]?.name === "fasos_staging" && alternativePreparationEnabled()) && !(identity.rows[0]?.name === "fasos_apply_local" && ownedTest))
      throw new Error("ALTERNATIVE_PREPARATION_DATABASE_BOUNDARY");
    const found = await tx.execute<{receipt_id:number;application_id:number;student_id:number;program_id:number;attempts:number}>(sql`
      SELECT receipt_id,application_id,student_id,program_id,attempts FROM application_alternative_preparations
      WHERE status='queued' AND next_attempt_at<=now() ORDER BY next_attempt_at,receipt_id FOR UPDATE SKIP LOCKED LIMIT 1`);
    const job = found.rows[0];
    if (!job) return 0;
    await tx.execute(sql`UPDATE application_alternative_preparations SET attempts=attempts+1 WHERE receipt_id=${job.receipt_id}`);
    await tx.execute(sql`SAVEPOINT alternative_preparation_work`);
    let status: "ready" | "empty" | "limited" | "cancelled" | "dead" | "queued", reason: string, contentHash: string | null = null;
    try {
      const [source] = await tx.select({ purpose:receipts.purpose,decision:receipts.decision }).from(receipts)
        .where(and(eq(receipts.id,job.receipt_id),eq(receipts.applicationId,job.application_id),eq(receipts.studentId,job.student_id))).for("share");
      const [application] = await tx.select({ id:applicationsTable.id,studentId:applicationsTable.studentId,programId:applicationsTable.programId,stage:applicationsTable.stage })
        .from(applicationsTable).innerJoin(studentsTable,eq(studentsTable.id,applicationsTable.studentId))
        .where(and(eq(applicationsTable.id,job.application_id),eq(applicationsTable.studentId,job.student_id),eq(applicationsTable.programId,job.program_id),
          isNull(applicationsTable.deletedAt),isNull(studentsTable.deletedAt))).for("share");
      if (source?.purpose!=="creation" || source.decision!=="review_required" || application?.stage!=="eligibility_review") {
        status="cancelled";reason="case_changed";
        await tx.execute(sql`UPDATE application_alternative_preparations SET status=${status},reason=${reason},completed_at=now() WHERE receipt_id=${job.receipt_id}`);
      } else {
        const draft = await buildCurrentAlternativeDraft(tx,application);
        status=draft.alternativeOffer.searchLimited?"limited":draft.publishable?"ready":"empty";
        reason=status==="ready"?"prepared":status==="limited"?"search_limit":"no_alternatives";
        contentHash=draft.contentHash;
        await tx.execute(sql`UPDATE application_alternative_preparations SET status=${status},reason=${reason},completed_at=now(),
          snapshot=${JSON.stringify(draft.snapshot)}::jsonb,content_hash=${contentHash} WHERE receipt_id=${job.receipt_id}`);
      }
      await tx.execute(sql`RELEASE SAVEPOINT alternative_preparation_work`);
    } catch {
      // Do not retain provider/SQL/error text or student answers in error logs.
      await tx.execute(sql`ROLLBACK TO SAVEPOINT alternative_preparation_work`);
      status=job.attempts+1>=6?"dead":"queued";
      reason=status==="dead"?"retry_exhausted":"retryable_failure";
      await tx.execute(sql`UPDATE application_alternative_preparations SET status=${status},reason=${reason},
        completed_at=CASE WHEN ${status}='dead' THEN now() ELSE NULL END,
        next_attempt_at=now()+make_interval(secs=>${Math.min(300,15*2**job.attempts)}) WHERE receipt_id=${job.receipt_id}`);
    }
    // Audit failure rolls back ALL effects. It cannot yield an unaudited draft.
    await tx.insert(auditLogsTable).values({userId:null,action:"application_alternative_prepared",resource:"application",resourceId:job.application_id,
      changes:JSON.stringify({receiptId:job.receipt_id,status,reason,contentHash,executor:"providerless_preparation_v1",authorizationEffect:"NONE",communicationAuthorized:false})});
    return 1;
  }).finally(()=>{inFlight=null;});
  return inFlight;
}

/** Dedicated providerless worker; does not enable general schedulers. */
export function startAlternativePreparation() {
  if (!alternativePreparationEnabled()) return async () => {};
  let stopped=false;
  const tick=()=>{if(!stopped) void drainAlternativePreparation().catch(error=>logOperationalError("http.request_failed",error));};
  const timer=setInterval(tick,15000);timer.unref();tick();
  return async()=>{if(stopped)return;stopped=true;clearInterval(timer);await inFlight?.catch(()=>undefined);};
}

/** Only called AFTER current human application/student/agency/branch checks.
 * Student reads never call this. Drafts confer no publication authority. */
export async function readAlternativePreparation(tx: Tx, applicationId: number) {
  const result=await tx.execute<{status:string;attempts:number;completed_at:Date|null;reason:string|null;content_hash:string|null;snapshot:Record<string,unknown>|null}>(sql`
    SELECT status,attempts,completed_at,reason,content_hash,snapshot FROM application_alternative_preparations WHERE application_id=${applicationId} LIMIT 1`);
  return result.rows[0]??null;
}
