import { lockWriteActor } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import { isLiveIntegrationsEnabled } from "../lib/inbox/liveMode";
import { userHasPermission } from "../lib/permissions";
import { financeBranch } from "../lib/financeBranchScope";
import { reserveDirectWebsiteBudget } from "../lib/websiteTranslationQueue";
import { WriteAuthorityChanged } from "../lib/writeAuthority";
import { lockWebsiteAdmin } from "../lib/websiteTranslationAuthority";
import express, { Router, json, type Request, type Response, type RequestHandler } from "express";
import { publicFormLimiter } from "../lib/limiters";
import { allowStagingEditorialSelfReview } from "../lib/websiteEditorialReview";
import { getClientIp } from "../lib/clientIp";
import { db } from "@workspace/db";
import { eq, asc, desc, inArray, and, ne, gte, isNull } from "drizzle-orm";
import type { AnyPgTable, AnyPgColumn } from "drizzle-orm/pg-core";
import {
  websitePagesTable,
  websitePageVersionsTable,
  websitePageBlocksTable,
  websiteNavigationMenusTable,
  websiteNavigationItemsTable,
  websiteThemeTokensTable,
  websiteGlobalComponentsTable,
  websiteFormsTable,
  websiteFormFieldsTable,
  websiteFormSubmissionsTable,
  websiteBlogPostsTable,
  websiteBlogCategoriesTable,
  websiteBlogTagsTable,
  websiteBlogPostTagsTable,
  websiteCollectionsOfficesTable,
  websiteCollectionsTeamMembersTable,
  websiteCollectionsFaqsTable,
  websiteCollectionsTestimonialsTable,
  usersTable,
  settingsTable,
  integrationsTable,
  leadsTable,
  pipelineStagesTable,
  auditLogsTable,
  publicWebContentRecordsTable,
  publicWebContentRevisionsTable,
  publicWebPublicationStatesTable,
} from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { applyLeadAssignmentRules } from "../lib/leadAssignment";
import { findOrUpsertPublicLead } from "../lib/leadDedup";
import {
  emptySummary,
  tallyResult,
  nextAvailableSlug,
  isValidConflictStrategy,
  ImportValidationError,
  type ConflictStrategy,
} from "../lib/exportImport";
import {
  buildWorkbookBuffer,
  parseWorkbookBuffer,
  XLSX_CONTENT_TYPE,
  formColumns,
  formFieldColumns,
  buildFormsReferenceSheets,
  VALID_FIELD_TYPES as XLSX_VALID_FIELD_TYPES,
  VALID_SUBMIT_ACTIONS as XLSX_VALID_SUBMIT_ACTIONS,
  FORMS_KIND,
  type FormsCatalog,
} from "../lib/exportImportExcel";
import { safeOutboundRequest } from "../lib/safeOutboundRequest";
import { buildPublicWebPublicationReadModel } from "../lib/publicWebPublicationReadModel";
import { invalidatePublicWebDiscoveryCache } from "../lib/publicWebDiscoveryReadModel";
import { invalidatePublicCatalogRenderCache, readPublicCatalogBlockItems } from "../lib/publicCatalogRenderReadModel";
import { prepareWebsitePageDraft, parseWebsiteCatalogPreview } from "../lib/websitePageAuthoring";
import { WebsiteSourceDraftError } from "../lib/websiteSourceDraft";
import { WEBSITE_SOURCE_BLOCK } from "@workspace/api-zod/website-source-page";
import { createHash } from "node:crypto";
import { detailLayoutSlug, invalidatePublishedDetailLayout, parseDetailLayout, readDetailLayoutDraft } from "../lib/websiteDetailLayouts";
import { DETAIL_LAYOUT_KINDS } from "../lib/websiteDetailLayoutContract";
import { getSession, getSessionId } from "../lib/replitAuth";
import { readWebsitePublishedPage } from "../lib/websitePublishedPage";
import { readWebsiteCatalogFilters } from "../lib/websiteCatalogFilters";
import { parseCatalogInventoryQuery } from "../lib/websiteCatalogInventoryContract";
import { readWebsiteCatalogInventory } from "../lib/websiteCatalogInventory";
import detailContentRouter from "./website-detail-content";
import translationJobsRouter from "./website-translation-jobs";
import { inspectWebsitePageBlockLinks, inspectWebsitePageMetadata, inspectWebsitePageTranslations, type PublicationPreflightIssue } from "../lib/websitePagePublicationPreflight";
import { findWebsiteSourceTemplate } from "@workspace/api-zod/website-source-page";
import { BLOG_AI_LIMITS, parseBlogAiDraft, readBlogAiSources, bindBlogInternalLinks, blogLinkedReferences, blogLinkBindings } from "../lib/blogAiDraft";
import { regenerateDetailContentDraft } from "../lib/websiteDetailRegeneration";
import { decryptConfig, isEncrypted } from "../lib/encryption";
import { DEFAULT_WEBSITE_AI_SETTINGS, mergeWebsiteAiSettings, parseWebsiteAiSettings, readWebsiteAiSettings, websiteAiModelOverride, type WebsiteAiOperation } from "../lib/websiteAiContentPolicy";
import { applyGeneratedSeoFields, buildWebsiteSeoDraft, enrichWebsiteTranslationSeo } from "../lib/websiteSeoDraft";
import { publicWebDiscoveryConfigFromEnvironment } from "../lib/publicWebDiscoveryReadModel";
import { readWebsiteSeoTechnicalPolicy } from "../lib/websiteSeoTechnicalPolicyStore";
import { validateWebsiteSeoOverride } from "../lib/websiteSeoTechnicalPolicy";
import { navigationHref, navigationLocalizations } from "../lib/websiteHeaderNavigation";

const router = Router();
router.use("/website/detail-content", detailContentRouter);
router.use("/website/translation-jobs", translationJobsRouter);
router.get("/website/pages/:slug", readWebsitePublishedPage);
const WEBSITE_ROLES = ["super_admin", "admin"] as const;
const adminOnly = [requireAuth, requireRole(...WEBSITE_ROLES)] as const;

async function requireDirectSuperAdmin(req: Request, res: Response): Promise<boolean> {
  if (req.user?.role !== "super_admin") { res.status(403).json({ error: "Super Admin access required" }); return false; }
  const sid = getSessionId(req);
  const session = sid && !req.apiTokenAuth && !req.headers.authorization ? await getSession(sid) : null;
  if (!session || session.originalSid || session.user.id !== req.user.id) { res.status(403).json({ error: "Direct human session required" }); return false; }
  return true;
}

async function loadWebsiteAiSettings() {
  const [row] = await db.select({ featureFlags: settingsTable.featureFlags }).from(settingsTable).limit(1);
  return readWebsiteAiSettings(row?.featureFlags);
}

async function readWebsiteAiUsage(days = 30) {
  const boundedDays = Math.max(1, Math.min(days, 90));
  const now = new Date();
  // A daily budget is a calendar-day allowance, not a rolling 24-hour window.
  // Using UTC keeps API and background-worker enforcement deterministic across
  // hosts and lets the allowance reset once at the documented day boundary.
  const since = boundedDays === 1
    ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    : new Date(now.getTime() - boundedDays * 86_400_000);
  const rows = await db.select({ changes: auditLogsTable.changes, createdAt: auditLogsTable.createdAt })
    .from(auditLogsTable).where(and(eq(auditLogsTable.action, "website_ai_content_execute"), gte(auditLogsTable.createdAt, since)));
  let requests = 0, estimatedTokens = 0, succeeded = 0, failed = 0;
  for (const row of rows) {
    try {
      const value = JSON.parse(row.changes || "{}") as Record<string, unknown>;
      requests += Number(value.requests ?? 1);
      estimatedTokens += Number(value.estimatedTokens ?? 0);
      succeeded += Number(value.succeeded ?? 0);
      failed += Number(value.failed ?? 0);
    } catch { requests += 1; }
  }
  return { requests, estimatedTokens, succeeded, failed, since: since.toISOString() };
}

router.get("/website/ai/content-settings", crmAction("catalog.view"), ...adminOnly, async (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try { res.json({ settings: await loadWebsiteAiSettings(), usage: await readWebsiteAiUsage(30) }); }
  catch { res.status(503).json({ error: "AI content settings are temporarily unavailable" }); }
});

router.put("/website/ai/content-settings", crmAction("catalog.edit"), ...adminOnly, async (req, res) => {
  try {
    if (!(await requireDirectSuperAdmin(req, res))) return;
    const settings = parseWebsiteAiSettings(req.body);
    if (!settings) return void res.status(400).json({ error: "Invalid AI content settings" });
    await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('website-ai-content-settings'))`);
      const [existing] = await tx.select().from(settingsTable).limit(1).for("update");
      const featureFlags = mergeWebsiteAiSettings(existing?.featureFlags, settings);
      if (existing) await tx.update(settingsTable).set({ featureFlags }).where(eq(settingsTable.id, existing.id));
      else await tx.insert(settingsTable).values({ featureFlags });
      await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "website_ai_content_settings_update", resource: "settings", resourceId: existing?.id, changes: JSON.stringify({ provider: settings.provider, enabled: settings.enabled, allowedKinds: settings.allowedKinds, allowedLocales: settings.allowedLocales, limits: { requests: settings.dailyRequestLimit, tokens: settings.dailyEstimatedTokenLimit }, automation: settings.automaticTranslationEnabled, publicationPolicy: settings.publicationPolicy }) });
    });
    res.json({ settings });
  } catch (error) { if (error instanceof WriteAuthorityChanged) throw error; res.status(503).json({ error: "AI content settings could not be saved" }); }
});

function managedPagePublicPath(page: Pick<typeof websitePagesTable.$inferSelect, "locale" | "slug" | "template">): string {
  const locale = page.locale || "en";
  if (page.template === "home" && page.slug === "home") return `/${locale}`;
  if (["about", "countries", "programs", "blog", "contact"].includes(page.template) && page.slug === page.template) {
    return `/${locale}/${page.template}`;
  }
  return `/${locale}/${page.slug.replace(/^\/+|\/+$/g, "")}`;
}

function buildPagePublicationPreflight(
  page: typeof websitePagesTable.$inferSelect,
  blocks: Array<typeof websitePageBlocksTable.$inferSelect>,
) {
  const blockers: PublicationPreflightIssue[] = [];
  const warnings: PublicationPreflightIssue[] = [];
  const contentInspection = inspectWebsitePageBlockLinks(blocks);
  const translationInspection = inspectWebsitePageTranslations(blocks, page.translationsJson);
  blockers.push(...contentInspection.blockers);
  blockers.push(...inspectWebsitePageMetadata(page));
  blockers.push(...translationInspection.blockers);
  warnings.push(...contentInspection.warnings);
  warnings.push(...translationInspection.warnings);
  if (!page.title.trim()) blockers.push({ code: "TITLE_REQUIRED", message: "Page title is required." });
  if (!page.slug.trim()) blockers.push({ code: "SLUG_REQUIRED", message: "Page address is required." });
  if (!page.locale.trim()) blockers.push({ code: "LOCALE_REQUIRED", message: "Page language is required." });
  if (!blocks.some(block => block.isVisible !== false)) blockers.push({ code: "VISIBLE_CONTENT_REQUIRED", message: "At least one visible content block is required." });
  const sourceTemplate = findWebsiteSourceTemplate(page.template);
  const metadataIssues = sourceTemplate ? blockers : warnings;
  if (!page.metaTitle?.trim()) metadataIssues.push({ code: "META_TITLE_MISSING", message: "SEO title is empty." });
  if (!page.metaDescription?.trim()) metadataIssues.push({ code: "META_DESCRIPTION_MISSING", message: "SEO description is empty." });
  if (sourceTemplate) {
    const headedBlocks = blocks.filter(block => block.isVisible && block.blockType === "hero");
    const content = headedBlocks[0]?.content as { title?: unknown } | undefined;
    if (headedBlocks.length !== 1 || typeof content?.title !== "string" || !content.title.trim()) {
      blockers.push({ code: "MAIN_HEADING_REQUIRED", message: "A source page must have one visible main heading." });
    }
  }
  if (page.robotsIndex === false) warnings.push({ code: "NOINDEX_ENABLED", message: "Search engines are currently asked not to index this page." });
  const route = managedPagePublicPath(page);
  const canonical = page.canonicalUrl?.trim() || route;
  const snapshot = {
    pageId: page.id,
    updatedAt: page.updatedAt.toISOString(),
    title: page.title,
    slug: page.slug,
    locale: page.locale,
    template: page.template,
    canonical,
    robotsIndex: page.robotsIndex,
    robotsFollow: page.robotsFollow,
    metaTitle: page.metaTitle,
    metaDescription: page.metaDescription,
    blocks,
    translationsJson: page.translationsJson,
  };
  const checkedAt = new Date();
  return {
    eligible: blockers.length === 0,
    contentStatus: blockers.some(issue => issue.code === "NEEDS_DATA") ? "needs_data" : blockers.length ? "blocked" : "ready_for_review",
    revision: page.updatedAt.toISOString(),
    digest: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
    checkedAt: checkedAt.toISOString(),
    expiresAt: new Date(checkedAt.getTime() + 10 * 60 * 1000).toISOString(),
    publication: {
      route,
      canonical,
      locale: page.locale,
      indexable: page.robotsIndex,
      sitemapEligible: page.robotsIndex,
      invalidationScopes: ["public-page-render", "public-web-discovery"],
    },
    blockers,
    warnings,
  };
}

router.get("/website/catalog-pages", crmAction("catalog.view"), ...adminOnly, async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  let query: ReturnType<typeof parseCatalogInventoryQuery>;
  try { query = parseCatalogInventoryQuery(req.query); }
  catch { res.status(400).json({ error: "Invalid catalogue inventory filters" }); return; }
  try { res.json(await readWebsiteCatalogInventory(query)); }
  catch { res.status(503).json({ error: "Catalogue inventory is temporarily unavailable" }); }
});

// Rebuilds reviewable page-local drafts from the latest authoritative facts
// and shared layout. Existing locale-owned copy always wins. Generated copy is
// intentionally never auto-published.
router.post("/website/catalog-pages/reapply", crmAction("catalog.edit"), ...adminOnly, async (req, res) => {
  const kind = req.body?.kind;
  const locales = req.body?.locales;
  const sourceIds = req.body?.sourceIds;
  const mode = req.body?.mode ?? "fill_missing";
  const requestKeys = Object.keys(req.body ?? {}).sort().join();
  const allowedKinds = ["country", "city", "university", "program"] as const;
  const allowedLocales = ["en","tr","ar","fr","ru","fa","zh","hi","es","id","ur","tk","ky","kk","uz","tg","bn","pt","ne","vi","ko","uk","it"] as const;
  if (!allowedKinds.includes(kind) || !Array.isArray(locales) || locales.length < 1 || locales.length > allowedLocales.length
      || new Set(locales).size !== locales.length || !locales.every(value => allowedLocales.includes(value))
      || !Array.isArray(sourceIds) || sourceIds.length < 1 || sourceIds.length > 50
      || new Set(sourceIds).size !== sourceIds.length
      || !sourceIds.every(value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647)
      || sourceIds.length * locales.length > 50
      || !["fill_missing", "regenerate"].includes(mode)
      || !["kind,locales,sourceIds", "kind,locales,mode,sourceIds"].includes(requestKeys)) {
    res.status(400).json({ error: "Invalid page reapply selection" }); return;
  }
  try {
    const sid = getSessionId(req);
    const session = sid && !req.apiTokenAuth && !req.headers.authorization ? await getSession(sid) : null;
    if (!session || session.originalSid || session.user.id !== req.user!.id) {
      res.status(403).json({ error: "Direct human session required for content generation" }); return;
    }
    const policy = await loadWebsiteAiSettings();
    if (!policy.enabled || !policy.allowedKinds.includes(kind) || locales.some(locale => !policy.allowedLocales.includes(locale)) || sourceIds.length * locales.length > policy.maxPairsPerRequest) {
      res.status(403).json({ error: "This page type, language or batch size is not allowed by AI Content & Translation settings" }); return;
    }
    const usage = await readWebsiteAiUsage(1);
    const reservedTokens = sourceIds.length * locales.length * (mode === "regenerate" ? 10_000 : 4_000);
    // English full regeneration can add one hero and three gallery images. Count
    // those provider calls conservatively even when existing images later make
    // the actual total smaller.
    const reservedRequests = sourceIds.length * locales.length + (mode === "regenerate" && locales.includes("en") ? sourceIds.length * 4 : 0);
    if (usage.requests + reservedRequests > policy.dailyRequestLimit || usage.estimatedTokens + reservedTokens > policy.dailyEstimatedTokenLimit) {
      res.status(429).json({ error: "Daily AI content budget has been reached" }); return;
    }
    const aiStatus = await inspectAiIntegration(policy);
    const aiConfig = aiStatus.config;
    if ((mode === "regenerate" || locales.some(locale => locale !== "en")) && !aiConfig) {
      res.status(409).json({ error: "AI_PROVIDER_UNAVAILABLE", message: aiIntegrationMessage(aiStatus.reason), settingsPath: "/admin/settings?tab=integrations#ai-provider-integrations" });
      return;
    }
    await reserveDirectWebsiteBudget(req, policy, "reapply", { requests: reservedRequests, estimatedTokens: reservedTokens });
    const { AiContentService } = await import("../lib/aiService");
    const writingAi = aiConfig && locales.includes("en") && mode === "regenerate"
      ? new AiContentService({ ...aiConfig, model: websiteAiModelOverride(policy, "writing") || aiConfig.model }) : null;
    const translationAi = aiConfig && locales.some(locale => locale !== "en")
      ? new AiContentService({ ...aiConfig, model: websiteAiModelOverride(policy, "translation") || aiConfig.model }) : null;
    const layoutKind = (kind === "country" ? "destination" : kind) as "destination" | "city" | "university" | "program";
    const results = [];
    for (const sourceId of sourceIds) for (const locale of locales) {
      await db.transaction(tx => lockWebsiteAdmin(tx, req.user!.id, req));
      results.push(await regenerateDetailContentDraft({ authority: { request: req }, kind: layoutKind, entityId: sourceId, locale, actorId: req.user!.id, ai: locale === "en" ? writingAi : translationAi, mode }));
    }
    invalidatePublishedDetailLayout(layoutKind);
    const evicted = invalidatePublicCatalogRenderCache({ detailTemplate: layoutKind });
    const summary = results.reduce((acc, item) => { acc[item.status] += 1; return acc; }, { created: 0, completed: 0, preserved: 0, failed: 0 });
    res.setHeader("Cache-Control", "private, no-store");
    const generatedImages = results.reduce((sum, item) => sum + (item.generatedImages ?? 0), 0);
    const imageFailures = results.reduce((sum, item) => sum + (item.imageFailures ?? 0), 0);
    const qualityReports = results.flatMap(item => item.quality ? [item.quality] : []);
    const qualitySummary = {
      pass: qualityReports.filter(item => item.status === "pass").length,
      review: qualityReports.filter(item => item.status === "review").length,
      blocked: qualityReports.filter(item => item.status === "blocked").length,
      averageScore: qualityReports.length ? Math.round(qualityReports.reduce((sum, item) => sum + item.score, 0) / qualityReports.length) : null,
      averageSourceCoverage: qualityReports.length ? Math.round(qualityReports.reduce((sum, item) => sum + item.sourceCoverage, 0) / qualityReports.length) : null,
    };
    await db.insert(auditLogsTable).values({ userId: req.user!.id, action: "website_ai_content_execute", resource: "website_page", changes: JSON.stringify({ operation: "reapply", mode, kind, locales, requests: 0, estimatedTokens: 0, actualRequests: results.length + generatedImages + imageFailures, reservedProviderRequests: reservedRequests, generatedImages, imageFailures, succeeded: summary.created + summary.completed + summary.preserved, failed: summary.failed, quality: qualitySummary, provider: aiConfig?.provider || "none", publication: "draft_only" }) });
    res.json({ kind, locales, sourceIds, requested: results.length, summary, results, evicted, publication: "draft_review_required", completedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) return void res.status(403).json({ error: "Permission denied" });
    if (error instanceof Error && error.message === "BUDGET_EXCEEDED") return void res.status(429).json({ error: "Daily AI content budget has been reached" });
    res.status(503).json({ error: "Page regeneration is temporarily unavailable" });
  }
});

router.get("/website/detail-layouts", crmAction("catalog.view"), ...adminOnly, async (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try { res.json(await Promise.all(DETAIL_LAYOUT_KINDS.map(readDetailLayoutDraft))); }
  catch { res.status(503).json({ error: "Layout read unavailable" }); }
});

router.post("/website/detail-layouts/draft", crmAction("catalog.edit"), ...adminOnly, async (req, res) => {
  try {
    const sid = getSessionId(req);
    const session = sid && !req.apiTokenAuth && !req.headers.authorization ? await getSession(sid) : null;
    if (!session || session.originalSid || session.user.id !== req.user!.id) { res.status(403).json({ error: "Direct human session required for authoring" }); return; }
  } catch { res.status(503).json({ error: "Authoring session unavailable" }); return; }
  const layout = parseDetailLayout(req.body?.layout);
  if (!layout || Object.keys(req.body).sort().join() !== "expectedUpdatedAt,layout" ||
      !(req.body.expectedUpdatedAt === null || typeof req.body.expectedUpdatedAt === "string")) {
    res.status(400).json({ error: "Invalid layout" }); return;
  }
  try {
    await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const slug = detailLayoutSlug(layout.kind);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${slug}))`);
      const [existing] = await tx.select().from(websitePagesTable).where(eq(websitePagesTable.slug, slug)).for("update");
      if ((existing?.updatedAt.toISOString() ?? null) !== req.body.expectedUpdatedAt) throw new Error("CONFLICT");
      const values = { title: `${layout.kind} detail layout`, template: `detail:${layout.kind}`, status: "draft", robotsIndex: false, updatedBy: req.user!.id };
      const [page] = existing ? await tx.update(websitePagesTable).set(values).where(eq(websitePagesTable.id, existing.id)).returning()
        : await tx.insert(websitePagesTable).values({ ...values, slug, createdBy: req.user!.id }).returning();
      await tx.delete(websitePageBlocksTable).where(eq(websitePageBlocksTable.pageId, page.id));
      await tx.insert(websitePageBlocksTable).values({ pageId: page.id, blockType: "detail_layout", content: layout, sortOrder: 0 });
    });
    res.json(await readDetailLayoutDraft(layout.kind));
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error; res.status(error instanceof Error && error.message === "CONFLICT" ? 409 : 503).json({ error: "Save failed; reload before retrying" }); }
});

