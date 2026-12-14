/**
 * validate-profile.ts — smoke-test buildStudentProfile without claiming/running.
 *
 * Usage:
 *   pnpm --filter @workspace/portal-automation-worker run validate-profile -- --id <submission_id>
 *
 * Exit codes:
 *   0 — all 4 doc slots filled (photo, passport, transcript, diploma)
 *   2 — one or more slots missing (check output for detail)
 *   1 — error (submission not found, profile build threw, etc.)
 */

import { and, eq, isNull } from "drizzle-orm";
import { db, pool, portalSubmissionsTable as jobs } from "@workspace/db";
import { bindDiagnosticDryRun, resolveAdapterKey, getPortalExecutionVerification, buildProfileFromApplication, cleanupPortalProfile } from "@workspace/portal-runner";

const args = process.argv.slice(2);
const idArg = args.findIndex((a) => a === "--id");
const submissionId = idArg !== -1 ? parseInt(args[idArg + 1] ?? "", 10) : NaN;

if (!Number.isSafeInteger(submissionId) || submissionId <= 0 || String(submissionId) !== args[idArg+1]) {
  console.error("Usage: validate-profile -- --id <submission_id>");
  process.exit(1);
}

try {
  const [job] = await db.select({applicationId:jobs.applicationId, key:jobs.universityKey}).from(jobs)
    .where(and(eq(jobs.id, submissionId), isNull(jobs.organizationId), isNull(jobs.deletedAt)));
  if (!job) throw new Error("PORTAL_JOB_UNAVAILABLE");
  const {adapterKey, routedVia} = await resolveAdapterKey(job.key);
  const verified = await getPortalExecutionVerification({universityKey:routedVia ?? job.key, adapterKey});
  if (!verified?.binding) throw new Error("PORTAL_VERIFICATION_REQUIRED");
  const check = await bindDiagnosticDryRun(job.applicationId, job.key, verified.binding);
  const result = await buildProfileFromApplication(job.applicationId, check);
  try {
    console.log("[validate-profile]", {
      filled: result.filledSlots.length,
      missing: result.missingSlots.length,
      failed: Object.keys(result.downloadErrors).length,
    });
    process.exitCode = result.missingSlots.length ? 2 : 0;
  } finally {
    await cleanupPortalProfile(result.tempDir);
  }
} catch {
  console.error("[validate-profile] Validation failed");
  process.exitCode = 1;
} finally {
  await pool.end();
}
