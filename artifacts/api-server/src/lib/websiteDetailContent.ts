import { lockWebsiteAdmin, lockTranslationLease, currentTranslationLease, type WebsiteAuthority } from "./websiteTranslationAuthority";
import { writeAuditInTransaction } from "./transactionAudit";
import { db, websiteTranslationJobsTable as jobs, websitePagesTable as pages, websitePageBlocksTable as blocks, websitePageVersionsTable as versions, programsTable, universitiesTable, countriesTable, citiesTable, cityExternalFactsTable, destinationsTable } from "@workspace/db";
import { and, asc, eq, desc, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { ensureDetailSeo, inheritEnglishDetailStructure, parseDetailContent, type DetailContent, type DetailContentKind, type DetailSeoFacts } from "./websiteDetailContentContract";
import { countryAliases, countryMatches } from "./websiteCatalogFilters";
import { readPublishedDetailLayout } from "./websiteDetailLayouts";
import { detailTemplateSectionsForLocale } from "./websiteDetailLayoutContract";
import { publicCatalogSources } from "./catalogSourceMetadata";
import { addPublicCatalogConditions, getPublicCatalogPolicy } from "./publicCatalogQueryPolicy";

export const detailContentSlug = (kind: DetailContentKind, entityId: number, locale: string) => `_detail-content-${kind}-${entityId}-${locale}`;
export const detailContentDigest = (pageId: number, updatedAt: string, content: DetailContent) => createHash("sha256").update(JSON.stringify({ pageId, updatedAt, content })).digest("hex");
/** Stable binding used by every non-English page to identify its exact English source. */
export const detailTranslationSourceDigest = (content: DetailContent) => {
  const { translationSource: _translationSource, locale: _locale, ...source } = content;
  return createHash("sha256").update(JSON.stringify({ ...source, locale: "en" })).digest("hex");
};
export async function detailContentEntityExists(kind: DetailContentKind, entityId: number, executor: Pick<typeof db, "select"> = db) {
  const table = kind === "program" ? programsTable : kind === "university" ? universitiesTable : kind === "destination" ? countriesTable : citiesTable;
  return !!(await executor.select({ id: table.id }).from(table).where(eq(table.id, entityId)).limit(1).for("share"))[0];
}

const contextRecord = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const contextText = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;
export function detailSeoFacts(kind: DetailContentKind, payload: unknown): DetailSeoFacts {
  const root = contextRecord(payload);
  const entity = contextRecord(kind === "destination" ? root?.destination : root?.data);
  const name = contextText(entity?.name) ?? contextText(entity?.programName);
  return {
    ...(kind === "city" && name ? { city: name } : contextText(entity?.city) || contextText(entity?.universityCity) ? { city: contextText(entity?.city) ?? contextText(entity?.universityCity) } : {}),
    ...(kind === "destination" && name ? { country: contextText(entity?.country) ?? name } : contextText(entity?.country) || contextText(entity?.universityCountry) ? { country: contextText(entity?.country) ?? contextText(entity?.universityCountry) } : {}),
    ...(kind === "university" && name ? { university: name } : contextText(entity?.universityName) ? { university: contextText(entity?.universityName) } : {}),
    ...(kind === "program" && name ? { program: name } : {}),
  };
}

/** Admin-only authoring facts. Unlike public projections, inactive/hidden rows remain readable. */
export async function readDetailContentEditorContext(kind: DetailContentKind, entityId: number, locale: string) {
  const meta = { locale, indexable: false, canonicalPath: "" };
  if (kind === "destination") {
    const [country] = await db.select({
      id: countriesTable.id,
      name: countriesTable.name,
      code: countriesTable.code,
      sourceMetadata: countriesTable.sourceMetadata,
    }).from(countriesTable).where(eq(countriesTable.id, entityId)).limit(1);
    if (!country) return null;
    const destinations = await db.select({
      name: destinationsTable.name,
      country: destinationsTable.country,
      shortDescription: destinationsTable.shortDescription,
      description: destinationsTable.description,
      language: destinationsTable.language,
      currency: destinationsTable.currency,
      climate: destinationsTable.climate,
    }).from(destinationsTable);
    const destination = destinations.find(row => countryMatches(row.country, country));
    const aliases = countryAliases(country).map(value => value.toLowerCase().trim());
    const countryScope = sql`lower(trim(${universitiesTable.country})) in (${sql.join(aliases.map(value => sql`${value}`), sql`, `)})`;
    const publicUniversityConditions: any[] = [countryScope];
    addPublicCatalogConditions(publicUniversityConditions, await getPublicCatalogPolicy());
    const [[universityCount], [programCount], cityList, universityList, programList] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(universitiesTable).where(countryScope),
      db.select({ count: sql<number>`count(*)` }).from(programsTable).innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id)).where(countryScope),
      db.select({ id: citiesTable.id, name: citiesTable.name }).from(citiesTable)
        .where(eq(citiesTable.countryId, country.id)).orderBy(asc(citiesTable.name)).limit(24),
      db.select({ id: universitiesTable.id, name: universitiesTable.name, city: universitiesTable.city, type: universitiesTable.universityType, isActive: universitiesTable.isActive })
        .from(universitiesTable).where(and(...publicUniversityConditions))
        // Match the anonymous catalogue policy and ordering used by the public
        // country cards. This keeps the translation payload bounded while
        // ensuring every institution that can actually be rendered is included.
        .orderBy(asc(universitiesTable.name), asc(universitiesTable.id)).limit(24),
      db.select({ id: programsTable.id, name: programsTable.name, degree: programsTable.degree, field: programsTable.field, language: programsTable.language, university: universitiesTable.name })
        .from(programsTable).innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .where(countryScope).orderBy(asc(programsTable.name)).limit(32),
    ]);
    return {
      destination: {
        catalogCountryId: country.id,
        name: destination?.name || country.name,
        country: country.name,
        filterCountry: country.name,
        shortDescription: destination?.shortDescription ?? null,
        description: destination?.description ?? null,
        language: destination?.language ?? null,
        currency: destination?.currency ?? null,
        climate: destination?.climate ?? null,
        sourceMetadata: publicCatalogSources(country.sourceMetadata),
      },
      stats: { universityCount: Number(universityCount.count), programCount: Number(programCount.count) },
      cities: cityList, universities: universityList, programs: programList, meta,
    };
  }
  if (kind === "city") {
    const [city] = await db.select({
      id: citiesTable.id, name: citiesTable.name, country: countriesTable.name,
      countryCode: countriesTable.code,
      transportModes: citiesTable.transportModes,
      campusGeography: citiesTable.campusGeography,
      sourceMetadata: citiesTable.sourceMetadata,
    }).from(citiesTable).innerJoin(countriesTable, eq(citiesTable.countryId, countriesTable.id))
      .where(eq(citiesTable.id, entityId)).limit(1);
    if (!city) return null;
    const [externalFacts] = await db.select({
      cityId: cityExternalFactsTable.cityId,
      climateProvider: cityExternalFactsTable.climateProvider,
      climateSourceUrl: cityExternalFactsTable.climateSourceUrl,
      climateSummary: cityExternalFactsTable.climateSummary,
      climateAnnualAverageC: cityExternalFactsTable.climateAnnualAverageC,
      climateMonths: cityExternalFactsTable.climateMonths,
      climateVerifiedAt: cityExternalFactsTable.climateVerifiedAt,
      housingProvider: cityExternalFactsTable.housingProvider,
      housingSourceUrl: cityExternalFactsTable.housingSourceUrl,
      housingSummary: cityExternalFactsTable.housingSummary,
      housingFormats: cityExternalFactsTable.housingFormats,
      housingVerifiedAt: cityExternalFactsTable.housingVerifiedAt,
      updatedAt: cityExternalFactsTable.updatedAt,
    }).from(cityExternalFactsTable).where(eq(cityExternalFactsTable.cityId, city.id)).limit(1);
    const aliases = countryAliases({ name: city.country, code: city.countryCode }).map(value => value.toLowerCase().trim());
    const scope = and(
      sql`lower(trim(${universitiesTable.city})) = lower(trim(${city.name}))`,
      sql`lower(trim(${universitiesTable.country})) in (${sql.join(aliases.map(value => sql`${value}`), sql`, `)})`,
    );
    const [[universityCount], [programCount], languages, universityList, programList] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(universitiesTable).where(scope),
      db.select({ count: sql<number>`count(*)` }).from(programsTable).innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id)).where(scope),
      db.select({ language: sql<string>`min(btrim(${programsTable.language}))` }).from(programsTable)
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .where(and(scope, sql`nullif(btrim(${programsTable.language}), '') is not null`))
        .groupBy(sql`lower(btrim(${programsTable.language}))`),
      db.select({ id: universitiesTable.id, name: universitiesTable.name, type: universitiesTable.universityType })
        .from(universitiesTable).where(scope).orderBy(asc(universitiesTable.name)).limit(24),
      db.select({ id: programsTable.id, name: programsTable.name, degree: programsTable.degree, field: programsTable.field, language: programsTable.language, university: universitiesTable.name })
        .from(programsTable).innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .where(scope).orderBy(asc(programsTable.name)).limit(32),
    ]);
    return { data: {
      ...city, sourceMetadata: publicCatalogSources(city.sourceMetadata), filterCountry: city.country, filterCity: city.name,
      universityCount: Number(universityCount.count), programCount: Number(programCount.count),
      programLanguages: languages.map(row => row.language), externalFacts: externalFacts ?? null,
      universities: universityList, programs: programList,
    }, meta };
  }
  if (kind === "university") {
    // Keep the page editor coupled only to catalogue fields that it actually
    // renders. Selecting the complete table makes an unrelated, newly added
    // admissions column capable of blanking the whole editor when a local or
    // rolling deployment is temporarily one additive migration behind.
    const [university] = await db.select({
      id: universitiesTable.id,
      name: universitiesTable.name,
      country: universitiesTable.country,
      city: universitiesTable.city,
      website: universitiesTable.website,
      logoUrl: universitiesTable.logoUrl,
      description: universitiesTable.description,
      ranking: universitiesTable.ranking,
      isActive: universitiesTable.isActive,
      universityType: universitiesTable.universityType,
      taxType: universitiesTable.taxType,
      taxPercent: universitiesTable.taxPercent,
      qsRanking: universitiesTable.qsRanking,
      timesRanking: universitiesTable.timesRanking,
      shanghaiRanking: universitiesTable.shanghaiRanking,
      cwtsLeidenRanking: universitiesTable.cwtsLeidenRanking,
      address: universitiesTable.address,
      onlinePaymentUrl: universitiesTable.onlinePaymentUrl,
      cricosLink: universitiesTable.cricosLink,
      documentsLink: universitiesTable.documentsLink,
      currentFeeListLink: universitiesTable.currentFeeListLink,
      initialDepositOptions: universitiesTable.initialDepositOptions,
      admissionProcess: universitiesTable.admissionProcess,
      contactPersonName: universitiesTable.contactPersonName,
      contactPersonPhone: universitiesTable.contactPersonPhone,
      contactPersonEmail: universitiesTable.contactPersonEmail,
      status: universitiesTable.status,
      assignedStaffIds: universitiesTable.assignedStaffIds,
      createdAt: universitiesTable.createdAt,
      updatedAt: universitiesTable.updatedAt,
      sourceMetadata: universitiesTable.sourceMetadata,
    }).from(universitiesTable).where(eq(universitiesTable.id, entityId)).limit(1);
    if (!university) return null;
    const [[programCount], programList] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(programsTable).where(eq(programsTable.universityId, entityId)),
      db.select({ id: programsTable.id, name: programsTable.name, degree: programsTable.degree, field: programsTable.field, language: programsTable.language, duration: programsTable.duration })
        .from(programsTable).where(eq(programsTable.universityId, entityId)).orderBy(asc(programsTable.name)).limit(32),
    ]);
    return { data: { ...university, sourceMetadata: publicCatalogSources(university.sourceMetadata) }, programs: programList, meta: { ...meta, programCount: Number(programCount.count) } };
  }
  const [row] = await db.select({
    programId: programsTable.id,
    universityId: programsTable.universityId,
    programName: programsTable.name,
    description: programsTable.description,
    degree: programsTable.degree,
    field: programsTable.field,
    language: programsTable.language,
    duration: programsTable.duration,
    tuitionFee: programsTable.tuitionFee,
    currency: programsTable.currency,
    scholarship: programsTable.scholarship,
    intakesText: programsTable.intakes,
    requirements: programsTable.requirements,
    commissionRate: programsTable.commissionRate,
    applicationFee: programsTable.applicationFee,
    enrollmentFee: programsTable.enrollmentFee,
    advancedFee: programsTable.advancedFee,
    depositFee: programsTable.depositFee,
    serviceFeeAmount: programsTable.serviceFeeAmount,
    discountedFee: programsTable.discountedFee,
    languageFee: programsTable.languageFee,
    feeType: programsTable.feeType,
    refundProcess: programsTable.refundProcess,
    minGpa: programsTable.minGpa,
    minLanguageScore: programsTable.minLanguageScore,
    quota: programsTable.quota,
    isActive: programsTable.isActive,
    createdAt: programsTable.createdAt,
    updatedAt: programsTable.updatedAt,
    sourceMetadata: programsTable.sourceMetadata,
    universityName: universitiesTable.name,
    universityCountry: universitiesTable.country,
    universityCity: universitiesTable.city,
    universityWebsite: universitiesTable.website,
  }).from(programsTable).innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .where(eq(programsTable.id, entityId)).limit(1);
  if (!row) return null;
  return {
    data: {
      id: row.programId,
      universityId: row.universityId,
      name: row.programName,
      description: row.description,
      degree: row.degree,
      field: row.field,
      language: row.language,
      duration: row.duration,
      tuitionFee: row.tuitionFee,
      currency: row.currency,
      scholarship: row.scholarship,
      intakes: row.intakesText,
      requirements: row.requirements,
      commissionRate: row.commissionRate,
      applicationFee: row.applicationFee,
      enrollmentFee: row.enrollmentFee,
      advancedFee: row.advancedFee,
      depositFee: row.depositFee,
      serviceFeeAmount: row.serviceFeeAmount,
      discountedFee: row.discountedFee,
      languageFee: row.languageFee,
      feeType: row.feeType,
      refundProcess: row.refundProcess,
      minGpa: row.minGpa,
      minLanguageScore: row.minLanguageScore,
      quota: row.quota,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      sourceMetadata: publicCatalogSources(row.sourceMetadata),
      universityName: row.universityName,
      universityCountry: row.universityCountry,
      universityCity: row.universityCity,
      universityWebsite: row.universityWebsite,
    },
    intakes: [], prices: [], related: [], meta,
  };
}
export async function readExactPublishedDetailContent(kind: DetailContentKind, entityId: number, locale: string): Promise<DetailContent | null> {
  const [row] = await db.select({ snapshot: versions.blocksSnapshot }).from(pages)
    .innerJoin(versions, eq(versions.pageId, pages.id))
    .where(and(eq(pages.slug, detailContentSlug(kind, entityId, locale)), eq(pages.template, `detail-content:${kind}`), isNotNull(versions.publishedAt), lte(versions.publishedAt, new Date())))
    .orderBy(desc(versions.versionNumber)).limit(1);
  const snapshot = row?.snapshot;
  const content = Array.isArray(snapshot) && snapshot.length === 1 && snapshot[0]?.blockType === "detail_content" ? parseDetailContent(snapshot[0].content) : null;
  return content?.kind === kind && content.entityId === entityId && content.locale === locale ? content : null;
}