// Presentation-template batch only. Does not activate governed entity publication or indexing.
router.post("/website/detail-layouts/publish", crmAction("catalog.edit"), ...adminOnly, async (req, res) => {
  try {
    const sid = getSessionId(req);
    const session = sid && !req.apiTokenAuth && !req.headers.authorization ? await getSession(sid) : null;
    if (!session || session.originalSid || session.user.id !== req.user!.id) {
      res.status(403).json({ error: "Direct human session required for approval" }); return;
    }
  } catch { res.status(503).json({ error: "Approval session unavailable" }); return; }
  const selections = req.body?.selections;
  if (req.body?.approved !== true || Object.keys(req.body).sort().join() !== "approved,selections" ||
      !Array.isArray(selections) || selections.length < 1 || selections.length > 4 ||
      new Set(selections.map(x => x?.pageId)).size !== selections.length ||
      !selections.every(x => x && Object.keys(x).sort().join() === "digest,pageId" && Number.isSafeInteger(x.pageId) && /^[a-f0-9]{64}$/.test(x.digest))) {
    res.status(400).json({ error: "Explicit approval and exact selections required" }); return;
  }
  try {
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
      const receipts = [];
      for (const selection of [...selections].sort((a, b) => a.pageId - b.pageId)) {
        const [page] = await tx.select().from(websitePagesTable).where(eq(websitePagesTable.id, selection.pageId)).for("update");
        const blocks = await tx.select().from(websitePageBlocksTable).where(eq(websitePageBlocksTable.pageId, selection.pageId)).orderBy(asc(websitePageBlocksTable.sortOrder));
        const layout = blocks.length === 1 && blocks[0].blockType === "detail_layout" ? parseDetailLayout(blocks[0].content) : null;
        if (!page || !layout || page.template !== `detail:${layout.kind}` || page.slug !== detailLayoutSlug(layout.kind) || page.status !== "draft") throw new Error("CONFLICT");
        if (!page.updatedBy) throw new Error("CONFLICT");
        const digest = createHash("sha256").update(JSON.stringify({ pageId: page.id, updatedAt: page.updatedAt.toISOString(), layout })).digest("hex");
        if (digest !== selection.digest) throw new Error("CONFLICT");
        const [last] = await tx.select().from(websitePageVersionsTable).where(eq(websitePageVersionsTable.pageId, page.id)).orderBy(desc(websitePageVersionsTable.versionNumber)).limit(1);
        const now = new Date();
        const [version] = await tx.insert(websitePageVersionsTable).values({ pageId: page.id, versionNumber: (last?.versionNumber ?? 0) + 1,
          blocksSnapshot: blocks, metaSnapshot: { title: page.title, template: page.template, approval: { digest, authorId: page.updatedBy, reviewerId: req.user!.id } },
          publishedAt: now, createdBy: req.user!.id }).returning();
        await tx.update(websitePagesTable).set({ status: "published", robotsIndex: false, publishedAt: now }).where(eq(websitePagesTable.id, page.id));
        receipts.push({ pageId: page.id, version: version.versionNumber, kind: layout.kind });
      }
      return receipts;
    });
    for (const receipt of result) invalidatePublicCatalogRenderCache({ detailTemplate: receipt.kind });
    res.json({ receipts: result });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    const reason = error instanceof Error ? error.message : "UNAVAILABLE";
    res.status(reason === "CONFLICT" ? 409 : 503).json({ error: "Publication failed; refresh and review again" });
  }
});

// These internal layout records must not be edited/published through legacy generic CRUD.
router.use(["/website/pages", "/website/page-blocks", "/website/page-versions"], ...adminOnly, async (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) { next(); return; }
  const body = req.body ?? {};
  if (typeof body !== "object" || Array.isArray(body)) {
    res.status(400).json({ error: "A single object is required" }); return;
  }
  const proposed = [body, body.meta, body.metaSnapshot].filter(Boolean);
  if (proposed.some(x => /^(detail:|detail-content:)/i.test(String(x.template ?? "")) || /^_detail-(layout|content)-/i.test(String(x.slug ?? ""))) || ["detail_layout", "detail_content"].includes(body.blockType)) {
    res.status(409).json({ error: "Use the reviewed detail-template workflow" }); return;
  }
  try {
    // Match Express's single decoding of route parameters before resolving ownership.
    const id = Number(decodeURIComponent(req.path.split("/")[1] ?? ""));
    const ids = [Number(body.pageId)].filter(Number.isSafeInteger);
    if (Number.isSafeInteger(id) && id > 0) {
      // Express route matching is case-insensitive and accepts trailing slashes.
      const basePath = req.baseUrl.toLowerCase().replace(/\/+$/, "");
      if (basePath.endsWith("/pages")) ids.push(id);
      else {
        const table = basePath.endsWith("/page-blocks") ? websitePageBlocksTable : websitePageVersionsTable;
        const [row] = await db.select({ pageId: table.pageId }).from(table).where(eq(table.id, id));
        if (row) ids.push(row.pageId);
      }
    }
    if (ids.length) {
      const pages = await db.select({ template: websitePagesTable.template, slug: websitePagesTable.slug }).from(websitePagesTable).where(inArray(websitePagesTable.id, ids));
      if (pages.some(p => /^(detail:|detail-content:)/i.test(p.template) || /^_detail-(layout|content)-/i.test(p.slug))) {
        res.status(409).json({ error: "Use the reviewed detail-template workflow" }); return;
      }
    }
    next();
  } catch { res.status(503).json({ error: "Template boundary unavailable" }); }
});

const VALID_BLOCK_TYPES = new Set([
  "hero", "rich_text", "html_content", "stats_strip", "feature_cards", "icon_cards",
  "cta_banner", "faq", "team_grid", "office_list", "logo_grid",
  "testimonials", "section_title", "spacer_divider", "global_block", "catalog_grid",
  "home_fallback_hero", "home_fallback_stats", "home_fallback_features",
  "media_text", "image_gallery", "process_steps", "quote_banner",
  "grid_box", "scroll_box", "carousel_box", "column_layout",
  "progress_bars", "counter_grid", "logo_marquee",
  WEBSITE_SOURCE_BLOCK,
]);

async function submissionScope(req: Request) {
  if (!await userHasPermission(req.user!, "leads.view")) return sql`false`;
  if (req.user!.role === "super_admin") return sql`true`;
  return sql`exists (select 1 from leads where leads.id=${websiteFormSubmissionsTable.leadId}
    and leads.deleted_at is null and ${financeBranch(req.user!, leadsTable.branchId)})`;
}

// Generic CMS forms may not forge authorship, overwrite revision history or publish via a draft save.
function editableValues(table: AnyPgTable, req: Request, create: boolean) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) return null;
  const excluded = new Set(["id", "createdAt", "updatedAt", "createdBy", "updatedBy", "publishedAt",
    "approvedBy", "approvedAt", "tenantId", "branchId", "__proto__", "constructor", "prototype"]);
  const values = Object.fromEntries(Object.entries(req.body).filter(([key]) => !excluded.has(key)));
  if (!Object.keys(values).length) return null;
  if (table === websiteNavigationItemsTable) {
    if (typeof values.url === "string" && !navigationHref(values.url)) return null;
    if ("localizations" in values) {
      const localizations = navigationLocalizations(values.localizations);
      if (!localizations) return null;
      values.localizations = localizations;
    }
  }
  if (table === websitePagesTable || table === websiteBlogPostsTable) {
    values.status = "draft";
    values.publishedAt = null;
    if (create) values.createdBy = req.user!.id;
  }
  return values;
}

function registerCrud(
  basePath: string,
  table: AnyPgTable,
  idCol: AnyPgColumn,
  orderCol?: AnyPgColumn,
  onMutation?: (id: number) => void,
): void {
  router.get(basePath, crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
    try {
      const rows = await db.select().from(table).where(table === websiteFormSubmissionsTable ? await submissionScope(req) : undefined).orderBy(orderCol ? asc(orderCol) : asc(idCol));
      res.json(rows);
    } catch (e: unknown) {
      res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
    }
  });

  router.get(`${basePath}/:id`, crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
    try {
      const [row] = await db.select().from(table).where(and(eq(idCol, Number(req.params.id)), table === websiteFormSubmissionsTable ? await submissionScope(req) : undefined));
      if (!row) { res.status(404).json({ error: "Not found" }); return; }
      res.json(row);
    } catch (e: unknown) {
      res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
    }
  });

  router.post(basePath, crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
    try {
      if (table === websiteFormSubmissionsTable || table === websitePageVersionsTable) return void res.sendStatus(405);
      const values = editableValues(table, req, true);
      if (!values) return void res.sendStatus(400);
      const [row] = await db.transaction(async tx => {
        await lockWriteActor(tx, req, ["catalog.edit"]);
        return tx.insert(table).values(values).returning()
      });
      if (row && onMutation) onMutation(Number((row as { id: number }).id));
      res.status(201).json(row);
    } catch (e: unknown) {
      if (e instanceof WriteAuthorityChanged) throw e;
      res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
    }
  });

  router.put(`${basePath}/:id`, crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
    try {
      if (table === websiteFormSubmissionsTable || table === websitePageVersionsTable) return void res.sendStatus(405);
      const values = editableValues(table, req, false);
      if (!values) return void res.sendStatus(400);
      const [row] = await db.transaction(async tx => {
        await lockWriteActor(tx, req, ["catalog.edit"]);
        return tx.update(table).set(values).where(eq(idCol, Number(req.params.id))).returning()
      });
      if (!row) { res.status(404).json({ error: "Not found" }); return; }
      if (onMutation) onMutation(Number((row as { id: number }).id));
      res.json(row);
    } catch (e: unknown) {
      if (e instanceof WriteAuthorityChanged) throw e;
      res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
    }
  });

  router.delete(`${basePath}/:id`, crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
    try {
      if (table === websiteFormSubmissionsTable || table === websitePageVersionsTable) return void res.sendStatus(405);
      const [row] = await db.transaction(async tx => {
        await lockWriteActor(tx, req, ["catalog.edit"]);
        return tx.delete(table).where(eq(idCol, Number(req.params.id))).returning()
      });
      if (!row) { res.status(404).json({ error: "Not found" }); return; }
      if (onMutation) onMutation(Number((row as { id: number }).id));
      res.json({ success: true });
    } catch (e: unknown) {
      if (e instanceof WriteAuthorityChanged) throw e;
      res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
    }
  });
}

