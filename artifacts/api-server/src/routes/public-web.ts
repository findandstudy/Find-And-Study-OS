import { blogPresentation, readBlogEditorial } from "@workspace/api-zod";
import { Router, type IRouter, type Request, type Response } from "express";
import { db, websiteBlogCategoriesTable, websiteBlogPostsTable, websiteThemeTokensTable } from "@workspace/db";
import { and, desc, eq, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import { blogCategoryTrail } from "@workspace/api-zod";

import {
  getPublicCatalogRenderModel,
} from "../lib/publicCatalogRenderReadModel";
import {
  matchPublicCatalogRenderPath,
} from "../lib/publicCatalogRenderContract";
import {
  buildPublicWebCanonicalPath,
} from "../lib/publicWebContentContract";
import {
  normalizeProgramLocale,
} from "../lib/programTranslationContract";

const router: IRouter = Router();
router.get("/public/web/content-links", async (req,res):Promise<void> => {
  const {contentLinkLocale,readPublicContentLinks}=await import("../lib/publicContentNetwork");
  const locale=contentLinkLocale(req.query.locale);
  const path=typeof req.query.path==='string'?req.query.path:'';
  const {safeContentPath}=await import('@workspace/api-zod');
  if(!locale||!safeContentPath(path,locale)){res.status(400).json({error:'Invalid content path'});return;}
  res.setHeader('Cache-Control','no-store');
  try{res.json({links:await readPublicContentLinks({locale,path})});}
  catch{res.status(503).json({error:'Related content unavailable'});}
});
const PUBLIC_THEME_KEYS = new Set([
  "colors.primary", "colors.secondary", "colors.accent", "colors.background", "colors.card", "colors.border", "colors.text", "colors.muted",
  "colors.heroStart", "colors.heroEnd", "colors.heroText", "colors.heroOverlay", "buttons.primaryBg", "buttons.primaryText",
  "typography.headingFont", "typography.bodyFont", "typography.fontScale", "buttons.borderRadius", "buttons.fontWeight",
  "spacing.sectionPadding", "spacing.cardPadding", "spacing.containerMax", "spacing.gridGap",
]);
const PUBLIC_THEME_COLOR = /^(colors\.|buttons\.(primaryBg|primaryText)$)/;
const PUBLIC_THEME_SAFE_VALUE = /^[A-Za-z0-9 ._-]{1,40}$/;
router.get("/public/web/theme", async (_req, res): Promise<void> => {
  try {
    const rows = await db.select({ tokenGroup: websiteThemeTokensTable.tokenGroup, tokenKey: websiteThemeTokensTable.tokenKey, tokenValue: websiteThemeTokensTable.tokenValue }).from(websiteThemeTokensTable);
    const tokens = Object.fromEntries(rows.flatMap(row => {
      const key = `${row.tokenGroup}.${row.tokenKey}`;
      const valid = PUBLIC_THEME_COLOR.test(key) ? /^#[0-9a-f]{6}$/i.test(row.tokenValue) : PUBLIC_THEME_SAFE_VALUE.test(row.tokenValue);
      return PUBLIC_THEME_KEYS.has(key) && valid ? [[key, row.tokenValue]] : [];
    }));
    res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    res.json({ tokens });
  } catch { res.status(503).json({ error: "Theme unavailable" }); }
});
router.get("/public/web/detail-layouts/:kind", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  const { DETAIL_LAYOUT_KINDS } = await import("../lib/websiteDetailLayoutContract");
  const kind = String(req.params.kind);
  if (!DETAIL_LAYOUT_KINDS.includes(kind as typeof DETAIL_LAYOUT_KINDS[number])) { res.sendStatus(404); return; }
  try {
    const { readPublishedDetailLayout } = await import("../lib/websiteDetailLayouts");
    res.json(await readPublishedDetailLayout(kind as typeof DETAIL_LAYOUT_KINDS[number]));
  } catch { res.status(503).json({ error: "Layout unavailable" }); }
});
const PUBLIC_CACHE_CONTROL =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=3600";

