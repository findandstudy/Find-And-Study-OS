// Targeted recovery for one *queued* job. Never clear a lock, reset
// attempts or requeue a previously dispatched submission.

import os from "node:os";
import { randomUUID } from "node:crypto";
import {
  claimById,
  heartbeat,
  buildStudentProfile,
  runSubmission,
  writebackResult,
  resolveAdapterKey,
  getPortalExecutionVerification, bindPortalExecution, cleanupPortalProfile, PortalDocumentsPending, deferPortalDocuments,
  recordPortalPartnerVerificationReceipt,
  samePortalPartnerVerificationBinding,
} from "@workspace/portal-runner";
import { resolveVerifiedPortalCreds } from "../../portal-automation-worker/src/credResolver.js";

const WORKER_ID = `force-drain-${os.hostname()}-${process.pid}`;

const rawId = process.env.FORCE_SUBMISSION_ID;
if (!rawId) {
  console.error("[force-drain] FORCE_SUBMISSION_ID env var is required (e.g. FORCE_SUBMISSION_ID=3)");
  process.exit(1);
}
const FORCE_ID = Number(rawId);
if (!Number.isSafeInteger(FORCE_ID) || FORCE_ID <= 0 || String(FORCE_ID) !== rawId) {
  console.error(`[force-drain] FORCE_SUBMISSION_ID must be a positive integer`);
  process.exit(1);
}

async function run(): Promise<void> {
  console.log(`[force-drain] Starting — id=${WORKER_ID}, target=submission#${FORCE_ID}`);
  const sub = await claimById(FORCE_ID, WORKER_ID);
  if (!sub) {
    console.error(`[force-drain] claimById returned null — submission #${FORCE_ID} was not picked up.`);
    console.error(`[force-drain] Possible reasons: another worker claimed it, or status/attempts still blocking.`);
    process.exit(1);
  }

  console.log(`[force-drain] Claimed #${sub.id} — uni=${sub.universityKey}, mode=${sub.mode}, attempt=${sub.attempts}/${sub.maxAttempts}`);

  // -------------------------------------------------------------------------
  // Step 5: Heartbeat every 30s (prevents stuck-reset from firing)
  // -------------------------------------------------------------------------
  const hbInterval = setInterval(() => {
    heartbeat(sub.id, WORKER_ID).catch(() => {});
  }, 30_000);

  let verificationBefore: Awaited<ReturnType<typeof getPortalExecutionVerification>> = null;
  let profileDirectory: string | undefined;
  let adapterRunStarted = false;
  let executionUniversityKey = sub.universityKey;
  let executionAdapterKey = sub.adapterKey;
  const dryRunRequestKey = sub.mode === "dry"
    ? `dry-run:${sub.id}:${randomUUID()}`
    : null;

  try {
    // -----------------------------------------------------------------------
    // Step 6: Build student profile + resolve portal credentials
    // -----------------------------------------------------------------------
    const { adapterKey, routedVia } = await resolveAdapterKey(sub.universityKey);
    executionUniversityKey = routedVia ?? sub.universityKey;
    executionAdapterKey = adapterKey;
    verificationBefore = await getPortalExecutionVerification({
      universityKey: executionUniversityKey,
      adapterKey,
    });
    const verified = sub.mode === "dry"
      ? verificationBefore?.testLoginPassed === true && verificationBefore.binding?.strictDryRunCapable === true
      : verificationBefore?.testLoginPassed === true && verificationBefore.strictDryRunPassed === true;
    if (!verified) {
      throw new Error(
        sub.mode === "dry"
          ? "PORTAL_TEST_LOGIN_OR_STRICT_ADAPTER_REQUIRED"
          : "PARTNER_VERIFICATION_REQUIRED",
      );
    }

    console.log(`[force-drain] Resolving credentials — adapterKey=${adapterKey}`);
    const binding = verificationBefore?.binding;
    if (!binding) throw new Error("PORTAL_VERIFICATION_REQUIRED");
    const revalidateWorker = await bindPortalExecution(sub, WORKER_ID, binding, sub.mode);
    const profileResult = await buildStudentProfile(sub.id, revalidateWorker);
    profileDirectory = profileResult.tempDir;
    await revalidateWorker();
    const creds = await resolveVerifiedPortalCreds(binding);
    adapterRunStarted = true;
    const runResult = await runSubmission(sub, profileResult.profile, profileResult.files, profileResult.tempDir, creds, { adapterKey, revalidateWorker });

    if (sub.mode === "dry" && runResult.meta["dryRun"] === true) {
      const verificationAfter = await getPortalExecutionVerification({
        universityKey: executionUniversityKey,
        adapterKey: executionAdapterKey,
      });
      if (
        !verificationBefore?.binding ||
        !samePortalPartnerVerificationBinding(
          verificationBefore.binding,
          verificationAfter?.binding ?? null,
        )
      ) {
        throw new Error("STRICT_DRY_RUN_BINDING_CHANGED");
      }
      await recordPortalPartnerVerificationReceipt({
        binding: verificationBefore.binding,
        verificationType: "STRICT_DRY_RUN",
        outcome: "PASSED",
        requestKey: dryRunRequestKey!,
        performedBy: sub.enqueuedBy,
        applicationId: sub.applicationId,
        portalSubmissionId: sub.id,
        evidence: {
          mode: "dry",
          status: "dry_run",
          mutationBoundary: "strict",
          executor: "force-drain-one",
        },
      });
    }

    // -----------------------------------------------------------------------
    // Step 8: Write back result to DB + update application stage
    // -----------------------------------------------------------------------
    await writebackResult(sub.id, runResult, undefined, WORKER_ID);

    const status = runResult.meta["dryRun"]
      ? "dry_run"
      : runResult.result.submitted
        ? "submitted"
        : runResult.result.alreadyExists
          ? "already_exists"
          : runResult.result.programMissing
            ? "program_missing"
            : "failed";

    console.log(`\n[force-drain] === RESULT ===`);
    console.log(`[force-drain] #${sub.id} → ${status}`);
  } catch (err) {
    if (err instanceof PortalDocumentsPending) {
      await deferPortalDocuments(sub, WORKER_ID);
      return;
    }
    const msg = "PORTAL_EXECUTION_FAILED";
    if (sub.mode === "dry" && adapterRunStarted && verificationBefore?.binding) {
      const verificationAfter = await getPortalExecutionVerification({
        universityKey: executionUniversityKey,
        adapterKey: executionAdapterKey,
      }).catch(() => null);
      if (samePortalPartnerVerificationBinding(
        verificationBefore.binding,
        verificationAfter?.binding ?? null,
      )) {
        await recordPortalPartnerVerificationReceipt({
          binding: verificationBefore.binding,
          verificationType: "STRICT_DRY_RUN",
          outcome: "FAILED",
          requestKey: dryRunRequestKey!,
          performedBy: sub.enqueuedBy,
          failureCode: "STRICT_DRY_RUN_FAILED",
          applicationId: sub.applicationId,
          portalSubmissionId: sub.id,
          evidence: {
            mode: "dry",
            status: "failed",
            mutationBoundary: "strict",
            executor: "force-drain-one",
          },
        }).catch(() => undefined);
      }
    }
    console.error(`[force-drain] Adapter threw: ${msg}`);
    await writebackResult(sub.id, null, msg, WORKER_ID).catch(() => {});
  } finally {
    clearInterval(hbInterval);
    if (profileDirectory) await cleanupPortalProfile(profileDirectory);
  }

  console.log(`[force-drain] Done.`);
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[force-drain] Execution failed");
    process.exit(1);
  });