const invalidatePagePublicationCaches = (id: number): void => {
  invalidatePublicCatalogRenderCache({ entityType: "page", entityId: id });
  invalidatePublicWebDiscoveryCache({ entityType: "page", entityId: id });
};
const invalidateArticlePublicationCaches = (id: number): void => {
  invalidatePublicCatalogRenderCache({ entityType: "article", entityId: id });
  invalidatePublicWebDiscoveryCache({ entityType: "article", entityId: id });
};

const createPageDraft: RequestHandler = async (req, res): Promise<void> => {
  let draft: Awaited<ReturnType<typeof prepareWebsitePageDraft>>;
  try { draft = await prepareWebsitePageDraft(req.body); }
  catch (error) {
    if (error instanceof WebsiteSourceDraftError) {
      res.status(error.status).json({ error: error.message, code: error.code }); return;
    }
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid page draft" }); return;
  }
  try {
    const page = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [created] = await tx.insert(websitePagesTable).values({ ...draft.page, createdBy: req.user?.id, updatedBy: req.user?.id }).returning();
      if (draft.blocks.length) await tx.insert(websitePageBlocksTable).values(draft.blocks.map(block => ({ ...block, pageId: created.id })));
      return created;
    });
    invalidatePagePublicationCaches(page.id);
    res.status(201).json(page);
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    const cause = error as { code?: string; cause?: { code?: string } };
    if (cause.code === "23505" || cause.cause?.code === "23505") {
      res.status(409).json({ error: "A page already uses this address" }); return;
    }
    res.status(500).json({ error: "Page draft could not be created" });
  }
};

router.get("/website/catalog-preview", crmAction("catalog.view"), ...adminOnly, async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  let preview: ReturnType<typeof parseWebsiteCatalogPreview>;
  try { preview = parseWebsiteCatalogPreview(req.query); }
  catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : "Invalid catalogue preview settings" }); return; }
  try {
    // Exactly the same bounded public projection used by published CMS blocks.
    const items = await readPublicCatalogBlockItems(preview.config, preview.locale);
    res.json({ items });
  } catch { res.status(503).json({ error: "Catalogue preview is temporarily unavailable" }); }
});

router.get("/website/catalog-filters", crmAction("catalog.view"), ...adminOnly, async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  let parsed: ReturnType<typeof parseWebsiteCatalogPreview>;
  try {
    parsed = parseWebsiteCatalogPreview(req.query);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid filters" });
    return;
  }
  try {
    res.json(await readWebsiteCatalogFilters(parsed.config.source, parsed.locale, (parsed.config as { countryId?: number }).countryId));
  } catch { res.status(503).json({ error: "Catalogue filters are temporarily unavailable" }); }
});
router.post("/website/pages/drafts", crmAction("catalog.edit"), ...adminOnly, createPageDraft);
registerCrud("/website/pages", websitePagesTable, websitePagesTable.id, websitePagesTable.sortOrder, invalidatePagePublicationCaches);
registerCrud("/website/page-versions", websitePageVersionsTable, websitePageVersionsTable.id);
registerCrud("/website/page-blocks", websitePageBlocksTable, websitePageBlocksTable.id, websitePageBlocksTable.sortOrder);
registerCrud("/website/navigation-menus", websiteNavigationMenusTable, websiteNavigationMenusTable.id);
registerCrud("/website/navigation-items", websiteNavigationItemsTable, websiteNavigationItemsTable.id, websiteNavigationItemsTable.sortOrder);
router.post("/website/navigation-items/:id/move", crmAction("catalog.edit"), ...adminOnly, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const direction: unknown = req.body?.direction;
  if (!Number.isSafeInteger(id) || id <= 0 || (direction !== "up" && direction !== "down")) {
    res.sendStatus(400);
    return;
  }
  const item = websiteNavigationItemsTable, menu = websiteNavigationMenusTable;
  try {
    const found = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [current] = await tx.select({ menuId: item.menuId }).from(item).where(eq(item.id, id));
      if (!current) return false;
      await tx.select({ id: menu.id }).from(menu).where(eq(menu.id, current.menuId)).for("update");
      const [fresh] = await tx.select({ parentId: item.parentId }).from(item)
        .where(and(eq(item.id, id), eq(item.menuId, current.menuId)));
      if (!fresh) return false;
      const siblings = await tx.select({ id: item.id, sortOrder: item.sortOrder }).from(item)
        .where(and(eq(item.menuId, current.menuId), fresh.parentId === null ? isNull(item.parentId) : eq(item.parentId, fresh.parentId)))
        .orderBy(asc(item.sortOrder), asc(item.id)).for("update");
      const index = siblings.findIndex(row => row.id === id);
      const adjacent = index + (direction === "up" ? -1 : 1);
      if (index < 0 || adjacent < 0 || adjacent >= siblings.length) return true;
      [siblings[index], siblings[adjacent]] = [siblings[adjacent]!, siblings[index]!];
      const positions = siblings.map((row, i) => ({ id: row.id, order: (i + 1) * 10 })).filter((row, i) => row.order !== siblings[i]?.sortOrder);
      const cases = sql.join(positions.map(row => sql`when ${row.id} then ${row.order}::integer`), sql` `);
      if (positions.length) await tx.update(item).set({ sortOrder: sql`case ${item.id} ${cases} else ${item.sortOrder} end` })
        .where(and(eq(item.menuId, current.menuId), inArray(item.id, positions.map(row => row.id))));
      return true;
    });
    res.sendStatus(found ? 204 : 404);
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});
router.get("/public/website/header-navigation", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  if (!["staging.findandstudy.com", "findandstudy.com", "www.findandstudy.com"].includes(req.hostname)) {
    res.sendStatus(404);
    return;
  }
  const menu = websiteNavigationMenusTable, item = websiteNavigationItemsTable, page = websitePagesTable;
  try {
    const rows = await db.select({
      active: menu.isActive, id: item.id, parentId: item.parentId, label: item.label, url: item.url,
      pageId: item.pageId, pageSlug: page.slug, target: item.target, localizations: item.localizations,
    }).from(menu).leftJoin(item, and(eq(item.menuId, menu.id), eq(item.isVisible, true)))
      .leftJoin(page, and(eq(page.id, item.pageId), eq(page.status, "published")))
      .where(and(eq(menu.slug, "header-main"), eq(menu.location, "header")))
      .orderBy(asc(item.sortOrder), asc(item.id)).limit(256);
    if (!rows.length) { res.json({ configured: false, items: [] }); return; }
    const byParent = new Map<number | null, typeof rows>();
    for (const row of rows) {
      if (!row.active || row.id === null || !row.label || (row.pageId !== null && !row.pageSlug)) continue;
      const siblings = byParent.get(row.parentId) ?? [];
      siblings.push(row);
      byParent.set(row.parentId, siblings);
    }
    function project(row: typeof rows[number]) {
      const pagePath = row.pageSlug === "home" ? "/" : row.pageSlug && `/${row.pageSlug}`;
      const href = navigationHref(pagePath ?? row.url);
      if (!href) return [];
      return [{
        id: row.id, label: row.label?.trim().slice(0, 120), href,
        localizedPage: Boolean(row.pageSlug), target: row.target === "_blank" ? "_blank" : "_self",
        localizations: navigationLocalizations(row.localizations) ?? {},
      }];
    }
    res.json({ configured: true, items: (byParent.get(null) ?? []).flatMap(row =>
      project(row).map(link => ({ ...link, children: (byParent.get(row.id) ?? []).flatMap(project) }))) });
  } catch {
    res.status(503).json({ error: "Header navigation unavailable" });
  }
});
registerCrud("/website/theme-tokens", websiteThemeTokensTable, websiteThemeTokensTable.id);
registerCrud("/website/global-components", websiteGlobalComponentsTable, websiteGlobalComponentsTable.id);
registerCrud("/website/forms", websiteFormsTable, websiteFormsTable.id);
registerCrud("/website/form-fields", websiteFormFieldsTable, websiteFormFieldsTable.id, websiteFormFieldsTable.sortOrder);
router.use(["/website/blog-posts", "/website/blog-posts/:id"], ...adminOnly, async (req, res, next) => {
  if (["POST","PUT"].includes(req.method) && req.body?.translationsJson !== undefined) {
    try {
      const {stampBlogTranslations}=await import('../lib/blogRevision');
      // router.use's collection prefix also matches detail URLs; its params
      // therefore do not reliably contain :id here.
      const id=Number(req.path.match(/^\/website\/blog-posts\/([1-9][0-9]*)(?:\/|$)/)?.[1]);
      const [previous]=Number.isSafeInteger(id)&&id>0?await db.select().from(websiteBlogPostsTable).where(eq(websiteBlogPostsTable.id,id)):[];
      req.body.translationsJson=stampBlogTranslations(previous??{}, {...previous,...req.body},req.body.translationsJson);
    } catch(error){next(error);return;}
  }
  if (["POST", "PUT"].includes(req.method) && req.body?.publishedAt !== undefined) {
    const { blogPublicationDate } = await import("../lib/blogPublicationDate");
    try { req.body.publishedAt = blogPublicationDate(req.body.publishedAt); }
    catch { res.status(400).json({ error: "Invalid publication date" }); return; }
  }
  if (!["POST", "PUT"].includes(req.method) || req.body?.content?.seo === undefined) { next(); return; }
  const { blogEditorialSchema } = await import("@workspace/api-zod");
  if (!blogEditorialSchema.safeParse(req.body.content.seo).success) {
    res.status(400).json({ error: "Invalid article editorial fields" }); return;
  }
  next();
});
registerCrud("/website/blog-posts", websiteBlogPostsTable, websiteBlogPostsTable.id, undefined, invalidateArticlePublicationCaches);
registerCrud("/website/blog-tags", websiteBlogTagsTable, websiteBlogTagsTable.id);
registerCrud("/website/blog-post-tags", websiteBlogPostTagsTable, websiteBlogPostTagsTable.id);
registerCrud("/website/collections/offices", websiteCollectionsOfficesTable, websiteCollectionsOfficesTable.id, websiteCollectionsOfficesTable.sortOrder);
registerCrud("/website/collections/team-members", websiteCollectionsTeamMembersTable, websiteCollectionsTeamMembersTable.id, websiteCollectionsTeamMembersTable.sortOrder);
registerCrud("/website/collections/faqs", websiteCollectionsFaqsTable, websiteCollectionsFaqsTable.id, websiteCollectionsFaqsTable.sortOrder);
registerCrud("/website/collections/testimonials", websiteCollectionsTestimonialsTable, websiteCollectionsTestimonialsTable.id, websiteCollectionsTestimonialsTable.sortOrder);

