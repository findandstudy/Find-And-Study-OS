import crypto from "node:crypto";
import type { Request } from "express";
import { WriteAuthorityChanged } from "./writeAuthority";
import { draftRequestReceipt, lockTranslationLease, lockWebsiteAdmin, currentTranslationLease, type TranslationLease } from "./websiteTranslationAuthority";
import { writeAuditInTransaction } from "./transactionAudit";
import { observeQueueCycle } from "./queueObservations";
import { auditLogsTable, db, integrationsTable, pool, settingsTable, websiteTranslationJobsTable } from "@workspace/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { decryptConfig, isEncrypted } from "./encryption";
import { AiContentService } from "./aiService";
import { readWebsiteAiSettings, websiteQueuedTranslationModelOverride, type WebsiteAiContentSettings } from "./websiteAiContentPolicy";
import { regenerateDetailContentDraft } from "./websiteDetailRegeneration";
import { publishDetailContentDraft, readDetailContentDraft } from "./websiteDetailContent";
import { invalidatePublicCatalogRenderCache } from "./publicCatalogRenderReadModel";

type QueueKind = "destination" | "city" | "university" | "program";
type Claimed = TranslationLease & { id: number; kind: QueueKind; entityId: number; locale: string; attempts: number; createdBy: number; provider: string | null; model: string | null; phase: "translate" | "publish"; reviewedBy: number | null; generatedPageId: number | null; generatedDigest: string | null };

async function settingsAndProvider(job?: Claimed, forceFallback = false) {
  const [row] = await db.select({ featureFlags: settingsTable.featureFlags }).from(settingsTable).limit(1);
  const settings = readWebsiteAiSettings(row?.featureFlags);
  const rows = await db.select().from(integrationsTable).where(inArray(integrationsTable.key, ["openai", "claude"]));
  const preferred = job?.provider === "anthropic" ? "claude" : job?.provider === "openai" ? "openai" : settings.provider;
  const usesCurrentProviderPolicy = settings.provider === "auto" || preferred === settings.provider;
  if (forceFallback && (!settings.enabled || !settings.fallbackModel || settings.fallbackModel === job?.model || !usesCurrentProviderPolicy)) {
    return { settings, service: null, provider: null, model: null };
  }
  const keys = preferred === "openai" ? ["openai"] : preferred === "claude" ? ["claude"] : ["openai", "claude"];
  const canaryBucket = job
    ? Number.parseInt(crypto.createHash("sha256").update(`${job.id}:${job.kind}:${job.entityId}:${job.locale}`).digest("hex").slice(0, 8), 16) % 100
    : 100;
  const configuredModel = usesCurrentProviderPolicy
    ? websiteQueuedTranslationModelOverride(settings, job?.model, canaryBucket, forceFallback)
    : job?.model;
  for (const key of keys) {
    const integration = rows.find(item => item.key === key && item.isEnabled);
    if (!integration) continue;
    const config = decryptConfig(integration.config as Record<string, string>);
    if (!config.apiKey || isEncrypted(config.apiKey)) continue;
    const model = configuredModel || config.model || undefined;
    return { settings, service: new AiContentService({ provider: key === "openai" ? "openai" : "anthropic", apiKey: config.apiKey, model, temperature: settings.temperature, guidance: settings.editorialGuidance || undefined, qualityMode: settings.qualityMode }), provider: key === "openai" ? "openai" : "anthropic", model: model || "provider-default" };
  }
  return { settings, service: null, provider: null, model: null };
}

export async function readWebsiteTranslationProviderStatus(): Promise<{
  configured: boolean;
  provider: string | null;
  model: string | null;
}> {
  const resolved = await settingsAndProvider();
  return {
    configured: resolved.settings.enabled && !!resolved.service,
    provider: resolved.provider,
    model: resolved.model,
  };
}

type Budget = { requests: number; estimatedTokens: number };
type BudgetTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function sumBudget(entries: Array<{ changes: string | null }>): Budget {
  let requests = 0, estimatedTokens = 0;
  for (const entry of entries) {
    let value;
    try { value = JSON.parse(entry.changes ?? "{}"); } catch { throw new Error("BUDGET_EXCEEDED"); }
    const count = value?.requests ?? 1, tokens = value?.estimatedTokens ?? 0;
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(tokens) || tokens < 0)
      throw new Error("BUDGET_EXCEEDED");
    requests += count;
    estimatedTokens += tokens;
  }
  return { requests, estimatedTokens };
}