function setPublicHeaders(res: Response): void {
  res.setHeader("Cache-Control", PUBLIC_CACHE_CONTROL);
  res.setHeader("X-Content-Type-Options", "nosniff");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, maximum: number): string {
  return typeof value === "string" ? value.slice(0, maximum).trim() : "";
}

router.get("/public/web/blog-categories", async (_req, res) => {
  try {
    const categories = await db.select({
      id: websiteBlogCategoriesTable.id, name: websiteBlogCategoriesTable.name,
      slug: websiteBlogCategoriesTable.slug, parentId: websiteBlogCategoriesTable.parentId,
    }).from(websiteBlogCategoriesTable);
    setPublicHeaders(res);
    res.json(categories);
  } catch { res.status(503).json({ error: "Categories unavailable" }); }
});

router.get("/public/web/guides", async (req: Request, res: Response): Promise<void> => {
  const locale = normalizeProgramLocale(req.query.locale);
  const rawLimit = Number(req.query.limit ?? 12);
  const limit = Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 24
    ? rawLimit
    : 12;
  const rawCursor = req.query.cursor === undefined ? null : Number(req.query.cursor);
  if (rawCursor !== null && (!Number.isSafeInteger(rawCursor) || rawCursor < 1)) {
    res.status(400).json({ error: "Invalid cursor", code: "PUBLIC_GUIDE_CURSOR_INVALID" });
    return;
  }

  const conditions: any[] = [
    eq(websiteBlogPostsTable.status, "published"),
    isNotNull(websiteBlogPostsTable.publishedAt),
    lte(websiteBlogPostsTable.publishedAt, new Date()),
    or(
      eq(websiteBlogPostsTable.locale, locale),
      sql`${websiteBlogPostsTable.translationsJson} ? ${locale}`,
    ),
  ];
  if (rawCursor !== null) conditions.push(lt(websiteBlogPostsTable.id, rawCursor));
  if (req.query.category !== undefined) {
    if (typeof req.query.category !== "string" || !/^[a-z0-9-]{1,200}$/.test(req.query.category)) {
      res.status(400).json({ error: "Invalid category" }); return;
    }
    const categories = await db.select().from(websiteBlogCategoriesTable);
    const selected = categories.find(category => category.slug === req.query.category);
    const ids = selected ? categories.filter(category =>
      blogCategoryTrail(categories, category.id).some(item => item.id === selected.id)).map(category => category.id) : [];
    conditions.push(ids.length ? inArray(websiteBlogPostsTable.categoryId, ids) : sql`false`);
  }

  const rows = await db
    .select({
      id: websiteBlogPostsTable.id,
      title: websiteBlogPostsTable.title,
      slug: websiteBlogPostsTable.slug,
      excerpt: websiteBlogPostsTable.excerpt,
      content: websiteBlogPostsTable.content,
      sourceLocale: websiteBlogPostsTable.locale,
      translations: websiteBlogPostsTable.translationsJson,
      featuredImageUrl: websiteBlogPostsTable.featuredImageUrl,
      publishedAt: websiteBlogPostsTable.publishedAt,
      updatedAt: websiteBlogPostsTable.updatedAt,
      category: websiteBlogCategoriesTable.name,
    })
    .from(websiteBlogPostsTable)
    .leftJoin(
      websiteBlogCategoriesTable,
      eq(websiteBlogPostsTable.categoryId, websiteBlogCategoriesTable.id),
    )
    .where(and(...conditions))
    .orderBy(desc(websiteBlogPostsTable.id))
    .limit(limit + 1);

  const delivered = rows.slice(0, limit).flatMap((row) => {
    const translations = isRecord(row.translations) ? row.translations : {};
    const translated = isRecord(translations[locale])
      ? translations[locale] as Record<string, unknown>
      : null;
    const source = String(row.sourceLocale || "en").toLowerCase() === locale;
    const title = source ? row.title : text(translated?.title, 500);
    const excerpt = source ? row.excerpt : text(translated?.excerpt, 2_000) || null;
    const body = source
      ? text(isRecord(row.content) ? row.content.body : null, 200_000)
      : text(translated?.body, 200_000);
    if (!title || !body || !row.publishedAt) return [];
    return [{
      id: row.id,
      title,
      excerpt,
      category: row.category,
      readTime: blogPresentation(body, readBlogEditorial(source && isRecord(row.content) ? row.content.seo : translated?.editorial)).readTime,
      featuredImageUrl: row.featuredImageUrl,
      publishedAt: row.publishedAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canonicalPath: buildPublicWebCanonicalPath({
        entityType: "ARTICLE",
        entityId: row.id,
        locale,
        slug: row.slug,
      }),
    }];
  });
  const hasMore = rows.length > limit;
  setPublicHeaders(res);
  res.json({
    data: delivered,
    meta: {
      locale,
      limit,
      hasMore,
      nextCursor: hasMore ? rows[limit - 1]?.id ?? null : null,
      generatedAt: new Date().toISOString(),
    },
  });
});