router.get("/website/pages/:pageId/blocks", crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const rows = await db.select().from(websitePageBlocksTable)
      .where(eq(websitePageBlocksTable.pageId, Number(req.params.pageId)))
      .orderBy(asc(websitePageBlocksTable.sortOrder));
    res.json(rows);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get("/website/pages/:pageId/versions", crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const rows = await db.select({
      id: websitePageVersionsTable.id,
      pageId: websitePageVersionsTable.pageId,
      versionNumber: websitePageVersionsTable.versionNumber,
      blocksSnapshot: websitePageVersionsTable.blocksSnapshot,
      metaSnapshot: websitePageVersionsTable.metaSnapshot,
      publishedAt: websitePageVersionsTable.publishedAt,
      createdBy: websitePageVersionsTable.createdBy,
      createdAt: websitePageVersionsTable.createdAt,
      authorFirstName: usersTable.firstName,
      authorLastName: usersTable.lastName,
      authorEmail: usersTable.email,
    })
      .from(websitePageVersionsTable)
      .leftJoin(usersTable, eq(websitePageVersionsTable.createdBy, usersTable.id))
      .where(eq(websitePageVersionsTable.pageId, Number(req.params.pageId)))
      .orderBy(desc(websitePageVersionsTable.versionNumber));
    res.json(rows);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

// --- Export / Import (Task #202) ---------------------------------------
// Lossless Excel (.xlsx) round-trip for Web-to-Lead forms together with
// their fields. The workbook has two sheets — `Forms` and `Fields` —
// linked by `Form slug`. Each form is created with its fields inside a
// single database transaction so a failure on any field rolls back the
// form too. Slugs are the cross-installation identity; ids, timestamps,
// and submission counts are stripped. A separate `/template` endpoint
// hands back an empty workbook with dropdowns pulled live from current
// pipeline stages and existing lead sources.

function normalizeFormSlug(slug: string): string {
  return String(slug).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

async function loadFormDropdownOptions(): Promise<FormsCatalog> {
  const [stages, sources, pages] = await Promise.all([
    db.select({ key: pipelineStagesTable.key })
      .from(pipelineStagesTable)
      .where(eq(pipelineStagesTable.entityType, "lead"))
      .orderBy(asc(pipelineStagesTable.sortOrder)),
    db.select({ src: websiteFormsTable.crmSource }).from(websiteFormsTable),
    db.select({ slug: websitePagesTable.slug })
      .from(websitePagesTable)
      .orderBy(asc(websitePagesTable.sortOrder), asc(websitePagesTable.slug)),
  ]);
  const stageKeys = Array.from(new Set(stages.map((s) => s.key).filter(Boolean) as string[]));
  const sourceSet = new Set<string>();
  for (const r of sources) if (r.src) sourceSet.add(r.src);
  // Always include a sensible default list so the dropdown is never empty.
  ["website", "embed", "manual", "import", "referral"].forEach((s) => sourceSet.add(s));
  const pageTags = Array.from(new Set(pages.map((p) => p.slug).filter(Boolean) as string[])).sort();
  return { pipelineStages: stageKeys, crmSources: Array.from(sourceSet).sort(), pageTags };
}

function formsExportRows(forms: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return forms.map((f) => ({
    name: f.name, slug: f.slug, description: f.description,
    submitAction: f.submitAction, submitEmail: f.submitEmail,
    submitWebhookUrl: f.submitWebhookUrl, successMessage: f.successMessage,
    errorMessage: f.errorMessage, crmSource: f.crmSource,
    crmPipelineStage: f.crmPipelineStage, pageSourceTag: f.pageSourceTag,
    isActive: f.isActive,
  }));
}

function fieldsExportRows(
  forms: Array<{ id: number; slug: string }>,
  fields: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const slugByFormId = new Map(forms.map((f) => [f.id, f.slug] as const));
  return fields.map((fld) => ({
    form_slug: slugByFormId.get(fld.formId as number) ?? "",
    fieldType: fld.fieldType, label: fld.label, name: fld.name,
    placeholder: fld.placeholder, isRequired: fld.isRequired,
    sortOrder: fld.sortOrder, validationRules: fld.validationRules,
    options: fld.options,
  }));
}

router.post("/website/forms/export", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const { ids } = (req.body || {}) as { ids?: unknown };
    let forms;
    if (Array.isArray(ids) && ids.length > 0) {
      const numericIds = ids.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
      if (numericIds.length === 0) return void res.status(400).json({ error: "ids must be a non-empty array of positive integers" });
      forms = await db.select().from(websiteFormsTable).where(inArray(websiteFormsTable.id, numericIds)).orderBy(asc(websiteFormsTable.name));
    } else {
      forms = await db.select().from(websiteFormsTable).orderBy(asc(websiteFormsTable.name));
    }

    const allFields = forms.length > 0
      ? await db.select().from(websiteFormFieldsTable)
          .where(inArray(websiteFormFieldsTable.formId, forms.map((f) => f.id)))
          .orderBy(asc(websiteFormFieldsTable.formId), asc(websiteFormFieldsTable.sortOrder))
      : [];

    const opts = await loadFormDropdownOptions();
    const buf = await buildWorkbookBuffer({
      sheets: [
        { name: "Forms", columns: formColumns(opts.pipelineStages, opts.crmSources),
          rows: formsExportRows(forms as Array<Record<string, unknown>>) },
        { name: "Fields", columns: formFieldColumns(),
          rows: fieldsExportRows(forms as Array<{ id: number; slug: string }>, allFields as Array<Record<string, unknown>>) },
        ...buildFormsReferenceSheets(opts),
      ],
      meta: { kind: FORMS_KIND, version: "1", exportedAt: new Date().toISOString() },
    });
    res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
    res.setHeader("Content-Disposition", `attachment; filename="website-forms-${new Date().toISOString().slice(0,10)}.xlsx"`);
    res.send(buf);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get("/website/forms/template", crmAction("catalog.view"), ...adminOnly, async (_req: Request, res: Response): Promise<void> => {
  try {
    const opts = await loadFormDropdownOptions();
    const pick = <T,>(arr: readonly T[], i: number): T | undefined => arr[i] ?? arr[0];
    const slugSuffix = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const stage = pick(opts.pipelineStages, 0);
    const altStage = pick(opts.pipelineStages, 1);
    const sourceWebsite = opts.crmSources.includes("website") ? "website" : pick(opts.crmSources, 0);
    const sourceEmbed = opts.crmSources.includes("embed") ? "embed" : pick(opts.crmSources, 0);
    const pageTag = pick(opts.pageTags, 0);

    // Three diverse example forms covering all three submit actions.
    // Every row is plainly marked EXAMPLE and shipped with isActive=false
    // so an accidental re-import never publishes a live form.
    const exampleForms = [
      {
        name: "EXAMPLE — Contact form (delete or edit me)",
        slug: `example-contact-${slugSuffix}`,
        description: "Simple contact form delivered to a shared inbox.",
        submitAction: "email",
        submitEmail: "leads@example.com",
        submitWebhookUrl: "",
        successMessage: "Thank you — we will be in touch shortly.",
        errorMessage: "Sorry, something went wrong. Please try again.",
        crmSource: sourceWebsite ?? "",
        crmPipelineStage: stage ?? "",
        pageSourceTag: pageTag ?? "contact",
        isActive: false,
      },
      {
        name: "EXAMPLE — Webhook lead capture (delete or edit me)",
        slug: `example-webhook-${slugSuffix}`,
        description: "Posts every submission to an external webhook.",
        submitAction: "webhook",
        submitEmail: "",
        submitWebhookUrl: "https://example.com/api/leads",
        successMessage: "Got it!",
        errorMessage: "Please try again.",
        crmSource: sourceEmbed ?? "",
        crmPipelineStage: stage ?? "",
        pageSourceTag: pageTag ?? "",
        isActive: false,
      },
      {
        name: "EXAMPLE — CRM lead form (delete or edit me)",
        slug: `example-crm-${slugSuffix}`,
        description: "Creates a lead in the CRM at the chosen pipeline stage.",
        submitAction: "crm",
        submitEmail: "",
        submitWebhookUrl: "",
        successMessage: "Thanks — your application has been received.",
        errorMessage: "Submission failed. Please retry.",
        crmSource: sourceWebsite ?? "",
        crmPipelineStage: altStage ?? stage ?? "",
        pageSourceTag: pageTag ?? "",
        isActive: false,
      },
    ];

    // Matching field rows, linked to the example forms by `form_slug`.
    // Demonstrates required vs optional fields, validation rules, and
    // select options JSON shape.
    const ef = (i: number) => exampleForms[i].slug;
    const exampleFields = [
      // Contact form: name, email, message
      { form_slug: ef(0), fieldType: "text", label: "Full name", name: "full_name",
        placeholder: "Your name", isRequired: true, sortOrder: 1,
        validationRules: { minLength: 2, maxLength: 80 }, options: [] },
      { form_slug: ef(0), fieldType: "email", label: "Email", name: "email",
        placeholder: "you@example.com", isRequired: true, sortOrder: 2,
        validationRules: {}, options: [] },
      { form_slug: ef(0), fieldType: "textarea", label: "Message", name: "message",
        placeholder: "How can we help?", isRequired: false, sortOrder: 3,
        validationRules: { maxLength: 1000 }, options: [] },
      // Webhook form: phone + interest select
      { form_slug: ef(1), fieldType: "phone", label: "Phone", name: "phone",
        placeholder: "+90 …", isRequired: true, sortOrder: 1,
        validationRules: {}, options: [] },
      { form_slug: ef(1), fieldType: "select", label: "Interested in", name: "interest",
        placeholder: "", isRequired: true, sortOrder: 2,
        validationRules: {},
        options: [
          { label: "Undergraduate", value: "undergraduate" },
          { label: "Postgraduate", value: "postgraduate" },
          { label: "Language course", value: "language" },
        ] },
      // CRM form: name + email + consent checkbox
      { form_slug: ef(2), fieldType: "text", label: "Full name", name: "full_name",
        placeholder: "", isRequired: true, sortOrder: 1,
        validationRules: { minLength: 2 }, options: [] },
      { form_slug: ef(2), fieldType: "email", label: "Email", name: "email",
        placeholder: "", isRequired: true, sortOrder: 2,
        validationRules: {}, options: [] },
      { form_slug: ef(2), fieldType: "checkbox", label: "I agree to be contacted", name: "consent",
        placeholder: "", isRequired: true, sortOrder: 3,
        validationRules: {}, options: [] },
    ];

    const buf = await buildWorkbookBuffer({
      sheets: [
        { name: "Forms", columns: formColumns(opts.pipelineStages, opts.crmSources),
          rows: exampleForms as Array<Record<string, unknown>> },
        { name: "Fields", columns: formFieldColumns(),
          rows: exampleFields as Array<Record<string, unknown>> },
        ...buildFormsReferenceSheets(opts),
      ],
      meta: { kind: FORMS_KIND, version: "1", exportedAt: new Date().toISOString() },
    });
    res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
    res.setHeader("Content-Disposition", `attachment; filename="website-forms-template.xlsx"`);
    res.send(buf);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post(
  "/website/forms/import",
  crmAction("catalog.edit"),
  ...adminOnly,
  express.raw({ type: XLSX_CONTENT_TYPE, limit: "2mb" }),
  async (req: Request, res: Response): Promise<void> => {
    const conflict: ConflictStrategy = isValidConflictStrategy(req.query.conflict) ? req.query.conflict : "skip";
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return void res.status(400).json({ error: "Upload an .xlsx file with Content-Type " + XLSX_CONTENT_TYPE });
    }

    const opts = await loadFormDropdownOptions();
    let parsed;
    try {
      parsed = await parseWorkbookBuffer(req.body, { expectedKind: FORMS_KIND }, {
        Forms: formColumns(opts.pipelineStages, opts.crmSources),
        Fields: formFieldColumns(),
      });
    } catch (err) {
      const e = err as ImportValidationError;
      return void res.status(e.status || 400).json({ error: e.message });
    }

    const rawForms = parsed.sheets.get("Forms")?.rows ?? [];
    const rawFields = parsed.sheets.get("Fields")?.rows ?? [];

    // Group fields by normalised form slug so the order in the Fields
    // sheet doesn't have to match the Forms sheet.
    const fieldsBySlug = new Map<string, Array<Record<string, unknown>>>();
    for (const f of rawFields) {
      const slug = normalizeFormSlug(String(f.form_slug ?? ""));
      if (!slug) continue;
      const list = fieldsBySlug.get(slug) ?? [];
      list.push(f);
      fieldsBySlug.set(slug, list);
    }

    const summary = emptySummary(rawForms.length);
    const validSubmitActions = new Set<string>(XLSX_VALID_SUBMIT_ACTIONS);
    const validFieldTypes = new Set<string>(XLSX_VALID_FIELD_TYPES);

    for (let i = 0; i < rawForms.length; i++) {
      const item = rawForms[i];
      try {
        if (!item.name || typeof item.name !== "string") throw new Error("Name is required");
        if (!item.slug || typeof item.slug !== "string") throw new Error("Slug is required");
        const slug = normalizeFormSlug(item.slug);
        if (!slug) throw new Error("Slug is invalid");
        if (typeof item.submitAction !== "string" || !validSubmitActions.has(item.submitAction)) {
          throw new Error(`Invalid submitAction "${String(item.submitAction ?? "")}". Allowed: ${Array.from(validSubmitActions).join(", ")}.`);
        }
        const submitAction = item.submitAction;

        const formValues = {
          name: item.name,
          slug,
          description: (item.description as string | null) ?? null,
          submitAction,
          submitEmail: (item.submitEmail as string | null) ?? null,
          submitWebhookUrl: (item.submitWebhookUrl as string | null) ?? null,
          successMessage: (item.successMessage as string | null) ?? null,
          errorMessage: (item.errorMessage as string | null) ?? null,
          crmSource: (item.crmSource as string | null) ?? null,
          crmPipelineStage: (item.crmPipelineStage as string | null) ?? null,
          pageSourceTag: (item.pageSourceTag as string | null) ?? null,
          // Blank cells default to active so the template stays low-friction;
          // an explicit FALSE in the cell still deactivates the form.
          isActive: item.isActive === false ? false : true,
        };

        const matchingFields = fieldsBySlug.get(slug) ?? [];
        const fieldRows = matchingFields.map((f, idx) => {
          if (!f.label || typeof f.label !== "string") throw new Error(`Field row ${idx + 1}: Label is required`);
          if (!f.name || typeof f.name !== "string") throw new Error(`Field row ${idx + 1}: Name is required`);
          if (typeof f.fieldType !== "string" || !validFieldTypes.has(f.fieldType)) {
            throw new Error(`Field row ${idx + 1}: Invalid fieldType "${String(f.fieldType ?? "")}". Allowed: ${Array.from(validFieldTypes).join(", ")}.`);
          }
          const fieldType = f.fieldType;
          return {
            fieldType,
            label: f.label,
            name: f.name,
            placeholder: (f.placeholder as string | null) ?? null,
            isRequired: f.isRequired === true,
            validationRules: (f.validationRules as Record<string, unknown>) ?? {},
            options: (f.options as unknown[]) ?? [],
            sortOrder: typeof f.sortOrder === "number" ? f.sortOrder : idx,
          };
        });

        const [existing] = await db.select().from(websiteFormsTable).where(eq(websiteFormsTable.slug, slug));

        if (existing && conflict === "skip") {
          tallyResult(summary, { index: i, slug, status: "skipped" });
          continue;
        }

        let finalSlug = slug;
        let status: "created" | "updated" | "renamed" = "created";

        if (existing && conflict === "overwrite") {
          await db.transaction(async (tx) => {
            await lockWriteActor(tx, req, ["catalog.edit"]);
            await tx.update(websiteFormsTable).set(formValues).where(eq(websiteFormsTable.id, existing.id));
            await tx.delete(websiteFormFieldsTable).where(eq(websiteFormFieldsTable.formId, existing.id));
            if (fieldRows.length > 0) {
              await tx.insert(websiteFormFieldsTable).values(fieldRows.map((f) => ({ ...f, formId: existing.id })));
            }
          });
          status = "updated";
        } else {
          if (existing && conflict === "rename") {
            finalSlug = await nextAvailableSlug(slug, async (cand) => {
              const [hit] = await db.select({ id: websiteFormsTable.id }).from(websiteFormsTable).where(eq(websiteFormsTable.slug, cand));
              return !!hit;
            });
            status = "renamed";
          }
          await db.transaction(async (tx) => {
            await lockWriteActor(tx, req, ["catalog.edit"]);
            const [created] = await tx.insert(websiteFormsTable).values({ ...formValues, slug: finalSlug }).returning();
            if (fieldRows.length > 0) {
              await tx.insert(websiteFormFieldsTable).values(fieldRows.map((f) => ({ ...f, formId: created.id })));
            }
          });
        }

        tallyResult(summary, status === "renamed"
          ? { index: i, slug, status, finalSlug }
          : { index: i, slug: finalSlug, status });
      } catch (err) {
        if (err instanceof WriteAuthorityChanged) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        tallyResult(summary, { index: i, slug: typeof item.slug === "string" ? item.slug : null, status: "error", error: msg });
      }
    }

    res.json(summary);
  },
);

router.get("/website/forms/:formId/fields", crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const rows = await db.select().from(websiteFormFieldsTable)
      .where(eq(websiteFormFieldsTable.formId, Number(req.params.formId)))
      .orderBy(asc(websiteFormFieldsTable.sortOrder));
    res.json(rows);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get("/website/menus/:menuId/items", crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const rows = await db.select().from(websiteNavigationItemsTable)
      .where(eq(websiteNavigationItemsTable.menuId, Number(req.params.menuId)))
      .orderBy(asc(websiteNavigationItemsTable.sortOrder));
    res.json(rows);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/pages/:id/request-review", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.id);
    const expectedUpdatedAt = req.body?.expectedUpdatedAt;
    if (!Number.isSafeInteger(pageId) || pageId < 1 || typeof expectedUpdatedAt !== "string" || Object.keys(req.body ?? {}).sort().join() !== "expectedUpdatedAt") {
      return void res.status(400).json({ error: "A valid page revision is required" });
    }
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [current] = await tx.select().from(websitePagesTable).where(eq(websitePagesTable.id, pageId)).for("update");
      if (!current) return null;
      if (current.updatedAt.toISOString() !== expectedUpdatedAt || current.status !== "draft") throw new Error("PAGE_REVISION_CONFLICT");
      const blocks = await tx.select().from(websitePageBlocksTable)
        .where(eq(websitePageBlocksTable.pageId, pageId))
        .orderBy(asc(websitePageBlocksTable.sortOrder));
      if (!buildPagePublicationPreflight(current, blocks).eligible) throw new Error("PUBLICATION_PREFLIGHT_FAILED");
      if (current.canonicalUrl?.trim()) {
        const [conflict] = await tx.select({ id: websitePagesTable.id }).from(websitePagesTable).where(and(eq(websitePagesTable.canonicalUrl, current.canonicalUrl.trim()), ne(websitePagesTable.id, pageId))).limit(1);
        if (conflict) throw new Error("CANONICAL_CONFLICT");
      }
      const [page] = await tx.update(websitePagesTable)
        .set({ status: "in_review", updatedBy: req.user?.id, updatedAt: new Date() })
        .where(eq(websitePagesTable.id, pageId)).returning();
      return page;
    });
    if (!result) return void res.status(404).json({ error: "Not found" });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    if (e instanceof Error && e.message === "PAGE_REVISION_CONFLICT") return void res.status(409).json({ error: "Page changed or is not a draft; reload before review." });
    if (e instanceof Error && e.message === "PUBLICATION_PREFLIGHT_FAILED") return void res.status(422).json({ error: "Resolve publication blockers before requesting review." });
    if (e instanceof Error && e.message === "CANONICAL_CONFLICT") return void res.status(422).json({ error: "Another page already uses this canonical URL." });
    res.status(500).json({ error: e instanceof Error ? e.message : "Internal server error" });
  }
});

router.post("/website/pages/:id/publication-preflight", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.id);
    const expectedUpdatedAt = req.body?.expectedUpdatedAt;
    if (!Number.isSafeInteger(pageId) || pageId < 1 || typeof expectedUpdatedAt !== "string" || Object.keys(req.body ?? {}).sort().join() !== "expectedUpdatedAt") {
      return void res.status(400).json({ error: "A valid page revision is required" });
    }
    const [page] = await db.select().from(websitePagesTable).where(eq(websitePagesTable.id, pageId));
    if (!page) return void res.status(404).json({ error: "Not found" });
    if (page.updatedAt.toISOString() !== expectedUpdatedAt) return void res.status(409).json({ error: "Page changed; reload before checking publication readiness." });
    const blocks = await db.select().from(websitePageBlocksTable)
      .where(eq(websitePageBlocksTable.pageId, pageId))
      .orderBy(asc(websitePageBlocksTable.sortOrder));
    const preflight = buildPagePublicationPreflight(page, blocks);
    if (!page.updatedBy || (page.updatedBy === req.user?.id && !allowStagingEditorialSelfReview(req.user?.role))) {
      preflight.blockers.push({ code: "REVIEWER_REQUIRED", message: "A different authorized administrator must approve this revision." });
      preflight.eligible = false;
    } else if (page.updatedBy === req.user?.id) {
      preflight.warnings.push({ code: "STAGING_SINGLE_ADMIN_APPROVAL", message: "Staging editorial mode: you are explicitly approving your own revision. This approval is recorded in version history." });
    }
    if (page.canonicalUrl?.trim()) {
      const [conflict] = await db.select({ id: websitePagesTable.id }).from(websitePagesTable).where(and(eq(websitePagesTable.canonicalUrl, page.canonicalUrl.trim()), ne(websitePagesTable.id, pageId))).limit(1);
      if (conflict) {
        preflight.blockers.push({ code: "CANONICAL_CONFLICT", message: "Another page already uses this canonical URL." });
        preflight.eligible = false;
      }
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json(preflight);
  } catch (e: unknown) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Internal server error" });
  }
});