// Reserve before dispatch, including fallback and retries. A crash or an
// ambiguous provider timeout must not return the same allowance to the pool.
// Direct requests and worker attempts share the same UTC day and lock.
async function reserveBudget(tx: BudgetTx, policy: WebsiteAiContentSettings, cost: Budget,
  actorId: number, operation: string, claim?: Claimed) {
  if (!Number.isSafeInteger(cost.requests) || cost.requests < 1 ||
      !Number.isSafeInteger(cost.estimatedTokens) || cost.estimatedTokens < 0)
    throw new Error("BUDGET_EXCEEDED");
  const [flags] = await tx.select({ value: settingsTable.featureFlags }).from(settingsTable).limit(1).for("share");
  if (!policy.enabled || JSON.stringify(readWebsiteAiSettings(flags?.value)) !== JSON.stringify(policy))
    throw new WriteAuthorityChanged();
  const now = new Date();
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const entries = await tx.select({ changes: auditLogsTable.changes }).from(auditLogsTable)
    .where(and(eq(auditLogsTable.action, "website_ai_content_execute"), gte(auditLogsTable.createdAt, since)));
  const receipt = {
    operation, reserved: true, requests: cost.requests, estimatedTokens: cost.estimatedTokens,
    ...(claim ? { generation: claim.generation, attempt: claim.attempts } : {}),
  };
  if (claim) {
    const [existing] = await tx.select({ id: auditLogsTable.id }).from(auditLogsTable).where(and(
      eq(auditLogsTable.action, "website_ai_content_execute"),
      eq(auditLogsTable.resource, "website_translation_job"), eq(auditLogsTable.resourceId, claim.id),
      eq(auditLogsTable.changes, JSON.stringify(receipt)),
    )).limit(1);
    if (existing) throw new Error("RESERVATION_EXISTS");
  }
  const used = sumBudget(entries);
  if (used.requests + cost.requests > policy.dailyRequestLimit ||
      used.estimatedTokens + cost.estimatedTokens > policy.dailyEstimatedTokenLimit)
    throw new Error("BUDGET_EXCEEDED");
  await tx.insert(auditLogsTable).values({ userId: actorId, action: "website_ai_content_execute",
    resource: claim ? "website_translation_job" : "website_page", resourceId: claim?.id,
    changes: JSON.stringify(receipt), createdAt: now });
}

export async function reserveDirectWebsiteBudget(request: Request, policy: WebsiteAiContentSettings,
  operation: "reapply" | "translate", cost: Budget) {
  const actorId = request.user?.id;
  if (!actorId) throw new WriteAuthorityChanged();
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('website-translation-enqueue-budget'))`);
    await lockWebsiteAdmin(tx, actorId, request);
    await reserveBudget(tx, policy, cost, actorId, operation);
  });
}

export async function enqueueWebsiteTranslations(input: { request: Request; kind: QueueKind; entityIds: number[]; locales: string[]; actorId: number }) {
  if (!input.request || input.request.user?.id !== input.actorId) throw new WriteAuthorityChanged();
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('website-translation-enqueue-budget'))`);
    await lockWebsiteAdmin(tx, input.actorId, input.request);
    const [row] = await tx.select({ featureFlags: settingsTable.featureFlags }).from(settingsTable).limit(1).for("share");
    const settings = readWebsiteAiSettings(row?.featureFlags);
    const publicKind = input.kind === "destination" ? "country" : input.kind;
    if (!settings.enabled || !settings.allowedKinds.includes(publicKind) || input.locales.some(locale => !settings.allowedLocales.includes(locale) || locale === "en")) throw new Error("POLICY_DENIED");
    if (input.entityIds.length * input.locales.length > 500) throw new Error("BATCH_TOO_LARGE");
    const now = new Date();
    const dayStartUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const [recent, [pending]] = await Promise.all([
      tx.select({ changes: auditLogsTable.changes }).from(auditLogsTable).where(and(eq(auditLogsTable.action, "website_ai_content_execute"), gte(auditLogsTable.createdAt, dayStartUtc))),
      tx.select({ count: sql<number>`count(*)::int` }).from(websiteTranslationJobsTable).where(and(
        inArray(websiteTranslationJobsTable.status, ["queued", "processing", "retrying"]),
        sql`exists (select 1 from audit_logs manual where manual.resource='website_translation_job'
           and manual.resource_id=${websiteTranslationJobsTable.id} and manual.user_id=${websiteTranslationJobsTable.createdBy}
           and manual.action='website_translation_manual_request')`,
      )),
    ]);
    const { requests, estimatedTokens } = sumBudget(recent);
    const requested = input.entityIds.length * input.locales.length;
    const callsPerJob = settings.fallbackModel ? 2 : 1;
    const reserved = Number(pending?.count || 0) * callsPerJob;
    const requestedCalls = requested * callsPerJob;
    if (requests + reserved + requestedCalls > settings.dailyRequestLimit || estimatedTokens + (reserved + requestedCalls) * 4_000 > settings.dailyEstimatedTokenLimit) throw new Error("BUDGET_EXCEEDED");
    const batchId = crypto.randomUUID();
    const values = input.entityIds.flatMap(entityId => input.locales.map(locale => ({ batchId, kind: input.kind, entityId, locale, qualityMode: settings.qualityMode, createdBy: input.actorId })));
    const inserted = values.length ? await tx.insert(websiteTranslationJobsTable).values(values).onConflictDoNothing().returning() : [];
    if (inserted.length) await tx.insert(auditLogsTable).values(inserted.map(draftRequestReceipt));
    await tx.insert(auditLogsTable).values({ userId: input.actorId, action: "website_translation_batch_enqueue", resource: "website_translation_batch", changes: JSON.stringify({ batchId, kind: input.kind, entityCount: input.entityIds.length, locales: input.locales, queued: inserted.length }) });
    return { batchId, queued: inserted.length };
  });
}

