/**
 * Safely reconcile explicitly supplied application IDs against passport data.
 *
 * This script never queues or submits a portal application. It only runs the
 * read-only preflight and requests student review. An Inquiry application is
 * parked in Missing Documents only when files are actually missing; identity
 * conflicts and confirmation requests are reported separately. Output contains IDs and field names only (no PII).
 *
 * Usage:
 *   pnpm --filter @workspace/api-server exec tsx \
 *     scripts/reconcile-portal-passport-identities.ts 2866 2869 2879
 */
import { prepareApplicationPortalPreflight } from "../src/lib/portalApplicationPreflight.js";
import { parkApplicationInMissingDocsStage } from "../src/lib/mandatoryDocs.js";

const applicationIds = process.argv.slice(2).map(Number);
if (
  applicationIds.length === 0 || applicationIds.length > 100 ||
  new Set(applicationIds).size !== applicationIds.length ||
  applicationIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
) {
  throw new Error("Provide 1 to 100 distinct positive application IDs");
}

for (const applicationId of applicationIds) {
  try {
    const result = await prepareApplicationPortalPreflight({
      applicationId,
      adapterKey: "sit",
      actorUserId: null,
      ip: "passport-identity-reconciliation",
      autoEnrich: true,
    });
    const parked = !result.ready && result.missingDocuments.length > 0
      ? await parkApplicationInMissingDocsStage(applicationId)
      : false;
    console.log(JSON.stringify({
      applicationId,
      status: result.ready ? "ready" : result.missingDocuments.length > 0 ? "missing_documents" : "review_required",
      parked,
      autoFilledFields: result.autoFilledFields,
      missingFields: result.missingFields,
      incompatibleFields: result.incompatibleFields.map((issue) => issue.field),
      warnings: result.enrichmentWarnings,
    }));
  } catch (error) {
    console.log(JSON.stringify({
      applicationId,
      status: "error",
      category: "preflight_failed",
    }));
  }
}