/** Exact-locale authored publication check; shared templates alone never open a public entity route. */
export async function hasPublishedDetailContent(kind: DetailContentKind, entityId: number, locale: string): Promise<boolean> {
  return Boolean(await readExactPublishedDetailContent(kind, entityId, locale));
}

/**
 * Resolve every exact-locale authored publication for one detail entity in a
 * single bounded query. This is used for hreflang discovery: shared template
 * copy or an English fallback must never advertise a language URL that has no
 * published page-owned content of its own.
 */
export async function readPublishedDetailContentLocales(
  kind: DetailContentKind,
  entityId: number,
  locales: readonly string[],
): Promise<Set<string>> {
  const candidates = [...new Set(locales.map(locale => locale.trim()).filter(Boolean))].slice(0, 32);
  if (!Number.isSafeInteger(entityId) || entityId < 1 || candidates.length === 0) return new Set();
  const localeBySlug = new Map(candidates.map(locale => [detailContentSlug(kind, entityId, locale), locale]));
  const rows = await db.select({ slug: pages.slug, snapshot: versions.blocksSnapshot }).from(pages)
    .innerJoin(versions, eq(versions.pageId, pages.id))
    .where(and(
      inArray(pages.slug, [...localeBySlug.keys()]),
      eq(pages.template, `detail-content:${kind}`),
      isNotNull(versions.publishedAt),
      lte(versions.publishedAt, new Date()),
    ))
    .orderBy(desc(versions.versionNumber));
  const published = new Set<string>();
  for (const row of rows) {
    const locale = localeBySlug.get(row.slug);
    if (!locale || published.has(locale)) continue;
    const snapshot = row.snapshot;
    const content = Array.isArray(snapshot) && snapshot.length === 1 && snapshot[0]?.blockType === "detail_content"
      ? parseDetailContent(snapshot[0].content)
      : null;
    if (content?.kind === kind && content.entityId === entityId && content.locale === locale) published.add(locale);
  }
  return published;
}