// Preserve legacy queued drafts without running them under an inferred
// administrator. A separate, human-reviewed publication needs its own lease.
export async function claimWebsiteTranslation(workerId: string): Promise<Claimed | null> {
  const result = await pool.query<any>(`WITH candidate AS (
    SELECT id, status AS original_status FROM website_translation_jobs
     WHERE (status='publish_queued' OR (status='publishing' AND lease_expires_at <= now()) OR (attempts < 8 AND EXISTS (
       SELECT 1 FROM audit_logs manual WHERE manual.resource='website_translation_job'
         AND manual.resource_id=website_translation_jobs.id AND manual.user_id=website_translation_jobs.created_by
         AND manual.action='website_translation_manual_request'
     ) AND ((status IN ('queued','retrying') AND next_attempt_at <= now()) OR (status='processing' AND lease_expires_at <= now()))))
     ORDER BY CASE WHEN status IN ('processing','publishing') THEN 0 WHEN status='publish_queued' THEN 1 ELSE 2 END, next_attempt_at, id
     FOR UPDATE SKIP LOCKED LIMIT 1
  ), expired AS (
    SELECT id FROM website_translation_jobs WHERE status='processing' AND attempts >= 8 AND lease_expires_at <= now()
      AND EXISTS (SELECT 1 FROM audit_logs manual WHERE manual.resource='website_translation_job'
        AND manual.resource_id=website_translation_jobs.id AND manual.user_id=website_translation_jobs.created_by
        AND manual.action='website_translation_manual_request')
    ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 100
  ), recovered AS (
    UPDATE website_translation_jobs job SET status='failed',error_code='WORKER_LEASE_EXPIRED',leased_at=NULL,lease_expires_at=NULL,worker_id=NULL,updated_at=now()
    FROM expired WHERE job.id=expired.id RETURNING job.id
  ) UPDATE website_translation_jobs job SET status=CASE WHEN candidate.original_status IN ('publish_queued','publishing') THEN 'publishing' ELSE 'processing' END, attempts=CASE WHEN candidate.original_status IN ('publish_queued','publishing') THEN job.attempts ELSE job.attempts+1 END, leased_at=now(), lease_expires_at=now()+interval '3 minutes', worker_id=$1, error_code=NULL, updated_at=now()
    FROM candidate WHERE job.id=candidate.id RETURNING extract(epoch from job.leased_at)::text AS generation, job.id, job.batch_id, job.kind, job.entity_id, job.locale, job.attempts, job.created_by, job.provider, job.model, CASE WHEN candidate.original_status IN ('publish_queued','publishing') THEN 'publish' ELSE 'translate' END AS phase, job.reviewed_by, job.generated_page_id, job.generated_digest`, [workerId]);
  const row = result.rows[0];
  return row ? { workerId, generation: row.generation, batchId: row.batch_id, id: row.id, kind: row.kind, entityId: row.entity_id, locale: row.locale, attempts: row.attempts, createdBy: row.created_by, provider: row.provider, model: row.model, phase: row.phase, reviewedBy: row.reviewed_by, generatedPageId: row.generated_page_id, generatedDigest: row.generated_digest } : null;
}