router.post("/website/pages/:id/request-changes", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.id);
    const expectedUpdatedAt = req.body?.expectedUpdatedAt;
    const reasonCode = req.body?.reasonCode;
    const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
    const allowedReasons = new Set(["CONTENT", "SEO", "TRANSLATION", "MEDIA", "LEGAL", "OTHER"]);
    if (!Number.isSafeInteger(pageId) || pageId < 1 || typeof expectedUpdatedAt !== "string" || !allowedReasons.has(reasonCode) || comment.length < 3 || comment.length > 1000 || Object.keys(req.body ?? {}).sort().join() !== "comment,expectedUpdatedAt,reasonCode") {
      return void res.status(400).json({ error: "Exact revision, reason and comment are required" });
    }
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [current] = await tx.select().from(websitePagesTable).where(eq(websitePagesTable.id, pageId)).for("update");
      if (!current) return null;
      if (current.updatedAt.toISOString() !== expectedUpdatedAt || current.status !== "in_review") throw new Error("PAGE_REVISION_CONFLICT");
      if (!current.updatedBy || current.updatedBy === req.user?.id) throw new Error("REVIEWER_REQUIRED");
      const pageBlocks = await tx.select().from(websitePageBlocksTable).where(eq(websitePageBlocksTable.pageId, pageId)).orderBy(asc(websitePageBlocksTable.sortOrder));
      const [last] = await tx.select().from(websitePageVersionsTable).where(eq(websitePageVersionsTable.pageId, pageId)).orderBy(desc(websitePageVersionsTable.versionNumber)).limit(1);
      const now = new Date();
      const [receipt] = await tx.insert(websitePageVersionsTable).values({
        pageId,
        versionNumber: (last?.versionNumber ?? 0) + 1,
        blocksSnapshot: pageBlocks,
        metaSnapshot: { review: { outcome: "CHANGES_REQUESTED", reasonCode, comment, authorId: current.updatedBy, reviewerId: req.user?.id, reviewedRevision: expectedUpdatedAt } },
        publishedAt: null,
        createdBy: req.user?.id,
      }).returning();
      const [page] = await tx.update(websitePagesTable).set({ status: "draft", updatedAt: now }).where(eq(websitePagesTable.id, pageId)).returning();
      return { page, receipt };
    });
    if (!result) return void res.status(404).json({ error: "Not found" });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    if (e instanceof Error && e.message === "PAGE_REVISION_CONFLICT") return void res.status(409).json({ error: "Page changed or is no longer awaiting review." });
    if (e instanceof Error && e.message === "REVIEWER_REQUIRED") return void res.status(403).json({ error: "A different administrator must review this page." });
    res.status(500).json({ error: e instanceof Error ? e.message : "Internal server error" });
  }
});

router.post("/website/pages/:id/publish", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.id);
    const expectedUpdatedAt = req.body?.expectedUpdatedAt;
    const preflightDigest = req.body?.preflightDigest;
    if (!Number.isSafeInteger(pageId) || pageId < 1 || req.body?.approved !== true || typeof expectedUpdatedAt !== "string" || !/^[0-9a-f]{64}$/.test(preflightDigest) || Object.keys(req.body ?? {}).sort().join() !== "approved,expectedUpdatedAt,preflightDigest") {
      return void res.status(400).json({ error: "Explicit approval and exact page revision are required" });
    }
    const result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [current] = await tx.select().from(websitePagesTable).where(eq(websitePagesTable.id, pageId)).for("update");
      if (!current) return null;
      if (current.updatedAt.toISOString() !== expectedUpdatedAt || current.status !== "in_review") throw new Error("PAGE_REVISION_CONFLICT");
      if (!current.updatedBy || (current.updatedBy === req.user?.id && !allowStagingEditorialSelfReview(req.user?.role))) throw new Error("REVIEWER_REQUIRED");

      const blocks = await tx.select().from(websitePageBlocksTable)
        .where(eq(websitePageBlocksTable.pageId, pageId))
        .orderBy(asc(websitePageBlocksTable.sortOrder));
      const preflight = buildPagePublicationPreflight(current, blocks);
      if (!preflight.eligible) throw new Error("PUBLICATION_PREFLIGHT_FAILED");
      if (current.canonicalUrl?.trim()) {
        const [conflict] = await tx.select({ id: websitePagesTable.id }).from(websitePagesTable).where(and(eq(websitePagesTable.canonicalUrl, current.canonicalUrl.trim()), ne(websitePagesTable.id, pageId))).limit(1);
        if (conflict) throw new Error("CANONICAL_CONFLICT");
      }
      if (preflight.digest !== preflightDigest) throw new Error("PREFLIGHT_DIGEST_CONFLICT");
      const digest = preflight.digest;
      const now = new Date();
      const [page] = await tx.update(websitePagesTable)
        .set({ status: "published", publishedAt: now, updatedAt: now })
        .where(eq(websitePagesTable.id, pageId)).returning();

      const existingVersions = await tx.select().from(websitePageVersionsTable)
        .where(eq(websitePageVersionsTable.pageId, pageId))
        .orderBy(desc(websitePageVersionsTable.versionNumber));

      const nextVersion = (existingVersions[0]?.versionNumber || 0) + 1;

      const [version] = await tx.insert(websitePageVersionsTable).values({
        pageId,
        versionNumber: nextVersion,
        blocksSnapshot: blocks,
        metaSnapshot: {
          title: page.title,
          slug: page.slug,
          locale: page.locale,
          metaTitle: page.metaTitle,
          metaDescription: page.metaDescription,
          canonicalUrl: page.canonicalUrl,
          robotsIndex: page.robotsIndex,
          robotsFollow: page.robotsFollow,
          ogTitle: page.ogTitle,
          ogDescription: page.ogDescription,
          ogImageUrl: page.ogImageUrl,
          twitterTitle: page.twitterTitle,
          twitterDescription: page.twitterDescription,
          twitterImageUrl: page.twitterImageUrl,
          translationsJson: page.translationsJson,
          approval: { digest, authorId: current.updatedBy, reviewerId: req.user?.id, mode: current.updatedBy === req.user?.id ? "STAGING_EXPLICIT_SINGLE_ADMIN" : "DUAL_REVIEW", preflight: preflight.publication },
        },
        publishedAt: now,
        createdBy: req.user?.id,
      }).returning();

      return { page, version };
    });
    if (!result) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "page", entityId: pageId });
    invalidatePublicWebDiscoveryCache({ entityType: "page", entityId: pageId });
    res.json(result);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    if (e instanceof Error && e.message === "PAGE_REVISION_CONFLICT") return void res.status(409).json({ error: "Page changed or is not awaiting review; reload before publishing." });
    if (e instanceof Error && e.message === "PREFLIGHT_DIGEST_CONFLICT") return void res.status(409).json({ error: "Publication inputs changed after preflight; run the check again." });
    if (e instanceof Error && e.message === "REVIEWER_REQUIRED") return void res.status(403).json({ error: "A different administrator must review and approve this page." });
    if (e instanceof Error && e.message === "PUBLICATION_PREFLIGHT_FAILED") return void res.status(422).json({ error: "Publication preflight found blocking issues." });
    if (e instanceof Error && e.message === "CANONICAL_CONFLICT") return void res.status(422).json({ error: "Another page already uses this canonical URL." });
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/pages/:id/unpublish", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const [page] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.update(websitePagesTable)
        .set({ status: "draft", publishedAt: null })
        .where(eq(websitePagesTable.id, Number(req.params.id)))
        .returning()
    });
    if (!page) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "page", entityId: page.id });
    invalidatePublicWebDiscoveryCache({ entityType: "page", entityId: page.id });
    res.json(page);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/blog-posts/:id/publish", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const [post] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.update(websiteBlogPostsTable)
        .set({ status: "published", publishedAt: new Date() })
        .where(eq(websiteBlogPostsTable.id, Number(req.params.id)))
        .returning()
    });
    if (!post) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "article", entityId: post.id });
    invalidatePublicWebDiscoveryCache({ entityType: "article", entityId: post.id });
    res.json(post);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/blog-posts/:id/unpublish", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const [post] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.update(websiteBlogPostsTable)
        .set({ status: "draft", publishedAt: null })
        .where(eq(websiteBlogPostsTable.id, Number(req.params.id)))
        .returning()
    });
    if (!post) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "article", entityId: post.id });
    invalidatePublicWebDiscoveryCache({ entityType: "article", entityId: post.id });
    res.json(post);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.put("/website/theme-tokens/batch", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const tokens: { tokenGroup: string; tokenKey: string; tokenValue: string | null; description?: string }[] = req.body.tokens;
    if (!Array.isArray(tokens)) return void res.status(400).json({ error: "tokens array required" });
    for (const t of tokens) {
      if (typeof t.tokenGroup !== "string" || !t.tokenGroup || typeof t.tokenKey !== "string" || !t.tokenKey) {
        return void res.status(400).json({ error: "Each token must have non-empty tokenGroup and tokenKey strings" });
      }
      if (t.tokenValue !== null && typeof t.tokenValue !== "string") {
        return void res.status(400).json({ error: "tokenValue must be a string or null" });
      }
    }
    const results = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const out = [];
      for (const t of tokens) {
        const existing = await tx.select().from(websiteThemeTokensTable)
          .where(eq(websiteThemeTokensTable.tokenGroup, t.tokenGroup))
          .then(rows => rows.find(r => r.tokenKey === t.tokenKey));

        if (t.tokenValue === null || t.tokenValue === "") {
          if (existing) {
            await tx.delete(websiteThemeTokensTable).where(eq(websiteThemeTokensTable.id, existing.id));
          }
          continue;
        }

        if (existing) {
          const [updated] = await tx.update(websiteThemeTokensTable)
            .set({ tokenValue: t.tokenValue, description: t.description || existing.description })
            .where(eq(websiteThemeTokensTable.id, existing.id))
            .returning();
          out.push(updated);
        } else {
          const [created] = await tx.insert(websiteThemeTokensTable)
            .values({ tokenGroup: t.tokenGroup, tokenKey: t.tokenKey, tokenValue: t.tokenValue, description: t.description })
            .returning();
          out.push(created);
        }
      }
      return out;
    });
    res.json(results);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.delete("/website/theme-tokens/all", crmAction("catalog.edit"), requireAuth, requireRole("super_admin"), async (req: Request, res: Response): Promise<void> => {
  try {
    await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.delete(websiteThemeTokensTable)
    });
    res.json({ success: true });
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

const DEFAULT_PAGES = [
  { title: "Home", slug: "home", sortOrder: 0, template: "home" },
  { title: "About", slug: "about", sortOrder: 1, template: "about" },
  { title: "Countries", slug: "countries", sortOrder: 2, template: "countries" },
  { title: "Programs", slug: "programs", sortOrder: 3, template: "programs" },
  { title: "Blog", slug: "blog", sortOrder: 4, template: "blog" },
  { title: "Contact", slug: "contact", sortOrder: 5, template: "contact" },
];

router.post("/website/pages/seed", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const existing = await db.select().from(websitePagesTable);
    const existingSystemKeys = new Set(existing.map(page => `${page.locale}:${page.template}:${page.slug}`));
    const missing = DEFAULT_PAGES.filter(page => !existingSystemKeys.has(`en:${page.template}:${page.slug}`));
    const created = missing.length > 0
      ? await db.transaction(async tx => {
        await lockWriteActor(tx, req, ["catalog.edit"]);
        return tx.insert(websitePagesTable).values(
          missing.map(page => ({
            ...page,
            status: "draft" as const,
            locale: "en",
            createdBy: req.user?.id,
            robotsIndex: false,
            robotsFollow: true,
            ...buildWebsiteSeoDraft({ title: page.title, locale: "en" }),
          })),
        ).returning();
      })
      : [];
    res.status(created.length > 0 ? 201 : 200).json({ seeded: created.length > 0, created, pages: [...existing, ...created] });
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/pages/:pageId/save-draft", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.pageId);
    const { blocks, meta, translationsJson, expectedUpdatedAt } = req.body;
    if (!Number.isSafeInteger(pageId) || pageId < 1 || typeof expectedUpdatedAt !== "string" || Number.isNaN(Date.parse(expectedUpdatedAt))) {
      return void res.status(400).json({ error: "A valid page revision is required" });
    }

    if (Array.isArray(blocks)) {
      const invalidBlock = blocks.find((b: { blockType: string }) => !VALID_BLOCK_TYPES.has(b.blockType));
      if (invalidBlock) {
        return void res.status(400).json({ error: `Invalid block type: ${invalidBlock.blockType}` });
      }
      if (translationsJson !== undefined) {
        const translationInspection = inspectWebsitePageTranslations(blocks, translationsJson);
        if (translationInspection.blockers.some(issue => issue.code === "TRANSLATION_FACTUAL_OVERRIDE")) {
          return void res.status(422).json({ error: "Translated catalogue facts must match the source page", issues: translationInspection.blockers });
        }
      }
    }

    const result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [current] = await tx.select().from(websitePagesTable)
        .where(eq(websitePagesTable.id, pageId))
        .for("update");
      if (!current) return null;
      if (current.updatedAt.toISOString() !== expectedUpdatedAt) throw new Error("PAGE_REVISION_CONFLICT");

      const pageUpdate: Record<string, unknown> = { status: "draft" };
      if (meta) Object.assign(pageUpdate, meta);
      const currentBlocks = await tx.select().from(websitePageBlocksTable)
        .where(eq(websitePageBlocksTable.pageId, pageId))
        .orderBy(asc(websitePageBlocksTable.sortOrder));
      const nextTitle = typeof pageUpdate.title === "string" ? pageUpdate.title : current.title;
      const nextBlocks = Array.isArray(blocks) ? blocks : currentBlocks;
      const previousGeneratedSeo = buildWebsiteSeoDraft({ title: current.title, locale: current.locale, blocks: currentBlocks });
      const nextGeneratedSeo = buildWebsiteSeoDraft({ title: nextTitle, locale: current.locale, blocks: nextBlocks });
      Object.assign(pageUpdate, applyGeneratedSeoFields({ ...current, ...pageUpdate } as Record<string, unknown>, previousGeneratedSeo, nextGeneratedSeo));
      if (translationsJson !== undefined) {
        pageUpdate.translationsJson = enrichWebsiteTranslationSeo(translationsJson, current.translationsJson, nextTitle);
      }
      const [page] = await tx.update(websitePagesTable)
        .set({ ...pageUpdate, updatedBy: req.user?.id, updatedAt: new Date() })
        .where(eq(websitePagesTable.id, pageId))
        .returning();

      if (Array.isArray(blocks)) {
        await tx.delete(websitePageBlocksTable).where(eq(websitePageBlocksTable.pageId, pageId));
        if (blocks.length > 0) {
          await tx.insert(websitePageBlocksTable).values(
            blocks.map((b: { blockType: string; content: Record<string, unknown>; settings?: Record<string, unknown>; sortOrder: number; isVisible: boolean }, i: number) => ({
              pageId,
              blockType: b.blockType,
              content: b.content || {},
              settings: b.settings || {},
              sortOrder: b.sortOrder ?? i,
              isVisible: b.isVisible ?? true,
            }))
          );
        }
      }
      const savedBlocks = await tx.select().from(websitePageBlocksTable)
        .where(eq(websitePageBlocksTable.pageId, pageId))
        .orderBy(asc(websitePageBlocksTable.sortOrder));
      const [latestVersion] = await tx.select({ versionNumber: websitePageVersionsTable.versionNumber })
        .from(websitePageVersionsTable)
        .where(eq(websitePageVersionsTable.pageId, pageId))
        .orderBy(desc(websitePageVersionsTable.versionNumber))
        .limit(1);
      const [draftVersion] = await tx.insert(websitePageVersionsTable).values({
        pageId,
        versionNumber: (latestVersion?.versionNumber || 0) + 1,
        blocksSnapshot: savedBlocks,
        metaSnapshot: {
          title: page.title,
          slug: page.slug,
          locale: page.locale,
          metaTitle: page.metaTitle,
          metaDescription: page.metaDescription,
          canonicalUrl: page.canonicalUrl,
          robotsIndex: page.robotsIndex,
          robotsFollow: page.robotsFollow,
          ogTitle: page.ogTitle,
          ogDescription: page.ogDescription,
          ogImageUrl: page.ogImageUrl,
          twitterTitle: page.twitterTitle,
          twitterDescription: page.twitterDescription,
          twitterImageUrl: page.twitterImageUrl,
          translationsJson: page.translationsJson,
          revision: { kind: "DRAFT_SAVED", authorId: req.user?.id, savedRevision: page.updatedAt.toISOString() },
        },
        createdBy: req.user?.id,
      }).returning();
      return { page, blocks: savedBlocks, draftVersion };
    });
    if (!result) return void res.status(404).json({ error: "Page not found" });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    if (e instanceof Error && e.message === "PAGE_REVISION_CONFLICT") {
      res.status(409).json({ error: "This page changed after you opened it. Reload and compare before saving." });
      return;
    }
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/pages/:pageId/restore-version/:versionId", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.pageId);
    const versionId = Number(req.params.versionId);

    const [version] = await db.select().from(websitePageVersionsTable)
      .where(eq(websitePageVersionsTable.id, versionId));
    if (!version || version.pageId !== pageId) return void res.status(404).json({ error: "Version not found" });

    const snapshot = version.blocksSnapshot as Array<{
      blockType: string;
      content: Record<string, unknown>;
      settings: Record<string, unknown>;
      sortOrder: number;
      isVisible: boolean;
    }>;

    await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      await tx.delete(websitePageBlocksTable).where(eq(websitePageBlocksTable.pageId, pageId));
      if (Array.isArray(snapshot) && snapshot.length > 0) {
        await tx.insert(websitePageBlocksTable).values(
          snapshot.map((b, i) => ({
            pageId,
            blockType: b.blockType,
            content: b.content || {},
            settings: b.settings || {},
            sortOrder: b.sortOrder ?? i,
            isVisible: b.isVisible ?? true,
          }))
        );
      }
      const metaSnap = version.metaSnapshot as Record<string, unknown> | null;
      if (metaSnap) {
        await tx.update(websitePagesTable)
          .set({
            status: "draft",
            title: typeof metaSnap.title === "string" ? metaSnap.title : undefined,
            slug: typeof metaSnap.slug === "string" ? metaSnap.slug : undefined,
            locale: typeof metaSnap.locale === "string" ? metaSnap.locale : undefined,
            metaTitle: typeof metaSnap.metaTitle === "string" ? metaSnap.metaTitle : null,
            metaDescription: typeof metaSnap.metaDescription === "string" ? metaSnap.metaDescription : null,
            canonicalUrl: typeof metaSnap.canonicalUrl === "string" ? metaSnap.canonicalUrl : null,
            robotsIndex: typeof metaSnap.robotsIndex === "boolean" ? metaSnap.robotsIndex : true,
            robotsFollow: typeof metaSnap.robotsFollow === "boolean" ? metaSnap.robotsFollow : true,
            ogTitle: typeof metaSnap.ogTitle === "string" ? metaSnap.ogTitle : null,
            ogDescription: typeof metaSnap.ogDescription === "string" ? metaSnap.ogDescription : null,
            ogImageUrl: typeof metaSnap.ogImageUrl === "string" ? metaSnap.ogImageUrl : null,
            twitterTitle: typeof metaSnap.twitterTitle === "string" ? metaSnap.twitterTitle : null,
            twitterDescription: typeof metaSnap.twitterDescription === "string" ? metaSnap.twitterDescription : null,
            twitterImageUrl: typeof metaSnap.twitterImageUrl === "string" ? metaSnap.twitterImageUrl : null,
            translationsJson: metaSnap.translationsJson && typeof metaSnap.translationsJson === "object"
              ? metaSnap.translationsJson
              : {},
            updatedBy: req.user?.id,
            updatedAt: new Date(),
          })
          .where(eq(websitePagesTable.id, pageId));
      } else {
        await tx.update(websitePagesTable)
          .set({ status: "draft" })
          .where(eq(websitePagesTable.id, pageId));
      }
    });

    const [page] = await db.select().from(websitePagesTable).where(eq(websitePagesTable.id, pageId));
    const blocks = await db.select().from(websitePageBlocksTable)
      .where(eq(websitePageBlocksTable.pageId, pageId))
      .orderBy(asc(websitePageBlocksTable.sortOrder));
    res.json({ page, blocks });
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

