import { and, eq, sql } from "drizzle-orm";
import { applicationsTable, db, portalLifecycleObservationsTable as observations } from "@workspace/db";
import { lockPortalStatusLease, type PortalStatusLease } from "./portalLifecycleObservationStore";
import { referenceDigest } from "./portalLifecycleObservation";
import {
  parseVerifiedApplicationNumber,
  planUniversityApplicationIdSync,
  type VerifiedUniversityApplicationNumber,
} from "@workspace/portal-adapters";

export type PortalApplicationReferenceSyncOutcome =
  | "set"
  | "unchanged"
  | "invalid"
  | "conflict"
  | "concurrent_conflict"
  | "application_not_found";

/**
 * Stores only a semantically proven university application number. Existing
 * non-empty values are never overwritten; a disagreement is surfaced to the
 * review flow instead of silently choosing one identifier.
 */
export async function syncVerifiedPortalApplicationNumber(input: {
  applicationId: number;
  submissionId: number;
  observationId: number;
  observationHash: string;
  lease: PortalStatusLease;
  verifiedApplicationNumber: VerifiedUniversityApplicationNumber | null;
}): Promise<PortalApplicationReferenceSyncOutcome> {
  const parsed = parseVerifiedApplicationNumber(input.verifiedApplicationNumber);
  if (!parsed.ok) return "invalid";

  return db.transaction(async tx => {
    await lockPortalStatusLease(tx, input.lease, input);
    const [receipt] = await tx.select({ id: observations.id }).from(observations)
      .where(and(
        eq(observations.id, input.observationId), eq(observations.applicationId, input.applicationId),
        eq(observations.submissionId, input.submissionId), eq(observations.adapterKey, input.lease.adapterKey),
        eq(observations.observationHash, input.observationHash), eq(observations.identityVerified, true),
        sql`${observations.evidence}->>'referenceDigest' = ${referenceDigest(input.submissionId, input.applicationId, parsed.value)}`,
      )).for("share");
    if (!receipt) return "invalid" as const;

    const [application] = await tx
      .select({
        universityApplicationId: applicationsTable.universityApplicationId,
      })
      .from(applicationsTable)
      .where(eq(applicationsTable.id, input.applicationId))
      .limit(1);
    if (!application) return "application_not_found";

    const plan = planUniversityApplicationIdSync(
      application.universityApplicationId,
      parsed.value,
    );
    if (plan.action === "conflict") return "conflict";
    if (plan.action === "skip") return "unchanged";

    const updated = await tx
      .update(applicationsTable)
      .set({ universityApplicationId: plan.value, updatedAt: new Date() })
      .where(
        and(
          eq(applicationsTable.id, input.applicationId),
          sql`(${applicationsTable.universityApplicationId} IS NULL OR btrim(${applicationsTable.universityApplicationId}) = '')`,
        ),
      )
      .returning({ id: applicationsTable.id });
    return updated.length > 0 ? "set" : "concurrent_conflict";
  });
}