async function markFailure(job: Claimed, workerId: string, code: string, retryable: boolean, maxAttempts: number, providerCalls: number) {
  const delay = [30, 120, 600, 1800, 7200, 21600, 43200][Math.min(job.attempts - 1, 6)];
  const status = retryable && job.attempts < maxAttempts ? "retrying" : "failed";
  if (workerId !== job.workerId) return;
  await db.transaction(async tx => {
    const [updated] = await tx.update(websiteTranslationJobsTable).set({
      status, errorCode: code, updatedAt: new Date(), leasedAt: null, leaseExpiresAt: null, workerId: null,
      ...(status === "retrying" ? { nextAttemptAt: sql`now() + make_interval(secs=>${delay})` } : {}),
    }).where(currentTranslationLease(job)).returning({ id: websiteTranslationJobsTable.id });
    if (updated) await writeAuditInTransaction(tx, job.createdBy, "website_ai_content_execute", "website_translation_job", job.id, {
      operation: "queued_translation", kind: job.kind, locales: [job.locale], requests: 0, providerCalls,
      estimatedTokens: 0, succeeded: 0, failed: 1, provider: job.provider, model: job.model,
      errorCode: code, retrying: status === "retrying", publication: "draft_only",
    });
  });
}

async function bindProvider(job: Claimed, resolved: Awaited<ReturnType<typeof settingsAndProvider>>, fallback: boolean) {
  const { provider, model, settings } = resolved;
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('website-translation-enqueue-budget'))`);
    await lockTranslationLease(tx, job);
    if (!provider || !model || job.attempts > settings.maxAttempts) throw new WriteAuthorityChanged();
    await reserveBudget(tx, settings, { requests: 1, estimatedTokens: 4_000 }, job.createdBy,
      fallback ? "queued_fallback" : "queued_primary", job);
    const [saved] = await tx.update(websiteTranslationJobsTable).set({ provider, model, updatedAt: new Date() })
      .where(currentTranslationLease(job)).returning({ id: websiteTranslationJobsTable.id });
    if (!saved) throw new Error("TRANSLATION_LEASE_LOST");
  });
}

export async function processWebsiteTranslation(job: Claimed, workerId: string) {
  if (job.workerId !== workerId) throw new Error("TRANSLATION_LEASE_LOST");
  if (job.phase === "publish") {
    try {
      if (!job.reviewedBy || !job.generatedPageId || !job.generatedDigest) throw new Error("APPROVAL_MISSING");
      await publishDetailContentDraft(job.generatedPageId, job.generatedDigest, job.reviewedBy, { lease: job });
    } catch (error) {
      const code = error instanceof Error && ["APPROVAL_MISSING", "CONFLICT", "REVIEWER_REQUIRED"].includes(error.message)
        ? error.message : "PUBLISH_REVIEW_REQUIRED";
      await db.transaction(async tx => {
        const [updated] = await tx.update(websiteTranslationJobsTable).set({
          status: "review_required", errorCode: code, reviewedAt: null, reviewedBy: null,
          leasedAt: null, leaseExpiresAt: null, workerId: null, updatedAt: new Date(),
        }).where(currentTranslationLease(job)).returning({ id: websiteTranslationJobsTable.id });
        if (updated) await writeAuditInTransaction(tx, null, "website_translation_publish_held", "website_translation_job", job.id, { code });
      });
      return;
    }
    invalidatePublicCatalogRenderCache({ detailTemplate: job.kind });
    return;
  }
  try {
    await db.transaction(tx => lockTranslationLease(tx, job));
  } catch {
    await markFailure(job, workerId, "POLICY_DENIED", false, 0, 0);
    return;
  }
  let resolved = await settingsAndProvider(job);
  if (!resolved.settings.enabled || !resolved.service) { await markFailure(job, workerId, "PROVIDER_UNAVAILABLE", true, resolved.settings.maxAttempts, 0); return; }
  let providerCalls = 0;
  try {
    await bindProvider(job, resolved, false);
    providerCalls += 1;
    let result = await regenerateDetailContentDraft({ authority: { lease: job }, kind: job.kind, entityId: job.entityId, locale: job.locale, actorId: job.createdBy, ai: resolved.service, mode: "regenerate" });
    if (result.status === "preserved" || result.error === "SOURCE_NOT_FOUND") providerCalls = 0;
    const fallbackEligible = result.status === "failed" && ["UNAVAILABLE", "INVALID_GENERATED_CONTENT"].includes(result.error || "");
    if (fallbackEligible && resolved.settings.fallbackModel && resolved.model !== resolved.settings.fallbackModel) {
      resolved = await settingsAndProvider({ ...job, provider: resolved.provider, model: resolved.model }, true);
      if (!resolved.service) throw new Error(result.error || "GENERATION_FAILED");
      await bindProvider(job, resolved, true);
      providerCalls += 1;
      result = await regenerateDetailContentDraft({ authority: { lease: job }, kind: job.kind, entityId: job.entityId, locale: job.locale, actorId: job.createdBy, ai: resolved.service, mode: "regenerate" });
    }
    if (result.status === "failed" || !result.pageId) throw new Error(result.error || "GENERATION_FAILED");
    const draft = await readDetailContentDraft(job.kind, job.entityId, job.locale);
    if (!draft.pageId || !draft.digest) throw new Error("DRAFT_MISSING");
    await db.transaction(async tx => {
      await lockTranslationLease(tx, job);
      const [updated] = await tx.update(websiteTranslationJobsTable).set({
        status: "review_required", provider: resolved.provider, model: resolved.model, generatedPageId: draft.pageId,
        generatedDigest: draft.digest, errorCode: null, leasedAt: null, leaseExpiresAt: null, workerId: null, updatedAt: new Date(),
      }).where(currentTranslationLease(job)).returning({ id: websiteTranslationJobsTable.id });
      if (!updated) throw new Error("TRANSLATION_LEASE_LOST");
      await writeAuditInTransaction(tx, job.createdBy, "website_ai_content_execute", "website_translation_job", job.id, {
        operation: "queued_translation", kind: job.kind, locales: [job.locale], requests: 0, providerCalls,
        estimatedTokens: 0, succeeded: 1, failed: 0, provider: resolved.provider,
        model: resolved.model, publication: "draft_only",
      });
    });
  } catch (error) {
    // A duplicate delivery has no right to finish or fail another running attempt.
    if (error instanceof Error && error.message === "RESERVATION_EXISTS") return;
    const message = error instanceof WriteAuthorityChanged ? "POLICY_DENIED" :
      error instanceof Error && /^(?:SOURCE_NOT_FOUND|ENGLISH_SOURCE_NOT_PUBLISHED|INVALID_CONTENT|INVALID_GENERATED_CONTENT|BUDGET_EXCEEDED|POLICY_DENIED|QUALITY_BLOCKED|CONFLICT|DRAFT_MISSING|UNAVAILABLE|TRANSLATION_LEASE_LOST)$/.test(error.message)
        ? error.message : "GENERATION_FAILED";
    // A quality gate decision is deterministic for the generated draft and is
    // not a transient provider failure. Retrying it automatically burns model
    // budget and can repeat the same rejected output without human action.
    const retryable = !["BUDGET_EXCEEDED", "SOURCE_NOT_FOUND", "ENGLISH_SOURCE_NOT_PUBLISHED", "INVALID_CONTENT", "INVALID_GENERATED_CONTENT", "POLICY_DENIED", "QUALITY_BLOCKED", "TRANSLATION_LEASE_LOST", "CONFLICT"].includes(message);
    await markFailure(job, workerId, message.slice(0, 120), retryable, resolved.settings.maxAttempts, providerCalls);
  }
}

export function startWebsiteTranslationQueueWorker() {
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = 0;
  let concurrency = 2;
  let refreshAfter = 0;
  let claiming = false;
  const tick = async () => {
    if (claiming) return;
    claiming = true;
    try {
      if (Date.now() >= refreshAfter) {
        const [row] = await db.select({ featureFlags: settingsTable.featureFlags }).from(settingsTable).limit(1);
        concurrency = readWebsiteAiSettings(row?.featureFlags).workerConcurrency;
        refreshAfter = Date.now() + 30_000;
      }
      while (inFlight < concurrency) {
        const workerId = `website-translation-${process.pid}-${crypto.randomUUID()}`;
        const job = await claimWebsiteTranslation(workerId);
        if (!job) break;
        inFlight += 1;
        void processWebsiteTranslation(job, workerId)
          .catch(() => console.warn("[website-translation] Job attempt could not be recorded", { jobId: job.id }))
          .finally(() => { inFlight -= 1; });
      }
      observeQueueCycle("websiteTranslations", true);
    } catch (error) {
      observeQueueCycle("websiteTranslations", false);
      throw error;
    } finally {
      claiming = false;
    }
  };
  timer = setInterval(() => void tick().catch(() => console.warn("[website-translation] queue tick failed")), 1_000); timer.unref?.(); void tick().catch(() => console.warn("[website-translation] queue tick failed"));
  return () => { if (timer) clearInterval(timer); timer = null; };
}