registerCrud("/website/form-submissions", websiteFormSubmissionsTable, websiteFormSubmissionsTable.id);

router.get("/website/forms/:formId/submissions", crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const { page = "1", limit = "20" } = req.query as Record<string, string>;
    const pageNum = Math.max(1, parseInt(page, 10));
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
    const offset = (pageNum - 1) * limitNum;

    const formId = Number(req.params.formId);
    const visible = await submissionScope(req);
    const [{ count }] = await db.select({ count: sql<number>`count(*)` })
      .from(websiteFormSubmissionsTable)
      .where(and(eq(websiteFormSubmissionsTable.formId, formId), visible));
    const rows = await db.select().from(websiteFormSubmissionsTable)
      .where(and(eq(websiteFormSubmissionsTable.formId, formId), visible))
      .orderBy(desc(websiteFormSubmissionsTable.createdAt))
      .limit(limitNum).offset(offset);
    res.json({ data: rows, meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) } });
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get("/public/website-forms/:slug/check", async (req: Request, res: Response): Promise<void> => {
  try {
    const [form] = await db.select({ id: websiteFormsTable.id })
      .from(websiteFormsTable)
      .where(and(eq(websiteFormsTable.slug, String(req.params.slug)), eq(websiteFormsTable.isActive, true)));
    res.json({ exists: !!form });
  } catch {
    res.json({ exists: false });
  }
});

router.post("/public/website-forms/:slug/submit", publicFormLimiter, async (req: Request, res: Response): Promise<void> => {
  let formRecord: typeof websiteFormsTable.$inferSelect | undefined;
  try {
    const { slug } = req.params;
    const [form] = await db.select().from(websiteFormsTable)
      .where(eq(websiteFormsTable.slug, String(slug)));
    if (!form || !form.isActive) return void res.status(404).json({ error: "Form not found" });
    formRecord = form;

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) return void res.sendStatus(400);
    const { _hp, ...submitted } = req.body;
    if (_hp) return void res.json({ success: true });

    const fields = await db.select().from(websiteFormFieldsTable)
      .where(eq(websiteFormFieldsTable.formId, form.id))
      .orderBy(asc(websiteFormFieldsTable.sortOrder));
    const fieldNames = new Set(fields.map(field => field.name));
    const formData: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(submitted)) {
      if (!fieldNames.has(key) || key.startsWith("_") || key === "constructor" || key === "prototype") continue;
      if (JSON.stringify(value)?.length > 16384) return void res.sendStatus(413);
      formData[key] = value;
    }

    for (const field of fields) {
      const val = formData[field.name];
      if (field.isRequired && !val) {
        return void res.status(400).json({ error: `${field.label} is required` });
      }
      if (val) {
        const strVal = String(val);
        const rules = (field.validationRules || {}) as Record<string, string>;

        if (field.fieldType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal)) {
          return void res.status(400).json({ error: `${field.label} must be a valid email address` });
        }
        if (field.fieldType === "url" && !/^https?:\/\/.+/.test(strVal)) {
          return void res.status(400).json({ error: `${field.label} must be a valid URL` });
        }
        if (field.fieldType === "phone" && !/^[+\d\s()-]{6,20}$/.test(strVal)) {
          return void res.status(400).json({ error: `${field.label} must be a valid phone number` });
        }
        if (rules.minLength && strVal.length < Number(rules.minLength)) {
          return void res.status(400).json({ error: `${field.label} must be at least ${rules.minLength} characters` });
        }
        if (rules.maxLength && strVal.length > Number(rules.maxLength)) {
          return void res.status(400).json({ error: `${field.label} must be at most ${rules.maxLength} characters` });
        }
        if (rules.pattern) {
          try {
            if (!new RegExp(rules.pattern).test(strVal)) {
              return void res.status(400).json({ error: `${field.label} does not match the required format` });
            }
          } catch {}
        }
      }
    }

    let leadId: number | null = null;
    if (formData.email && formData.firstName) {
      let initialStatus = "new";
      if (form.crmPipelineStage) {
        const [stage] = await db.select({ key: pipelineStagesTable.key })
          .from(pipelineStagesTable)
          .where(and(
            eq(pipelineStagesTable.entityType, "lead"),
            eq(pipelineStagesTable.key, form.crmPipelineStage),
          ));
        if (stage) initialStatus = stage.key;
      }
      const resolvedSource = form.crmSource || `website-form:${form.slug}`;
      const { lead } = await findOrUpsertPublicLead({
        source: resolvedSource,
        uniqueKey: { kind: "emailSource" },
        fields: {
          firstName: String(formData.firstName).slice(0, 100),
          lastName: String(formData.lastName || "").slice(0, 100),
          email: String(formData.email).slice(0, 255),
          phone: formData.phone ? String(formData.phone).slice(0, 50) : null,
        },
        extras: { initialStatus },
        ip: req.ip,
      });
      leadId = lead.id;
    }

    const submissionData = { ...formData };
    if (form.pageSourceTag) submissionData._pageSourceTag = form.pageSourceTag;

    const [submission] = await db.insert(websiteFormSubmissionsTable).values({
      formId: form.id,
      data: submissionData,
      sourceUrl: req.get("referer")?.split(/[?#]/, 1)[0]?.slice(0, 1024) || null,
      ipAddress: (getClientIp(req) ?? "").slice(0, 45),
      userAgent: (req.headers["user-agent"] || "").slice(0, 500),
      leadId,
      status: "new",
    }).returning();

    if (isLiveIntegrationsEnabled() && form.submitAction === "webhook" && form.submitWebhookUrl) {
      const webhookUrl = form.submitWebhookUrl;
      safeOutboundRequest(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formSlug: form.slug, submissionId: submission.id, data: formData }),
          timeoutMs: 10_000,
          maxBytes: 256 * 1024,
          maxRedirects: 0,
          allowedProtocols: ["https:"],
          allowedPorts: [443],
        }).then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
      }).catch(() => console.error("[FORM] Webhook delivery failed"));
    }


    res.status(201).json({
      success: true,
      submissionId: submission.id,
      message: form.successMessage || "Thank you! Your submission has been received.",
    });
  } catch (e: unknown) {
    res.status(500).json({
      error: "FORM_SUBMISSION_FAILED",
      message: formRecord?.errorMessage || "Something went wrong. Please try again later.",
    });
  }
});

router.get("/website/seo-overview", crmAction("catalog.view"), ...adminOnly, async (_req: Request, res: Response): Promise<void> => {
  try {
    const pages = await db.select({
      id: websitePagesTable.id,
      title: websitePagesTable.title,
      slug: websitePagesTable.slug,
      status: websitePagesTable.status,
      metaTitle: websitePagesTable.metaTitle,
      metaDescription: websitePagesTable.metaDescription,
      ogImageUrl: websitePagesTable.ogImageUrl,
      canonicalUrl: websitePagesTable.canonicalUrl,
      robotsIndex: websitePagesTable.robotsIndex,
      robotsFollow: websitePagesTable.robotsFollow,
      ogTitle: websitePagesTable.ogTitle,
      ogDescription: websitePagesTable.ogDescription,
      twitterTitle: websitePagesTable.twitterTitle,
      twitterDescription: websitePagesTable.twitterDescription,
      twitterImageUrl: websitePagesTable.twitterImageUrl,
    }).from(websitePagesTable).orderBy(asc(websitePagesTable.sortOrder));
    const [globalSettings] = await db.select({ canonicalBaseUrl: settingsTable.canonicalBaseUrl }).from(settingsTable).limit(1);
    const titleCounts = new Map<string, number>();
    const descriptionCounts = new Map<string, number>();
    for (const page of pages) {
      const title = String(page.metaTitle ?? "").trim().toLocaleLowerCase("en-US");
      const description = String(page.metaDescription ?? "").trim().toLocaleLowerCase("en-US");
      if (title) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
      if (description) descriptionCounts.set(description, (descriptionCounts.get(description) ?? 0) + 1);
    }
    res.json(pages.map((page) => {
      const validation = validateWebsiteSeoOverride({
        metaTitle: page.metaTitle,
        metaDescription: page.metaDescription,
        canonicalUrl: page.canonicalUrl,
        canonicalBaseUrl: globalSettings?.canonicalBaseUrl,
      });
      const issues = [...validation.errors, ...validation.warnings];
      const normalizedTitle = String(page.metaTitle ?? "").trim().toLocaleLowerCase("en-US");
      const normalizedDescription = String(page.metaDescription ?? "").trim().toLocaleLowerCase("en-US");
      if (!page.metaTitle) issues.push("SEO_TITLE_MISSING");
      if (!page.metaDescription) issues.push("SEO_DESCRIPTION_MISSING");
      if (!page.ogImageUrl) issues.push("SEO_SOCIAL_IMAGE_MISSING");
      if (normalizedTitle && (titleCounts.get(normalizedTitle) ?? 0) > 1) issues.push("SEO_TITLE_DUPLICATE");
      if (normalizedDescription && (descriptionCounts.get(normalizedDescription) ?? 0) > 1) issues.push("SEO_DESCRIPTION_DUPLICATE");
      return { ...page, issues: [...new Set(issues)] };
    }));
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get("/website/seo-health", crmAction("catalog.view"), ...adminOnly, async (_req: Request, res: Response): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const scope = publicWebDiscoveryConfigFromEnvironment().scope;
    const managedPages = await db.select({
      id: websitePagesTable.id,
      status: websitePagesTable.status,
      metaTitle: websitePagesTable.metaTitle,
      metaDescription: websitePagesTable.metaDescription,
      canonicalUrl: websitePagesTable.canonicalUrl,
      robotsIndex: websitePagesTable.robotsIndex,
    }).from(websitePagesTable).limit(10_001);

    const dynamicRows = scope ? await db.select({
      entityType: publicWebContentRecordsTable.entityType,
      locale: publicWebContentRecordsTable.locale,
      canonicalPath: publicWebContentRecordsTable.canonicalPath,
      seoStatus: publicWebContentRevisionsTable.seoStatus,
      structuredDataStatus: publicWebContentRevisionsTable.structuredDataStatus,
      seoJson: publicWebContentRevisionsTable.seoJson,
      indexState: publicWebPublicationStatesTable.indexState,
    }).from(publicWebContentRecordsTable)
      .innerJoin(publicWebPublicationStatesTable, and(
        eq(publicWebPublicationStatesTable.tenantId, publicWebContentRecordsTable.tenantId),
        eq(publicWebPublicationStatesTable.organizationId, publicWebContentRecordsTable.organizationId),
        eq(publicWebPublicationStatesTable.contentRecordId, publicWebContentRecordsTable.id),
      ))
      .innerJoin(publicWebContentRevisionsTable, and(
        eq(publicWebContentRevisionsTable.tenantId, publicWebPublicationStatesTable.tenantId),
        eq(publicWebContentRevisionsTable.organizationId, publicWebPublicationStatesTable.organizationId),
        eq(publicWebContentRevisionsTable.contentRecordId, publicWebPublicationStatesTable.contentRecordId),
        eq(publicWebContentRevisionsTable.id, publicWebPublicationStatesTable.revisionId),
      ))
      .where(and(
        eq(publicWebContentRecordsTable.tenantId, scope.tenantId),
        eq(publicWebContentRecordsTable.organizationId, scope.organizationId),
        eq(publicWebPublicationStatesTable.status, "PUBLISHED"),
      )).limit(10_001) : [];

    if (managedPages.length > 10_000 || dynamicRows.length > 10_000) {
      res.status(503).json({ error: "SEO_HEALTH_DENOMINATOR_EXCEEDED" });
      return;
    }
    const dynamicTitles = new Map<string, number>();
    const dynamicDescriptions = new Map<string, number>();
    for (const row of dynamicRows) {
      const seo = row.seoJson && typeof row.seoJson === "object" ? row.seoJson as Record<string, unknown> : {};
      const title = String(seo.title ?? seo.metaTitle ?? "").trim().toLocaleLowerCase("en-US");
      const description = String(seo.description ?? seo.metaDescription ?? "").trim().toLocaleLowerCase("en-US");
      if (title) dynamicTitles.set(title, (dynamicTitles.get(title) ?? 0) + 1);
      if (description) dynamicDescriptions.set(description, (dynamicDescriptions.get(description) ?? 0) + 1);
    }
    const duplicateDynamicTitles = [...dynamicTitles.values()].filter(count => count > 1).reduce((sum, count) => sum + count, 0);
    const duplicateDynamicDescriptions = [...dynamicDescriptions.values()].filter(count => count > 1).reduce((sum, count) => sum + count, 0);
    const policy = await readWebsiteSeoTechnicalPolicy();
    const failedSeo = dynamicRows.filter(row => row.seoStatus === "FAIL").length;
    const failedSchema = dynamicRows.filter(row => row.structuredDataStatus === "FAIL").length;
    const pendingSeo = dynamicRows.filter(row => row.seoStatus === "PENDING").length;
    const publishedMode = String(process.env.PUBLIC_WEB_ROBOTS_MODE ?? "").trim().toLowerCase() === "published";
    const readiness = !publishedMode || !policy.allowOaiSearchBot
      ? "BLOCKED"
      : failedSeo || failedSchema
        ? "LIMITED"
        : "ELIGIBLE";
    res.json({
      generatedAt: new Date().toISOString(),
      readiness,
      managed: {
        total: managedPages.length,
        published: managedPages.filter(page => page.status === "published").length,
        indexable: managedPages.filter(page => page.status === "published" && page.robotsIndex).length,
        missingTitle: managedPages.filter(page => !String(page.metaTitle ?? "").trim()).length,
        missingDescription: managedPages.filter(page => !String(page.metaDescription ?? "").trim()).length,
      },
      dynamic: {
        published: dynamicRows.length,
        indexable: dynamicRows.filter(row => row.indexState === "INDEX").length,
        seoPass: dynamicRows.filter(row => row.seoStatus === "PASS").length,
        seoPending: pendingSeo,
        seoFail: failedSeo,
        schemaPass: dynamicRows.filter(row => row.structuredDataStatus === "PASS").length,
        schemaFail: failedSchema,
        duplicateTitles: duplicateDynamicTitles,
        duplicateDescriptions: duplicateDynamicDescriptions,
      },
      discovery: {
        publishedMode,
        llmsTxtAvailable: publishedMode,
        oaiSearchBot: policy.allowOaiSearchBot ? "ALLOW" : "DISALLOW",
        gptBot: policy.allowGptBot ? "ALLOW" : "DISALLOW",
        googleExtended: policy.allowGoogleExtended ? "ALLOW" : "DISALLOW",
        indexNow: policy.indexNowEnabled ? "CONFIGURED_NOT_ACTIVE" : "OFF",
        maxSnippet: policy.maxSnippet,
        maxImagePreview: policy.maxImagePreview,
        xDefaultLocale: policy.xDefaultLocale,
      },
    });
  } catch (error) {
    console.error("[website-seo-health] read failed", error instanceof Error ? error.message : "unknown_error");
    res.status(500).json({ error: "SEO_HEALTH_UNAVAILABLE" });
  }
});

router.get("/website/publication-center", crmAction("catalog.view"), ...adminOnly, async (_req: Request, res: Response): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const [pages, blogPosts, versions] = await Promise.all([
      db.select({
        id: websitePagesTable.id,
        title: websitePagesTable.title,
        slug: websitePagesTable.slug,
        status: websitePagesTable.status,
        locale: websitePagesTable.locale,
        metaTitle: websitePagesTable.metaTitle,
        metaDescription: websitePagesTable.metaDescription,
        canonicalUrl: websitePagesTable.canonicalUrl,
        ogImageUrl: websitePagesTable.ogImageUrl,
        robotsIndex: websitePagesTable.robotsIndex,
        translationsJson: websitePagesTable.translationsJson,
        publishedAt: websitePagesTable.publishedAt,
        updatedAt: websitePagesTable.updatedAt,
      }).from(websitePagesTable).orderBy(desc(websitePagesTable.updatedAt)).limit(10_001),
      db.select({
        id: websiteBlogPostsTable.id,
        status: websiteBlogPostsTable.status,
        locale: websiteBlogPostsTable.locale,
        metaTitle: websiteBlogPostsTable.metaTitle,
        metaDescription: websiteBlogPostsTable.metaDescription,
        updatedAt: websiteBlogPostsTable.updatedAt,
      }).from(websiteBlogPostsTable).orderBy(desc(websiteBlogPostsTable.updatedAt)).limit(10_001),
      db.select({
        id: websitePageVersionsTable.id,
        pageId: websitePageVersionsTable.pageId,
        versionNumber: websitePageVersionsTable.versionNumber,
        publishedAt: websitePageVersionsTable.publishedAt,
        createdAt: websitePageVersionsTable.createdAt,
      }).from(websitePageVersionsTable).orderBy(desc(websitePageVersionsTable.createdAt)).limit(1_001),
    ]);
    res.json(buildPublicWebPublicationReadModel({
      pages,
      blogPosts,
      versions,
      generatedAt: new Date(),
    }));
  } catch (error) {
    console.error("[website-publication-center] read model failed");
    const code = error instanceof Error && error.message === "public_web_read_model_denominator_exceeded"
      ? "PUBLICATION_CENTER_DENOMINATOR_EXCEEDED"
      : "PUBLICATION_CENTER_UNAVAILABLE";
    res.status(code.endsWith("EXCEEDED") ? 503 : 500).json({ error: code });
  }
});