export async function readPublishedDetailContent(kind: DetailContentKind, entityId: number, locale: string): Promise<DetailContent | null> {
  const [localized, english] = await Promise.all([
    readExactPublishedDetailContent(kind, entityId, locale),
    locale === "en" ? Promise.resolve(null) : readExactPublishedDetailContent(kind, entityId, "en"),
  ]);
  const bound = localized ? inheritEnglishDetailStructure(localized, english) : null;
  const layout = await readPublishedDetailLayout(kind);
  const templateSections = detailTemplateSectionsForLocale(layout, locale);
  if (!bound && !templateSections.length) return null;
  const pageOwned = bound ? ensureDetailSeo(bound, bound.seoMode === "auto" || !bound.seo
    ? detailSeoFacts(kind, await readDetailContentEditorContext(kind, entityId, locale))
    : {}) : null;
  return {
    ...(pageOwned ?? { version: 1, kind, entityId, locale, sections: [] }),
    ...(templateSections.length ? { templateSections } : {}),
  } as DetailContent;
}

/** Bulk exact-locale publication lookup used by public directory pages. */
export async function readPublishedDetailContentEntityIds(
  kind: DetailContentKind,
  entityIds: number[],
  locale: string,
): Promise<Set<number>> {
  const ids = [...new Set(entityIds.filter((entityId) => Number.isInteger(entityId) && entityId > 0))];
  if (!ids.length) return new Set();
  const slugs = ids.map((entityId) => detailContentSlug(kind, entityId, locale));
  const rows = await db.select({ slug: pages.slug }).from(pages)
    .innerJoin(versions, eq(versions.pageId, pages.id))
    .where(and(
      inArray(pages.slug, slugs),
      eq(pages.template, `detail-content:${kind}`),
      isNotNull(versions.publishedAt),
      lte(versions.publishedAt, new Date()),
    ));
  const publishedSlugs = new Set(rows.map((row) => row.slug));
  return new Set(ids.filter((entityId) => publishedSlugs.has(detailContentSlug(kind, entityId, locale))));
}