router.get('/public/web/guides/:routeKey/worksheet.csv',async(req,res):Promise<void>=>{
  const {blogReadingTools}=await import('@workspace/api-zod');
  const {PROGRAM_SUPPORTED_LOCALES}=await import('../lib/programTranslationContract');
  if(typeof req.query.locale!=='string'||!(PROGRAM_SUPPORTED_LOCALES as readonly string[]).includes(req.query.locale)){res.sendStatus(400);return;}
  const locale=req.query.locale;
  const route=matchPublicCatalogRenderPath(`/${locale}/guides/${String(req.params.routeKey)}`);
  if(!route||route.kind!=='article_detail'||!route.identity){res.sendStatus(404);return;}
  res.setHeader('Cache-Control','no-store');
  try{
    const {value}=await getPublicCatalogRenderModel(route);
    if(value.kind!=='article_detail'){res.sendStatus(404);return;}
    const {sanitizePublicHtmlSection}=await import('../lib/publicCatalogRenderContract');
    const {csv}=blogReadingTools(sanitizePublicHtmlSection(value.article.body));
    if(!csv){res.sendStatus(404);return;}
    res.setHeader('Content-Disposition',`attachment; filename="study-worksheet-${value.article.id}-${locale}.csv"`);
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.type('text/csv; charset=utf-8').send(csv);
  }catch{res.sendStatus(503);}
});
router.get('/public/web/guides/:routeKey/visual.png',async(req,res):Promise<void>=>{
  const locale=normalizeProgramLocale(req.query.locale);
  const route=matchPublicCatalogRenderPath(`/${locale}/guides/${String(req.params.routeKey)}`);
  if(!route||route.kind!=='article_detail'||!route.identity){res.sendStatus(404);return;}
  try{
    const {value}=await getPublicCatalogRenderModel(route);
    if(value.kind!=='article_detail'){res.sendStatus(404);return;}
    const {blogGuideVisual}=await import('../lib/blogGuideVisual');
    const png=await blogGuideVisual(value.article.title,value.article.body);
    res.setHeader('Cache-Control','public,max-age=60');res.type('png').send(png);
  }catch{res.sendStatus(503);}
});
router.get("/public/web/guides/:routeKey", async (req: Request, res: Response): Promise<void> => {
  const locale = normalizeProgramLocale(req.query.locale);
  const path = `/${locale}/guides/${String(req.params.routeKey)}`;
  const route = matchPublicCatalogRenderPath(path);
  if (!route || route.kind !== "article_detail" || !route.identity) {
    res.status(400).json({ error: "Invalid guide route", code: "PUBLIC_GUIDE_ROUTE_INVALID" });
    return;
  }
  const rendered = await getPublicCatalogRenderModel(route);
  if (rendered.value.kind === "not_found") {
    res.status(404).json({ error: "Guide not found", code: "PUBLIC_GUIDE_NOT_FOUND" });
    return;
  }
  if (rendered.value.kind !== "article_detail") {
    res.status(500).json({ error: "Guide projection unavailable", code: "PUBLIC_GUIDE_PROJECTION_INVALID" });
    return;
  }
  setPublicHeaders(res);
  res.setHeader("Content-Location", rendered.value.canonicalPath);
  res.json({
    data: rendered.value.article,
    related: rendered.value.relatedArticles,
    meta: {
      locale,
      title: rendered.value.title,
      description: rendered.value.description,
      indexable: rendered.value.indexable,
      canonicalPath: rendered.value.canonicalPath,
      alternatePaths: rendered.value.alternatePaths,
      ...rendered.value.social,
      internalLinkPolicy: rendered.value.relatedArticles.length > 0
        ? "PUBLISHED_INDEXABLE_ONLY"
        : "DISABLED_OR_EMPTY",
      requestedPathIsCanonical: rendered.value.canonicalPath === path,
      generatedAt: new Date().toISOString(),
    },
  });
});