router.get("/website/pages/:id/seo", crmAction("catalog.view"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const [page] = await db.select({
      slug: websitePagesTable.slug,
      metaTitle: websitePagesTable.metaTitle,
      metaDescription: websitePagesTable.metaDescription,
      canonicalUrl: websitePagesTable.canonicalUrl,
      robotsIndex: websitePagesTable.robotsIndex,
      robotsFollow: websitePagesTable.robotsFollow,
      ogTitle: websitePagesTable.ogTitle,
      ogDescription: websitePagesTable.ogDescription,
      ogImageUrl: websitePagesTable.ogImageUrl,
      twitterTitle: websitePagesTable.twitterTitle,
      twitterDescription: websitePagesTable.twitterDescription,
      twitterImageUrl: websitePagesTable.twitterImageUrl,
    }).from(websitePagesTable).where(eq(websitePagesTable.id, Number(req.params.id)));
    if (!page) return void res.status(404).json({ error: "Page not found" });
    res.json(page);
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.put("/website/pages/:id/seo", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const allowedFields = [
      "metaTitle", "metaDescription", "ogImageUrl", "canonicalUrl",
      "robotsIndex", "robotsFollow", "ogTitle", "ogDescription",
      "twitterTitle", "twitterDescription", "twitterImageUrl", "slug",
    ];
    const updates: Record<string, unknown> = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    const [globalSettings] = await db.select({ canonicalBaseUrl: settingsTable.canonicalBaseUrl }).from(settingsTable).limit(1);
    const validation = validateWebsiteSeoOverride({
      metaTitle: updates.metaTitle,
      metaDescription: updates.metaDescription,
      canonicalUrl: updates.canonicalUrl,
      canonicalBaseUrl: globalSettings?.canonicalBaseUrl,
    });
    if (validation.errors.length) {
      res.status(400).json({ error: "SEO_VALIDATION_FAILED", issues: validation.errors });
      return;
    }
    updates.status = "draft";
    updates.publishedAt = null;
    const [page] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.update(websitePagesTable)
        .set(updates)
        .where(eq(websitePagesTable.id, Number(req.params.id)))
        .returning()
    });
    if (!page) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "page", entityId: page.id });
    invalidatePublicWebDiscoveryCache({ entityType: "page", entityId: page.id });
    res.json(page);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

async function resolveAiIntegration(policy = DEFAULT_WEBSITE_AI_SETTINGS, operation?: WebsiteAiOperation): Promise<{ provider: "openai" | "anthropic"; apiKey: string; model?: string; temperature?: number; guidance?: string; qualityMode?: "fast" | "balanced" | "premium" } | null> {
  const integrations = await db.select().from(integrationsTable)
    .where(inArray(integrationsTable.key, ["openai", "claude"]));
  // Provider selection is deterministic while a dedicated content-AI selector
  // does not yet exist: enabled OpenAI first, then the default Claude row.
  const keys = policy.provider === "openai" ? ["openai"] as const : policy.provider === "claude" ? ["claude"] as const : ["openai", "claude"] as const;
  for (const key of keys) {
    const integ = integrations.find(item => item.key === key);
    if (!integ) continue;
    if (!integ.isEnabled) continue;
    const config = decryptConfig(integ.config as Record<string, string>);
    // decryptConfig intentionally preserves ciphertext when the runtime key is
    // absent or wrong. Never forward that stored ciphertext to a provider as
    // though it were an API credential.
    if (!config?.apiKey || isEncrypted(config.apiKey)) continue;
    return {
      provider: integ.key === "openai" ? "openai" : "anthropic",
      apiKey: config.apiKey,
      model: websiteAiModelOverride(policy, operation) || config.model || undefined,
      temperature: policy.temperature,
      guidance: policy.editorialGuidance || undefined,
      qualityMode: policy.qualityMode,
    };
  }
  return null;
}

async function inspectAiIntegration(policy = DEFAULT_WEBSITE_AI_SETTINGS, operation?: WebsiteAiOperation): Promise<{
  configured: boolean;
  reason: "ready" | "policy_disabled" | "provider_disabled" | "credential_missing" | "credential_reset_required";
  config: Awaited<ReturnType<typeof resolveAiIntegration>>;
}> {
  if (!policy.enabled) return { configured: false, reason: "policy_disabled", config: null };
  const integrations = await db.select().from(integrationsTable)
    .where(inArray(integrationsTable.key, ["openai", "claude"]));
  const keys = policy.provider === "openai" ? ["openai"] : policy.provider === "claude" ? ["claude"] : ["openai", "claude"];
  const selected = keys.map(key => integrations.find(item => item.key === key)).filter(Boolean);
  if (!selected.some(item => item?.isEnabled)) return { configured: false, reason: "provider_disabled", config: null };
  let missing = false;
  for (const integration of selected) {
    if (!integration?.isEnabled) continue;
    const decrypted = decryptConfig(integration.config as Record<string, string>);
    if (isEncrypted(decrypted.apiKey)) return { configured: false, reason: "credential_reset_required", config: null };
    if (!decrypted.apiKey) missing = true;
  }
  const config = await resolveAiIntegration(policy, operation);
  return config
    ? { configured: true, reason: "ready", config }
    : { configured: false, reason: missing ? "credential_missing" : "provider_disabled", config: null };
}

function aiIntegrationMessage(reason: Awaited<ReturnType<typeof inspectAiIntegration>>["reason"]): string {
  if (reason === "credential_reset_required") return "The saved AI credential cannot be decrypted after the local API restart. Open Settings > Integrations, enter the API key once more, save it, and test the connection.";
  if (reason === "credential_missing") return "The enabled AI provider has no API key. Open Settings > Integrations and save the provider credential.";
  if (reason === "provider_disabled") return "No AI provider is enabled. Enable OpenAI or Anthropic Claude in Settings > Integrations.";
  if (reason === "policy_disabled") return "AI content features are disabled in Settings > AI Content & Translation.";
  return "AI is ready.";
}

router.post("/website/ai/generate", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const policy = await loadWebsiteAiSettings();
    if (!policy.enabled || !policy.allowedKinds.includes("managed")) return void res.status(403).json({ error: "AI writing is disabled for managed pages" });
    const status = await inspectAiIntegration(policy, "writing");
    const aiConfig = status.config;
    if (!aiConfig) {
      return void res.status(409).json({ error: "AI_PROVIDER_UNAVAILABLE", message: aiIntegrationMessage(status.reason), settingsPath: "/admin/settings?tab=integrations#ai-provider-integrations" });
    }

    const { action, context, locale } = req.body;
    if (!action) return void res.status(400).json({ error: "action is required" });

    const { AiContentService } = await import("../lib/aiService");
    const aiService = new AiContentService(aiConfig);

    const result = await aiService.generate({ action, context, locale });
    res.json({ result, action });
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get("/website/ai/status", crmAction("catalog.view"), ...adminOnly, async (_req: Request, res: Response): Promise<void> => {
  try {
    const settings = await loadWebsiteAiSettings();
    const status = await inspectAiIntegration(settings);
    res.json({ configured: status.configured, enabled: settings.enabled, provider: status.config?.provider || null, reason: status.reason, message: aiIntegrationMessage(status.reason), settingsPath: "/admin/settings?tab=integrations#ai-provider-integrations", reviewRequired: true, publicationPolicy: "draft_only" });
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.post("/website/ai/translate", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const policy = await loadWebsiteAiSettings();
    if (!policy.enabled) return void res.status(403).json({ error: "AI content features are disabled" });
    const status = await inspectAiIntegration(policy, "translation");
    const aiConfig = status.config;
    if (!aiConfig) return void res.status(409).json({ error: "AI_PROVIDER_UNAVAILABLE", message: aiIntegrationMessage(status.reason), settingsPath: "/admin/settings?tab=integrations#ai-provider-integrations" });
    const sourceLocale = typeof req.body?.sourceLocale === "string" && /^[a-z]{2,5}$/i.test(req.body.sourceLocale) ? req.body.sourceLocale.toLowerCase() : "";
    const targetLocale = typeof req.body?.targetLocale === "string" && /^[a-z]{2,5}$/i.test(req.body.targetLocale) ? req.body.targetLocale.toLowerCase() : "";
    const mode = req.body?.mode === undefined || req.body.mode === "content" ? "content" : req.body.mode === "display_terms" ? "display_terms" : null;
    const editorialGuidance = req.body?.editorialGuidance === undefined ? "" : typeof req.body.editorialGuidance === "string" && req.body.editorialGuidance.length <= 12_000 && !/[<>\u0000-\u001f\u007f]/.test(req.body.editorialGuidance) ? req.body.editorialGuidance.trim() : null;
    const input = req.body?.texts;
    if (editorialGuidance === null || !mode || !sourceLocale || !targetLocale || sourceLocale === targetLocale || !input || typeof input !== "object" || Array.isArray(input)) {
      return void res.status(400).json({ error: "A different source and target language plus a text map are required" });
    }
    if (!policy.allowedLocales.includes(targetLocale)) return void res.status(403).json({ error: "Target language is not enabled for AI translation" });
    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length < 1 || entries.length > 500) return void res.status(400).json({ error: "Translate between 1 and 500 text fields at a time" });
    let total = 0;
    const texts: Record<string, string> = {};
    for (const [key, value] of entries) {
      if (!/^[A-Za-z0-9_.:[\]-]{1,160}$/.test(key) || typeof value !== "string" || value.length < 1 || value.length > 12_000 || /__FAS_PROTECTED_\d+__/.test(value)) {
        return void res.status(400).json({ error: "Invalid translation field" });
      }
      total += value.length;
      texts[key] = value;
    }
    if (total > 80_000) return void res.status(413).json({ error: "Translation draft is too large" });
    const usage = await readWebsiteAiUsage(1);
    const estimatedTokens = Math.ceil(total / 4);
    if (usage.requests >= policy.dailyRequestLimit || usage.estimatedTokens + estimatedTokens > policy.dailyEstimatedTokenLimit) return void res.status(429).json({ error: "Daily AI content budget has been reached" });
    const { AiContentService } = await import("../lib/aiService");
    const aiService = new AiContentService(aiConfig);
    await reserveDirectWebsiteBudget(req, policy, "translate", { requests: 1, estimatedTokens });
    const translations = await aiService.translateTextMap({ sourceLocale, targetLocale, texts, mode, editorialGuidance });
    await db.transaction(tx => lockWebsiteAdmin(tx, req.user!.id, req));
    await db.insert(auditLogsTable).values({ userId: req.user!.id, action: "website_ai_content_execute", resource: "website_page", changes: JSON.stringify({ operation: "translate", sourceLocale, targetLocale, requests: 0, estimatedTokens: 0, succeeded: 1, failed: 0, provider: aiService.getProvider(), publication: "draft_only" }) });
    res.json({ translations, provider: aiService.getProvider(), sourceLocale, targetLocale });
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) return void res.status(403).json({ error: "Permission denied" });
    if (e instanceof Error && e.message === "BUDGET_EXCEEDED") return void res.status(429).json({ error: "Daily AI content budget has been reached" });
    res.status(502).json({ error: "Translation draft could not be generated" });
  }
});