/**
 * Resolve the same reviewed hero image used by public detail pages without an
 * N+1 read for directory cards. A localized page may inherit the English
 * structure exactly as the detail renderer does; an English-only page is not
 * exposed as a fallback when the requested locale has no publication.
 */
export async function readPublishedDetailHeroImageUrls(
  kind: DetailContentKind,
  entityIds: number[],
  locale: string,
): Promise<Map<number, string>> {
  // PostgreSQL drivers can surface integer identifiers as numeric strings in
  // aggregate/bulk paths even though the public contract exposes numbers.
  // Normalize at this boundary so valid published media is not silently
  // discarded before the batched lookup runs.
  const ids = [...new Set(entityIds
    .map((entityId) => Number(entityId))
    .filter((entityId) => Number.isSafeInteger(entityId) && entityId > 0))];
  if (!ids.length) return new Map();

  const locales = locale === "en" ? ["en"] : [locale, "en"];
  const slugs = ids.flatMap((entityId) => locales.map((contentLocale) => detailContentSlug(kind, entityId, contentLocale)));
  const rows = await db.select({
    slug: pages.slug,
    snapshot: versions.blocksSnapshot,
    versionNumber: versions.versionNumber,
    // Extract the reviewed hero source in PostgreSQL as well as retaining the
    // frozen snapshot. This avoids losing media when a driver/runtime returns
    // nested jsonb values in a representation the defensive JS parser does
    // not recognize, while preserving the exact latest-version semantics.
    heroSrc: sql<string | null>`jsonb_path_query_first(${versions.blocksSnapshot}, '$[0].content.sections[*] ? (@.key == "hero").images[0].src') #>> '{}'`.as("hero_src"),
  }).from(pages)
    .innerJoin(versions, eq(versions.pageId, pages.id))
    .where(and(
      inArray(pages.slug, slugs),
      eq(pages.template, `detail-content:${kind}`),
      isNotNull(versions.publishedAt),
      lte(versions.publishedAt, new Date()),
    ))
    .orderBy(desc(versions.versionNumber));

  const latestBySlug = new Map<string, unknown>();
  const latestHeroBySlug = new Map<string, string | null>();
  for (const row of rows) {
    if (!latestBySlug.has(row.slug)) {
      latestBySlug.set(row.slug, row.snapshot);
      latestHeroBySlug.set(row.slug, typeof row.heroSrc === "string" && row.heroSrc.trim() ? row.heroSrc.trim() : null);
    }
  }
  const read = (entityId: number, contentLocale: string): DetailContent | null => {
    const snapshot = latestBySlug.get(detailContentSlug(kind, entityId, contentLocale));
    const content = Array.isArray(snapshot) && snapshot.length === 1 && snapshot[0]?.blockType === "detail_content"
      ? parseDetailContent(snapshot[0].content)
      : null;
    return content?.kind === kind && content.entityId === entityId && content.locale === contentLocale ? content : null;
  };
  const readRawHeroSrc = (entityId: number, contentLocale: string): string | null => {
    const slug = detailContentSlug(kind, entityId, contentLocale);
    const extracted = latestHeroBySlug.get(slug);
    if (extracted) return extracted;
    const rawSnapshot = latestBySlug.get(slug);
    let snapshot = rawSnapshot;
    if (typeof snapshot === "string") {
      try {
        snapshot = JSON.parse(snapshot);
      } catch {
        return null;
      }
    }
    if (!Array.isArray(snapshot) || snapshot.length !== 1) return null;
    const block = snapshot[0];
    if (!block || typeof block !== "object" || Array.isArray(block)) return null;
    const content = (block as Record<string, unknown>).content;
    if (!content || typeof content !== "object" || Array.isArray(content)) return null;
    const sections = (content as Record<string, unknown>).sections;
    if (!Array.isArray(sections)) return null;
    const hero = sections.find((section) => section && typeof section === "object" && !Array.isArray(section) && (section as Record<string, unknown>).key === "hero");
    if (!hero || typeof hero !== "object" || Array.isArray(hero)) return null;
    const images = (hero as Record<string, unknown>).images;
    if (!Array.isArray(images) || !images[0] || typeof images[0] !== "object" || Array.isArray(images[0])) return null;
    const src = (images[0] as Record<string, unknown>).src;
    return typeof src === "string" && src.trim() ? src.trim() : null;
  };

  const result = new Map<number, string>();
  for (const entityId of ids) {
    const localized = read(entityId, locale);
    const english = locale === "en" ? null : read(entityId, "en");
    const content = localized ? inheritEnglishDetailStructure(localized, english) : null;
    // Read the reviewed media directly from the frozen publication snapshot as
    // a fail-safe. This keeps directory/detail-card media available even when a
    // newer contract field makes the full editorial parser conservatively
    // reject an otherwise valid older snapshot.
    const src = content?.sections.find((section) => section.key === "hero")?.images?.[0]?.src?.trim()
      || readRawHeroSrc(entityId, locale);
    if (src) result.set(entityId, src);
  }
  return result;
}
export async function readDetailContentDraft(kind: DetailContentKind, entityId: number, locale: string) {
  const [page] = await db.select().from(pages).where(eq(pages.slug, detailContentSlug(kind, entityId, locale))).limit(1);
  const rows = page ? await db.select().from(blocks).where(eq(blocks.pageId, page.id)) : [];
  const parsed = rows.length === 1 && rows[0].blockType === "detail_content" ? parseDetailContent(rows[0].content) : null;
  if (page && (!parsed || parsed.kind !== kind || parsed.entityId !== entityId || parsed.locale !== locale || page.template !== `detail-content:${kind}`)) throw new Error("CONFLICT");
  const content: DetailContent = parsed ?? { version: 1, kind, entityId, locale, sections: [] };
  return { content, pageId: page?.id ?? null, updatedAt: page?.updatedAt.toISOString() ?? null,
    digest: page ? detailContentDigest(page.id, page.updatedAt.toISOString(), content) : null,
    published: await readPublishedDetailContent(kind, entityId, locale) };
}