router.get("/public/web/cities/:routeKey", async (req: Request, res: Response): Promise<void> => {
  const locale = normalizeProgramLocale(req.query.locale);
  const path = `/${locale}/cities/${String(req.params.routeKey)}`;
  const route = matchPublicCatalogRenderPath(path);
  if (!route || route.kind !== "city_detail" || !route.identity) {
    res.status(400).json({ error: "Invalid city route", code: "PUBLIC_CITY_ROUTE_INVALID" });
    return;
  }
  const rendered = await getPublicCatalogRenderModel(route);
  if (rendered.value.kind === "not_found") {
    res.status(404).json({ error: "City not found", code: "PUBLIC_CITY_NOT_FOUND" });
    return;
  }
  if (rendered.value.kind !== "city_detail") {
    res.status(500).json({ error: "City projection unavailable", code: "PUBLIC_CITY_PROJECTION_INVALID" });
    return;
  }
  setPublicHeaders(res);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Location", rendered.value.canonicalPath);
  res.json({
    data: rendered.value.city,
    editorial: rendered.value.editorial ?? null,
    meta: {
      locale,
      title: rendered.value.title,
      description: rendered.value.description,
      indexable: rendered.value.indexable,
      canonicalPath: rendered.value.canonicalPath,
      alternatePaths: rendered.value.alternatePaths,
      requestedPathIsCanonical: rendered.value.canonicalPath === path,
      internalLinkPolicy: rendered.value.city.universities.length > 0 || rendered.value.city.programs.length > 0
        ? "PUBLISHED_INDEXABLE_ONLY"
        : "DISABLED_OR_EMPTY",
      generatedAt: new Date().toISOString(),
    },
  });
});

router.get("/public/web/pages/:slug", async (req: Request, res: Response): Promise<void> => {
  const locale = normalizeProgramLocale(req.query.locale);
  const path = `/${locale}/${String(req.params.slug)}`;
  const route = matchPublicCatalogRenderPath(path);
  if (!route || route.kind !== "page_detail") {
    res.status(400).json({ error: "Invalid page route", code: "PUBLIC_PAGE_ROUTE_INVALID" });
    return;
  }
  const rendered = await getPublicCatalogRenderModel(route);
  if (rendered.value.kind === "not_found") {
    res.status(404).json({ error: "Page not found", code: "PUBLIC_PAGE_NOT_FOUND" });
    return;
  }
  if (rendered.value.kind !== "page_detail") {
    res.status(500).json({ error: "Page projection unavailable", code: "PUBLIC_PAGE_PROJECTION_INVALID" });
    return;
  }
  setPublicHeaders(res);
  res.setHeader("Content-Location", rendered.value.canonicalPath);
  res.json({
    data: rendered.value.page,
    meta: {
      locale,
      title: rendered.value.title,
      description: rendered.value.description,
      indexable: rendered.value.indexable,
      canonicalPath: rendered.value.canonicalPath,
      alternatePaths: rendered.value.alternatePaths,
      requestedPathIsCanonical: rendered.value.canonicalPath === path,
      generatedAt: new Date().toISOString(),
    },
  });
});

export default router;