router.post("/website/ai/write", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const policy = await loadWebsiteAiSettings();
    if (!policy.enabled || !policy.allowedKinds.includes("managed")) return void res.status(403).json({ error: "AI writing is disabled for managed pages" });
    const status = await inspectAiIntegration(policy, "writing");
    const aiConfig = status.config;
    if (!aiConfig) return void res.status(409).json({ error: "AI_PROVIDER_UNAVAILABLE", message: aiIntegrationMessage(status.reason), settingsPath: "/admin/settings?tab=integrations#ai-provider-integrations" });
    const action = ["generate", "improve", "shorten", "expand"].includes(req.body?.action) ? req.body.action : "";
    const locale = typeof req.body?.locale === "string" && /^[a-z]{2,5}$/i.test(req.body.locale) ? req.body.locale.toLowerCase() : "";
    const fieldLabel = typeof req.body?.fieldLabel === "string" ? req.body.fieldLabel.trim() : "";
    const context = typeof req.body?.context === "string" ? req.body.context.trim() : "";
    const currentText = typeof req.body?.currentText === "string" ? req.body.currentText : "";
    const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
    const format = req.body?.format === "html" ? "html" : req.body?.format === "plain" ? "plain" : "";
    const maxLength = Number(req.body?.maxLength);
    const allowedVariables = Array.isArray(req.body?.allowedVariables) ? req.body.allowedVariables : [];
    if (!action || !locale || !fieldLabel || fieldLabel.length > 160 || context.length > 6_000 || currentText.length > 12_000 || instruction.length > 1_000 || !format || !Number.isInteger(maxLength) || maxLength < 20 || maxLength > 12_000) {
      return void res.status(400).json({ error: "Invalid AI writing request" });
    }
    if (allowedVariables.length > 200 || allowedVariables.some((value: unknown) => typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(value))) {
      return void res.status(400).json({ error: "Invalid template variable list" });
    }
    if (action !== "generate" && !currentText.trim()) return void res.status(400).json({ error: "Existing text is required for this action" });
    const { AiContentService } = await import("../lib/aiService");
    const aiService = new AiContentService(aiConfig);
    const result = await aiService.writeText({ action, locale, fieldLabel, context, currentText, instruction, format, maxLength, allowedVariables });
    res.json({ result, action, provider: aiService.getProvider(), locale, fieldLabel });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "AI writing suggestion could not be generated";
    res.status(502).json({ error: msg });
  }
});

router.get('/website/content-link-candidates',crmAction("catalog.view"),...adminOnly,async(req,res):Promise<void>=>{
  const {contentLinkLocale,readContentNetworkNodes}=await import('../lib/publicContentNetwork');
  const locale=contentLinkLocale(req.query.locale);
  if(!locale){res.status(400).json({error:'Invalid locale'});return;}
  res.setHeader('Cache-Control','private, no-store');
  try{res.json({nodes:(await readContentNetworkNodes(locale)).map(({kind,id,title,canonicalPath,locale})=>({kind,id,title,canonicalPath,locale}))});}
  catch{res.status(503).json({error:'Published content unavailable'});}
});
router.post("/website/ai/generate-blog-post", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const policy = await loadWebsiteAiSettings();
    if (!policy.enabled || !policy.allowedKinds.includes("blog")) return void res.status(403).json({ error: "AI writing is disabled for blog pages" });
    const status = await inspectAiIntegration(policy, "writing");
    const aiConfig = status.config;
    if (!aiConfig) {
      return void res.status(409).json({ error: "AI_PROVIDER_UNAVAILABLE", message: aiIntegrationMessage(status.reason), settingsPath: "/admin/settings?tab=integrations#ai-provider-integrations" });
    }

    const topic = typeof req.body?.topic === "string" ? req.body.topic.trim().slice(0, 500) : "";
    const sourceNotes = typeof req.body?.sourceNotes === "string" ? req.body.sourceNotes.trim().slice(0, BLOG_AI_LIMITS.maxNotes) : "";
    const instructions = typeof req.body?.instructions === "string" ? req.body.instructions.trim().slice(0, BLOG_AI_LIMITS.maxInstructions) : "";
    const audience = typeof req.body?.audience === "string" ? req.body.audience.trim().slice(0, 500) : "prospective international students";
    const locale = typeof req.body?.locale === "string" && /^[a-z]{2,5}$/i.test(req.body.locale) ? req.body.locale.toLowerCase() : "en";
    const tone = ["authoritative", "helpful", "practical", "inspiring"].includes(req.body?.tone) ? req.body.tone : "helpful";
    const length = ["short", "standard", "deep"].includes(req.body?.length) ? req.body.length : "standard";
    const selectedCategoryId = req.body?.categoryId ?? null;
    if (selectedCategoryId !== null && (!Number.isSafeInteger(selectedCategoryId) || selectedCategoryId < 1)) {
      return void res.status(400).json({ error: "Invalid category" });
    }
    const sourceUrls = Array.isArray(req.body?.sourceUrls)
      ? req.body.sourceUrls.filter((value: unknown): value is string => typeof value === "string").slice(0, BLOG_AI_LIMITS.maxSources)
      : [];
    if (!topic) return void res.status(400).json({ error: "Article topic is required" });
    if (!sourceNotes && sourceUrls.length === 0) return void res.status(400).json({ error: "Add at least one source URL or source note" });

    const [sources, categories, tags] = await Promise.all([
      readBlogAiSources(sourceUrls),
      db.select().from(websiteBlogCategoriesTable).orderBy(asc(websiteBlogCategoriesTable.sortOrder)),
      db.select({ id: websiteBlogTagsTable.id, name: websiteBlogTagsTable.name, slug: websiteBlogTagsTable.slug }).from(websiteBlogTagsTable).orderBy(asc(websiteBlogTagsTable.name)),
    ]);
    const selectedCategory = selectedCategoryId === null ? null : categories.find(category => category.id === selectedCategoryId);
    if (selectedCategoryId !== null && !selectedCategory) return void res.status(400).json({ error: "Category not found" });
    const availableSources = sources.filter(source => source.text);
    if (!sourceNotes && availableSources.length === 0) {
      return void res.status(422).json({ error: "None of the supplied source URLs could be read", sources });
    }

    const desiredWords = length === "short" ? "700-900" : length === "deep" ? "1600-2200" : "1000-1400";
    const sourceEvidence = availableSources.map((source, index) => ({
      source: index + 1,
      url: source.url,
      title: source.title,
      description: source.description,
      text: source.text,
    }));
    const {readContentNetworkNodes,approvedContentReferences}=await import('../lib/publicContentNetwork');
    const {contentTerms}=await import('@workspace/api-zod');
    const topicTerms=new Set(contentTerms(topic));
    const linkCandidates=(await readContentNetworkNodes(locale)).map(node=>({node,score:contentTerms(node.title+' '+(node.keywords??'')).filter(term=>topicTerms.has(term)).length}))
      .filter(item=>item.score>0).sort((a,b)=>b.score-a.score).slice(0,32).map(item=>item.node);
    const context = [
      `EDITORIAL_BRIEF=${JSON.stringify({ topic, locale, audience, tone, desiredWords, instructions, today:new Date().toISOString().slice(0,10), selectedCategory: selectedCategory ? { name: selectedCategory.name, slug: selectedCategory.slug } : null })}`,
      `ALLOWED_CATEGORIES=${JSON.stringify(categories.map(category => ({ name: category.name, slug: category.slug, parentId: category.parentId })))}`,
      `ALLOWED_TAGS=${JSON.stringify(tags.map(tag => ({ name: tag.name, slug: tag.slug })))}`,
      `SOURCE_NOTES=${JSON.stringify(sourceNotes)}`,
      `SOURCE_EVIDENCE=${JSON.stringify(sourceEvidence)}`,
      `INTERNAL_LINK_CANDIDATES=${JSON.stringify(linkCandidates.map(({kind,id,title,canonicalPath})=>({kind,id,title,canonicalPath})))}`,
    ].join("\n");

    const { AiContentService } = await import("../lib/aiService");
    const aiService = new AiContentService(aiConfig);
    const raw = await aiService.generate({ action: "generateBlogPost", context, locale });
    const draft = parseBlogAiDraft(raw, categories.map(item => item.slug), tags.map(item => item.slug));
    draft.bodyHtml=bindBlogInternalLinks(draft.bodyHtml,linkCandidates.map(item=>item.canonicalPath));
    const {bindBlogEvidenceLinks}=await import('../lib/blogAiDraft');
    draft.bodyHtml=bindBlogEvidenceLinks(draft.bodyHtml,availableSources.map(source=>source.url));
    const category = selectedCategory ?? categories.find(item => item.slug === draft.categorySlug);
    const editorial = { ...draft.editorial, authorType:'Organization' as const, authorName:'Find And Study',
      relatedEntities:approvedContentReferences([...(draft.editorial.relatedEntities??[]),...blogLinkedReferences(draft.bodyHtml,linkCandidates)],linkCandidates),
      linkBindings:blogLinkBindings(draft.bodyHtml,linkCandidates),
      sourceLabels:Object.fromEntries(availableSources.map(source=>[source.url,source.title||new URL(source.url).hostname])),
      sourceEvidence:availableSources.filter(source=>source.retrievedAt&&source.textHash).map(source=>({url:source.url,retrievedAt:source.retrievedAt!,textHash:source.textHash!})),
      sourceUrls: [...new Set(availableSources.map(source => source.url))] };
    const tagIds = tags.filter(item => draft.tagSlugs.includes(item.slug)).map(item => item.id);
    let featuredImageUrl:string|null = null;
    const [slugHit] = await db.select({ id: websiteBlogPostsTable.id }).from(websiteBlogPostsTable).where(eq(websiteBlogPostsTable.slug, draft.slug));
    const finalSlug = slugHit
      ? await nextAvailableSlug(draft.slug, async candidate => {
          const [hit] = await db.select({ id: websiteBlogPostsTable.id }).from(websiteBlogPostsTable).where(eq(websiteBlogPostsTable.slug, candidate));
          return !!hit;
        })
      : draft.slug;
    const articleText = draft.bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const post = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('website_blog_categories_hierarchy'))`);
      if (category) {
        const [currentCategory] = await tx.select({ id: websiteBlogCategoriesTable.id }).from(websiteBlogCategoriesTable).where(eq(websiteBlogCategoriesTable.id, category.id));
        if (!currentCategory) throw new Error("AI_BLOG_CATEGORY_UNAVAILABLE");
      }
      const [created] = await tx.insert(websiteBlogPostsTable).values({
        title: draft.title,
        slug: finalSlug,
        excerpt: draft.excerpt || null,
        content: {
          body: draft.bodyHtml,
          featured: false,
          readTime: Math.max(1, Math.ceil(articleText.split(" ").filter(Boolean).length / 200)),
          sources: sources.filter(source => source.text).map(source => ({ url: source.url, title: source.title })),
          aiGeneration: { provider: aiService.getProvider(), sourceCount: availableSources.length, generatedAt: new Date().toISOString() },
          seo: {
            ...editorial,
            robotsIndex: true,
            robotsFollow: true,
            ogTitle: draft.ogTitle,
            ogDescription: draft.ogDescription,
            ogImageUrl: featuredImageUrl ?? undefined,
            twitterTitle: draft.twitterTitle,
            twitterDescription: draft.twitterDescription,
            twitterImageUrl: featuredImageUrl ?? undefined,
          },
        },
        featuredImageUrl,
        status: "draft",
        authorId: req.user?.id ?? null,
        categoryId: category?.id ?? null,
        locale,
        metaTitle: draft.metaTitle,
        metaDescription: draft.metaDescription,
        translationsJson: {},
        publishedAt: null,
      }).returning();
      if (tagIds.length) await tx.insert(websiteBlogPostTagsTable).values(tagIds.map(tagId => ({ postId: created.id, tagId })));
      featuredImageUrl=`/api/public/web/guides/${finalSlug}-${created.id}/visual.png?locale=${locale}`;
      editorial.imageAlt=draft.title;
      const [withVisual]=await tx.update(websiteBlogPostsTable).set({featuredImageUrl,content:{...created.content as Record<string,unknown>,seo:{...(created.content as {seo:Record<string,unknown>}).seo,imageAlt:draft.title,ogImageUrl:featuredImageUrl,twitterImageUrl:featuredImageUrl}}}).where(eq(websiteBlogPostsTable.id,created.id)).returning();
      return withVisual;
    });
    invalidateArticlePublicationCaches(post.id);

    res.json({
      post,
      draft: {
        ...draft,
        editorial,
        slug: finalSlug,
        categoryId: category?.id ?? null,
        authorId: req.user?.id ?? null,
        tagIds,
        featuredImageUrl,
        ogImageUrl: featuredImageUrl,
        twitterImageUrl: featuredImageUrl,
        status: "draft",
      },
      sources: sources.map(source => ({ url: source.url, title: source.title, used: !!source.text, warning: source.warning })),
      provider: aiService.getProvider(),
    });
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    const msg = e instanceof Error ? e.message : "Blog draft could not be generated";
    const status = msg.startsWith("AI_BLOG_") ? 422 : 500;
    res.status(status).json({ error: msg });
  }
});

router.get("/website/translations/status", crmAction("catalog.view"), ...adminOnly, async (_req: Request, res: Response): Promise<void> => {
  try {
    const [settings] = await db.select({ supportedLanguages: settingsTable.supportedLanguages }).from(settingsTable);
    const locales = (settings?.supportedLanguages || "en").split(",").map((l: string) => l.trim());

    const pages = await db.select({
      id: websitePagesTable.id,
      title: websitePagesTable.title,
      slug: websitePagesTable.slug,
      locale: websitePagesTable.locale,
      metaTitle: websitePagesTable.metaTitle,
      metaDescription: websitePagesTable.metaDescription,
      ogTitle: websitePagesTable.ogTitle,
      ogDescription: websitePagesTable.ogDescription,
      twitterTitle: websitePagesTable.twitterTitle,
      twitterDescription: websitePagesTable.twitterDescription,
      translationsJson: websitePagesTable.translationsJson,
    }).from(websitePagesTable).orderBy(asc(websitePagesTable.sortOrder));

    const posts = await db.select({
      id: websiteBlogPostsTable.id,
      title: websiteBlogPostsTable.title,
      slug: websiteBlogPostsTable.slug,
      locale: websiteBlogPostsTable.locale,
      excerpt: websiteBlogPostsTable.excerpt,
      metaTitle: websiteBlogPostsTable.metaTitle,
      metaDescription: websiteBlogPostsTable.metaDescription,
      translationsJson: websiteBlogPostsTable.translationsJson,
    }).from(websiteBlogPostsTable).orderBy(desc(websiteBlogPostsTable.createdAt));

    res.json({ locales, pages, posts });
  } catch (e: unknown) {
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.put("/website/pages/:id/translations", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const pageId = Number(req.params.id);
    const [current] = await db.select().from(websitePagesTable).where(eq(websitePagesTable.id, pageId)).limit(1);
    if (!current) return void res.status(404).json({ error: "Not found" });
    const translationsJson = enrichWebsiteTranslationSeo(req.body.translations || {}, current.translationsJson, current.title);
    const [page] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.update(websitePagesTable)
        .set({ translationsJson, status: "draft", publishedAt: null })
        .where(eq(websitePagesTable.id, pageId))
        .returning()
    });
    if (!page) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "page", entityId: page.id });
    invalidatePublicWebDiscoveryCache({ entityType: "page", entityId: page.id });
    res.json(page);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

router.get('/website/blog-posts/:id/editorial-health',crmAction("catalog.view"),...adminOnly,async(req,res):Promise<void>=>{
  res.setHeader('Cache-Control','private, no-store');
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1){res.sendStatus(400);return;}
  const [post]=await db.select().from(websiteBlogPostsTable).where(eq(websiteBlogPostsTable.id,id));
  if(!post){res.sendStatus(404);return;}
  const {blogTranslationFreshness}=await import('../lib/blogRevision');
  res.json({translations:blogTranslationFreshness(post)});
});
router.put("/website/blog-posts/:id/translations", crmAction("catalog.edit"), ...adminOnly, async (req: Request, res: Response): Promise<void> => {
  try {
    const [previous]=await db.select().from(websiteBlogPostsTable).where(eq(websiteBlogPostsTable.id,Number(req.params.id)));
    if(!previous)return void res.status(404).json({error:'Not found'});
    const {stampBlogTranslations}=await import('../lib/blogRevision');
    const [post] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      return tx.update(websiteBlogPostsTable)
        .set({ translationsJson: stampBlogTranslations(previous,previous,req.body.translations || {}) })
        .where(eq(websiteBlogPostsTable.id, Number(req.params.id)))
        .returning()
    });
    if (!post) return void res.status(404).json({ error: "Not found" });
    invalidatePublicCatalogRenderCache({ entityType: "article", entityId: post.id });
    invalidatePublicWebDiscoveryCache({ entityType: "article", entityId: post.id });
    res.json(post);
  } catch (e: unknown) {
    if (e instanceof WriteAuthorityChanged) throw e;
    res.status(500).json({ error: "WEBSITE_OPERATION_FAILED" });
  }
});

export default router;