/**
 * Persists a machine-prepared draft behind the same binding and optimistic
 * concurrency rules as the interactive editor. AI output is never published
 * automatically; an administrator must review and publish the exact draft.
 */
export async function saveGeneratedDetailContentDraft(
  content: DetailContent,
  actorId: number,
  expectedUpdatedAt: string | null,
  authority: WebsiteAuthority,
) {
  const parsedInput = parseDetailContent(content);
  if (!parsedInput) throw new Error("INVALID_CONTENT");
  const parsed = ensureDetailSeo(parsedInput);
  await db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    if ("lease" in authority) {
      const { lease } = authority;
      if (lease.phase !== "translate" || lease.createdBy !== actorId || lease.entityId !== parsed.entityId ||
          lease.kind !== parsed.kind || lease.locale !== parsed.locale) throw new Error("TRANSLATION_LEASE_LOST");
      await lockTranslationLease(tx, lease);
    } else {
      await lockWebsiteAdmin(tx, actorId, authority.request);
    }
    if (!(await detailContentEntityExists(parsed.kind, parsed.entityId, tx))) throw new Error("CONFLICT");
    const slug = detailContentSlug(parsed.kind, parsed.entityId, parsed.locale);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${slug}))`);
    const [existing] = await tx.select().from(pages).where(eq(pages.slug, slug)).for("update");
    if ((existing?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt
      || (existing && existing.template !== `detail-content:${parsed.kind}`)) throw new Error("CONFLICT");
    const values = {
      title: `${parsed.kind} supplemental content`,
      template: `detail-content:${parsed.kind}`,
      locale: parsed.locale,
      status: "draft",
      robotsIndex: false,
      updatedBy: actorId,
      updatedAt: new Date(),
    };
    const [page] = existing
      ? await tx.update(pages).set(values).where(eq(pages.id, existing.id)).returning()
      : await tx.insert(pages).values({ ...values, slug, createdBy: actorId }).returning();
    await tx.delete(blocks).where(eq(blocks.pageId, page.id));
    await tx.insert(blocks).values({ pageId: page.id, blockType: "detail_content", content: parsed, sortOrder: 0 });
    await writeAuditInTransaction(tx, actorId, "website_detail_draft_generated", "website_page", page.id, {
      kind: parsed.kind, entityId: parsed.entityId, locale: parsed.locale,
      jobId: "lease" in authority ? authority.lease.id : null,
    });
    if ("lease" in authority) await lockTranslationLease(tx, authority.lease);
  });
  return readDetailContentDraft(parsed.kind, parsed.entityId, parsed.locale);
}

/** Publishes one exact reviewed draft. Shared by the editor and bulk review queue. */
export async function publishDetailContentDraft(pageId: number, digest: string, reviewerId: number, authority: WebsiteAuthority) {
  const content = await db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    const lease = "lease" in authority ? authority.lease : null;
    if (lease && (lease.phase !== "publish" || lease.generatedPageId !== pageId ||
        lease.generatedDigest !== digest || lease.reviewedBy !== reviewerId)) throw new Error("CONFLICT");
    const role = "request" in authority
      ? await lockWebsiteAdmin(tx, reviewerId, authority.request)
      : await lockTranslationLease(tx, authority.lease);
    const [page] = await tx.select().from(pages).where(eq(pages.id, pageId)).for("update");
    const rows = await tx.select().from(blocks).where(eq(blocks.pageId, pageId)).for("share");
    const value = rows.length === 1 && rows[0].blockType === "detail_content" ? parseDetailContent(rows[0].content) : null;
    if (!page || !value || page.status !== "draft" || page.template !== `detail-content:${value.kind}` || page.slug !== detailContentSlug(value.kind, value.entityId, value.locale)) throw new Error("CONFLICT");
    if (lease && (value.kind !== lease.kind || value.entityId !== lease.entityId || value.locale !== lease.locale)) throw new Error("CONFLICT");
    if (!page.updatedBy || (role !== "super_admin" && (page.updatedBy === reviewerId || page.createdBy === reviewerId))) throw new Error("REVIEWER_REQUIRED");
    if (!(await detailContentEntityExists(value.kind, value.entityId, tx)) || detailContentDigest(page.id, page.updatedAt.toISOString(), value) !== digest) throw new Error("CONFLICT");
    const [last] = await tx.select().from(versions).where(eq(versions.pageId, page.id)).orderBy(desc(versions.versionNumber)).limit(1);
    const now = new Date();
    await tx.insert(versions).values({ pageId: page.id, versionNumber: (last?.versionNumber ?? 0) + 1, blocksSnapshot: rows, metaSnapshot: { title: page.title, template: page.template, approval: { digest, authorId: page.updatedBy, reviewerId, externalFactVerification: false } }, publishedAt: now, createdBy: reviewerId });
    await tx.update(pages).set({ status: "published", robotsIndex: false, publishedAt: now }).where(eq(pages.id, page.id));
    await writeAuditInTransaction(tx, reviewerId, "website_detail_published", "website_page", pageId, {
      kind: value.kind, entityId: value.entityId, locale: value.locale, digest, jobId: lease?.id ?? null,
    });
    if (lease) {
      const [saved] = await tx.update(jobs).set({
        status: "published", errorCode: null, workerId: null, leasedAt: null, leaseExpiresAt: null, updatedAt: now,
      }).where(currentTranslationLease(lease)).returning({ id: jobs.id });
      if (!saved) throw new Error("TRANSLATION_LEASE_LOST");
    }
    return value;
  });
  return content;
}
