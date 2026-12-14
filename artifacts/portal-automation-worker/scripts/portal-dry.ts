/**
 * portal-dry.ts — LOCAL dry-test CLI for portal submissions.
 *
 * Runs the SAME production adapter (lib/portal-adapters) the worker uses, via
 * the SAME runner orchestration (lib/portal-runner runSubmission) — but forces:
 *   - doSubmit = FALSE  (mode="dry": never performs the real final submit)
 *   - headless = FALSE  (visible browser, so it can be driven from a Mac on a
 *                        residential IP without Cloudflare / bot blocking)
 *
 * It pulls the student + documents from the DB/CRM exactly like the worker
 * (buildProfileFromApplication reuses the worker's profile-building core) and
 * resolves portal credentials DB-first with .env fallback (resolvePortalCreds).
 *
 * Usage:
 *   pnpm portal:dry <universityKey> <applicationId>
 *   pnpm portal:dry sabanci 2054
 *
 * Output: the full SubmitResult JSON + run meta + step logs. Expected terminal
 * states for a healthy dry run are `alreadyExists` or `dryReachedFinal`.
 *
 * Exit codes:
 *   0  — dry run completed (any SubmitResult)
 *   1  — bad args / no adapter / profile build / credential / run error
 */

import { resolveAdapterByKey } from "@workspace/portal-adapters";
import {
  runSubmission, bindDiagnosticDryRun, cleanupPortalProfile,
  buildProfileFromApplication,
  resolveAdapterKey,
  getPortalExecutionVerification,
} from "@workspace/portal-runner";
import { resolveVerifiedPortalCreds } from "../src/credResolver.js";

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

const [universityKey, appIdRaw] = process.argv.slice(2);

if (!universityKey || !appIdRaw) {
  console.error("Usage: pnpm portal:dry <universityKey> <applicationId>");
  console.error("Example: pnpm portal:dry sabanci 2054");
  process.exit(1);
}

const applicationId = Number(appIdRaw);
if (!Number.isSafeInteger(applicationId) || applicationId <= 0 || String(applicationId) !== appIdRaw) {
  console.error(`Invalid applicationId: "${appIdRaw}" (must be a number)`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(
    `[portal:dry] universityKey=${universityKey} applicationId=${applicationId}` +
    ` — DRY (doSubmit=false), VISIBLE browser (headless=false)`,
  );

  const { adapterKey, routedVia } = await resolveAdapterKey(universityKey);
  const adapter = await resolveAdapterByKey(adapterKey);
  if (!adapter || adapter.key !== adapterKey) throw new Error("PORTAL_ADAPTER_UNAVAILABLE");
  const verification = await getPortalExecutionVerification({
    universityKey: routedVia ?? universityKey,
    adapterKey,
  });
  if (
    verification?.testLoginPassed !== true ||
    verification.binding?.strictDryRunCapable !== true
  ) {
    console.error(
      "[portal:dry] Current Test Login evidence and a strict dry-run adapter are required.",
    );
    process.exit(1);
  }

  const binding = verification.binding;
  const revalidateWorker = await bindDiagnosticDryRun(applicationId, universityKey, binding);
  const profile = await buildProfileFromApplication(applicationId, revalidateWorker);
  try {
    await revalidateWorker();
    const creds = await resolveVerifiedPortalCreds(binding);
    const run = await runSubmission({
      id: Date.now(), universityKey,
      universityName: profile.profile.universityName ?? universityKey, mode: "dry",
    }, profile.profile, profile.files, profile.tempDir, creds, { adapterKey, headless: false, revalidateWorker, diagnosticApplicationId: applicationId });
    console.log("[portal:dry] Complete", {
      dry: run.meta["dryRun"] === true,
      missing: profile.missingSlots.length,
      filled: profile.filledSlots.length,
    });
  } finally {
    await cleanupPortalProfile(profile.tempDir);
  }
}

main().then(() => process.exit(0)).catch(() => {
  console.error("[portal:dry] Verification or execution failed");
  process.exit(1);
});
