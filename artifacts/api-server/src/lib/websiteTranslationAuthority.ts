import type { Request } from "express";
import { db, auditLogsTable, usersTable, branchesTable, websiteTranslationJobsTable as jobs, settingsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { checkSessionPackage } from "./crmCeiling";
import { lockActorGrants, WriteAuthorityChanged } from "./writeAuthority";
import { readWebsiteAiSettings } from "./websiteAiContentPolicy";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TranslationLease = {
  id: number;
  batchId: string;
  workerId: string;
  generation: string;
  phase: "translate" | "publish";
  attempts: number;
  kind: string;
  entityId: number;
  locale: string;
  createdBy: number;
  reviewedBy: number | null;
  generatedPageId: number | null;
  generatedDigest: string | null;
};

export type WebsiteAuthority = { request: Request } | { lease: TranslationLease };

export async function lockWebsiteAdmin(tx: Tx, id: number, request?: Request) {
  if (request) {
    if (request.apiTokenAuth || request.headers.authorization || request.user?.id !== id)
      throw new WriteAuthorityChanged();
    const { actor } = await lockActorGrants(tx, request, []);
    if (actor.role !== "admin" && actor.role !== "super_admin") throw new WriteAuthorityChanged();
    return actor.role;
  }
  // Deferred work has no browser session. Never use an earlier role snapshot
  // or assume that a recorded reviewer is still an active administrator.
  const [actor] = await tx.select().from(usersTable).where(and(
    eq(usersTable.id, id), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
  )).for("share");
  if (!actor || (actor.role !== "admin" && actor.role !== "super_admin")) throw new WriteAuthorityChanged();
  if (actor.role === "admin") {
    if (!actor.branchId) throw new WriteAuthorityChanged();
    const [branch] = await tx.select({ id: branchesTable.id }).from(branchesTable)
      .where(and(eq(branchesTable.id, actor.branchId), isNull(branchesTable.archivedAt))).for("share");
    if (!branch) throw new WriteAuthorityChanged();
  }
  const access = await checkSessionPackage(tx, actor, false);
  if (access && access.accessMode !== "approved") throw new WriteAuthorityChanged();
  return actor.role;
}

// A retry can use the same worker ID. Use the full PostgreSQL lease timestamp
// (microseconds, no JS Date truncation) together with the attempt number.
export function currentTranslationLease(lease: TranslationLease) {
  return and(eq(jobs.id, lease.id), eq(jobs.batchId, lease.batchId), eq(jobs.workerId, lease.workerId),
    eq(jobs.status, lease.phase === "publish" ? "publishing" : "processing"),
    eq(jobs.attempts, lease.attempts), eq(jobs.kind, lease.kind), eq(jobs.entityId, lease.entityId),
    eq(jobs.locale, lease.locale), eq(jobs.createdBy, lease.createdBy),
    sql`extract(epoch from ${jobs.leasedAt})::text = ${lease.generation}`,
    sql`${jobs.leaseExpiresAt} > clock_timestamp()`,
    sql`${jobs.reviewedBy} is not distinct from ${lease.reviewedBy}`,
    sql`${jobs.generatedPageId} is not distinct from ${lease.generatedPageId}`,
    sql`${jobs.generatedDigest} is not distinct from ${lease.generatedDigest}`);
}

type DraftRequest = Pick<typeof jobs.$inferSelect, "id" | "createdBy" | "batchId" | "kind" | "entityId" | "locale">;

// A service loop cannot create this receipt. The direct admin request and
// the queue item are recorded in one transaction, including manual retries.
export function draftRequestReceipt(job: DraftRequest) {
  return {
    action: "website_translation_manual_request", resource: "website_translation_job",
    resourceId: job.id, userId: job.createdBy,
    changes: JSON.stringify({ batchId: job.batchId, kind: job.kind, entityId: job.entityId, locale: job.locale }),
  };
}

// Review and permission to publish are separate human actions. A receipt for
// another revision or a previous review of the same page cannot be reused.
export function publicationReceipt(job: typeof jobs.$inferSelect, action: "approve" | "publish", userId: number) {
  if (!job.reviewedAt || !job.reviewedBy || !job.generatedPageId || !job.generatedDigest ||
      (action === "approve" && job.reviewedBy !== userId)) throw new Error("APPROVAL_MISSING");
  return {
    action: "website_translation_authorized_" + action, resource: "website_translation_job",
    resourceId: job.id, userId,
    changes: JSON.stringify({
      batch: job.batchId, kind: job.kind, entity: job.entityId, locale: job.locale,
      author: job.createdBy, reviewer: job.reviewedBy, reviewedAt: job.reviewedAt.toISOString(),
      page: job.generatedPageId, digest: job.generatedDigest,
    }),
  };
}

async function publicationActor(tx: Tx, job: typeof jobs.$inferSelect, action: "approve" | "publish") {
  const expected = publicationReceipt(job, action, job.reviewedBy!);
  const rows = await tx.select({ id: auditLogsTable.userId }).from(auditLogsTable).where(and(
    eq(auditLogsTable.action, expected.action), eq(auditLogsTable.resource, expected.resource),
    eq(auditLogsTable.resourceId, expected.resourceId), eq(auditLogsTable.changes, expected.changes),
  )).limit(2).for("share");
  if (rows.length !== 1 || !rows[0].id || (action === "approve" && rows[0].id !== job.reviewedBy))
    throw new Error("APPROVAL_MISSING");
  return lockWebsiteAdmin(tx, rows[0].id);
}

export async function lockTranslationLease(tx: Tx, lease: TranslationLease) {
  const [row] = await tx.select().from(jobs).where(currentTranslationLease(lease)).for("update");
  if (!row) throw new Error("TRANSLATION_LEASE_LOST");
  if (lease.phase === "publish") {
    if (!row.reviewedAt || !row.reviewedBy || !row.generatedPageId || !row.generatedDigest)
      throw new Error("APPROVAL_MISSING");
    const role = await publicationActor(tx, row, "approve");
    await publicationActor(tx, row, "publish");
    if (row.createdBy === row.reviewedBy && role !== "super_admin") throw new Error("REVIEWER_REQUIRED");
    return role;
  }
  const expected = draftRequestReceipt(row);
  const [receipt] = await tx.select({ id: auditLogsTable.id }).from(auditLogsTable).where(and(
    eq(auditLogsTable.action, expected.action), eq(auditLogsTable.resource, expected.resource),
    eq(auditLogsTable.userId, expected.userId), eq(auditLogsTable.resourceId, expected.resourceId),
    eq(auditLogsTable.changes, expected.changes),
  )).limit(1).for("share");
  if (!receipt) throw new Error("MANUAL_REQUEST_REQUIRED");
  const role = await lockWebsiteAdmin(tx, row.createdBy);
  const [config] = await tx.select({ flags: settingsTable.featureFlags }).from(settingsTable).limit(1).for("share");
  const policy = readWebsiteAiSettings(config?.flags);
  if (!policy.enabled || row.locale === "en" || !policy.allowedLocales.includes(row.locale) ||
      !policy.allowedKinds.includes(row.kind === "destination" ? "country" : row.kind))
    throw new Error("POLICY_DENIED");
  return role;
}
