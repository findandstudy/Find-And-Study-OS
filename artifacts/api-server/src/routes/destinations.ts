import { Router, type IRouter, type Request, type Response } from "express";
import { db, citiesTable, countriesTable, destinationsTable, universitiesTable, programsTable, programTranslationsTable } from "@workspace/db";
import { eq, and, sql, asc, desc } from "drizzle-orm";
import {
  addPublicCatalogConditions,
  getPublicCatalogPolicy,
} from "../lib/publicCatalogQueryPolicy";
import { courseFinderUniversityLogoUrl } from "../lib/courseFinderVisibility";
import { normalizeProgramLocale, PROGRAM_SUPPORTED_LOCALES, type ProgramSupportedLocale } from "../lib/programTranslationContract";
import { catalogCountryRouteAccessible, readPublicCatalogCountryDirectory, readCatalogCountryFallback, matchCatalogCountry } from "../lib/publicCatalogLocationLinks";
import { hasPublishedDetailContent, readPublishedDetailContent, readPublishedDetailContentLocales, readPublishedDetailHeroImageUrls } from "../lib/websiteDetailContent";
import { countryAliases } from "../lib/websiteCatalogFilters";
import {
  parsePublicWebInternalLinkMode,
  publicCatalogPath,
} from "../lib/publicCatalogRouteContract";
import { buildPublicWebCanonicalPath } from "../lib/publicWebContentContract";
import { getPublicCatalogRenderModel } from "../lib/publicCatalogRenderReadModel";
import { matchPublicCatalogRenderPath } from "../lib/publicCatalogRenderContract";
import {
  readIndexableProgramIds,
  readIndexableUniversityIds,
  readPublishedLocalizedEntities,
  readPublishedLocalizedEntity,
  resolvePublishedLocalizedDestinationRoute,
  resolvePublishedEntitySeoState,
} from "../lib/publicWebDiscoveryReadModel";
import {
  resolveLocalizedDestinationFields,
  resolveLocalizedCityFields,
  resolveLocalizedUniversityFields,
  selectLocalizedEntityDelivery,
} from "../lib/publicLocalizedEntityContract";

const router: IRouter = Router();
const DESTINATION_LINK_LIMIT = 24;
const DESTINATION_LINK_CANDIDATE_LIMIT = 64;

router.get("/public/home-universities", async (_req: Request, res: Response): Promise<void> => {
  const policy = await getPublicCatalogPolicy();
  const publicConditions: any[] = [];
  addPublicCatalogConditions(publicConditions, policy);
  const rows = await db.select({
    id: universitiesTable.id,
    name: universitiesTable.name,
    country: universitiesTable.country,
    logoVersion: universitiesTable.updatedAt,
    hasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL
      AND length(trim(${universitiesTable.logoUrl})) > 0`.as("has_logo"),
  })
    .from(universitiesTable)
    .where(and(...publicConditions))
    .orderBy(asc(universitiesTable.country), asc(universitiesTable.name), asc(universitiesTable.id))
    .limit(2_500);

  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=3600");
  res.json({
    data: rows.map(({ hasLogo, logoVersion, ...university }) => ({
      ...university,
      logoUrl: courseFinderUniversityLogoUrl(university.id, hasLogo, logoVersion),
    })),
    meta: { total: rows.length, capped: rows.length === 2_500 },
  });
});

router.get("/public/destinations", async (req: Request, res: Response): Promise<void> => {
  const locale = normalizeProgramLocale(req.query.locale);
  const policy = await getPublicCatalogPolicy();
  const destinations = await db.select()
    .from(destinationsTable)
    .where(eq(destinationsTable.isActive, true))
    .orderBy(asc(destinationsTable.sortOrder), asc(destinationsTable.name))
    .limit(64);

  const publicConditions: any[] = [];
  addPublicCatalogConditions(publicConditions, policy);
  const countryCounts = await db.select({
    countryKey: sql<string>`lower(trim(${universitiesTable.country}))`.as("country_key"),
    uniCount: sql<number>`count(DISTINCT ${universitiesTable.id})`.as("uni_count"),
    progCount: sql<number>`count(DISTINCT ${programsTable.id})`.as("prog_count"),
  })
    .from(universitiesTable)
    .leftJoin(programsTable, and(
      eq(programsTable.universityId, universitiesTable.id),
      eq(programsTable.isActive, true),
    ))
    .where(and(...publicConditions))
    .groupBy(sql`lower(trim(${universitiesTable.country}))`);

  const countMap = new Map(countryCounts.map(c => [c.countryKey, { uniCount: Number(c.uniCount), progCount: Number(c.progCount) }]));

  const allActive = req.query.scope === "active";
  const directory = await readPublicCatalogCountryDirectory(locale, { includeAllActive: allActive });
  const [localizedDelivery, heroImageByCountryId] = await Promise.all([
    readPublishedLocalizedEntities({
      entityType: "destination",
      entityIds: destinations.map((destination) => destination.id),
      locale,
    }),
    readPublishedDetailHeroImageUrls("destination", directory.entries.map((entry) => entry.country.id), locale),
  ]);
  const countryIdByDestinationId = new Map(directory.entries.flatMap((entry) => (
    entry.destination ? [[entry.destination.id, entry.country.id] as const] : []
  )));
  const listedDestinationIds = new Set(countryIdByDestinationId.keys());
  const emittedDestinationIds = new Set<number>();
  const enriched = destinations.flatMap(d => {
    if (!listedDestinationIds.has(d.id)) return [];
    const key = (d.country ?? "").trim().toLowerCase();
    const live = countMap.get(key);
    const localized = resolveLocalizedDestinationFields({
      locale,
      delivery: selectLocalizedEntityDelivery(localizedDelivery, d.id),
      base: {
        name: d.name,
        shortDescription: d.shortDescription,
        description: d.description,
        whyStudyHere: d.whyStudyHere,
        livingCost: d.livingCost,
        climate: d.climate,
        language: d.language,
        currency: d.currency,
        visaInfo: d.visaInfo,
        workPermit: d.workPermit,
        popularCities: String(d.popularCities || "")
          .split(",")
          .map((city) => city.trim())
          .filter(Boolean)
          .slice(0, 24),
      },
    });
    if (!localized.available) return [];
    emittedDestinationIds.add(d.id);
    const entry = directory.entries.find(entry => entry.destination?.id === d.id);
    const routeAvailable = !allActive || !!entry && catalogCountryRouteAccessible(entry);
    const canonicalPath = !routeAvailable ? "" : localizedDelivery.snapshots.get(d.id)?.canonicalPath
      || buildPublicWebCanonicalPath({
        entityType: "DESTINATION",
        entityId: d.id,
        locale,
        slug: d.slug,
      });
    return [{
      ...d,
      name: localized.name,
      shortDescription: localized.shortDescription,
      description: localized.description,
      whyStudyHere: localized.whyStudyHere,
      livingCost: localized.livingCost,
      climate: localized.climate,
      language: localized.language,
      currency: localized.currency,
      visaInfo: localized.visaInfo,
      workPermit: localized.workPermit,
      popularCities: localized.popularCities.join(", ") || null,
      canonicalPath,
      countryCode: entry?.country.code ?? null,
      showInHomeHero: entry?.country.showInHomeHero === true,
      contentPolicy: localized.contentPolicy,
      universityCount: live?.uniCount ?? 0,
      programCount: live?.progCount ?? 0,
      cardHeroImageUrl: heroImageByCountryId.get(countryIdByDestinationId.get(d.id) ?? -1) ?? null,
    }];
  });

  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=0, must-revalidate");
  const fallbackCountries = directory.entries.filter(entry => (
    !entry.destination || !emittedDestinationIds.has(entry.destination.id)
  )).map(entry => ({
    id: null, catalogCountryId: entry.country.id, countryCode: entry.country.code, showInHomeHero: entry.country.showInHomeHero === true, source: "catalog", name: entry.country.name,
    country: entry.country.name, slug: entry.canonicalPath.split("/").at(-1), canonicalPath: allActive && !catalogCountryRouteAccessible(entry) ? "" : entry.canonicalPath,
    shortDescription: null, description: null, imageUrl: null, isFeatured: false,
    cardHeroImageUrl: heroImageByCountryId.get(entry.country.id) ?? null,
    universityCount: entry.universityCount, programCount: entry.programCount,
    contentPolicy: "CATALOG_SOURCE_FALLBACK", indexable: false,
  }));
  res.json([...enriched, ...fallbackCountries]);
});

router.get("/public/destinations/:slug", async (req: Request, res: Response): Promise<void> => {
  const slug = String(req.params.slug);
  if (slug.length > 180 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    res.status(400).json({
      error: "Invalid destination route",
      code: "PUBLIC_DESTINATION_ROUTE_INVALID",
    });
    return;
  }
  const locale = normalizeProgramLocale(req.query.locale);
  const internalLinkMode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);
  const routeResolution = await resolvePublishedLocalizedDestinationRoute({ locale, slug });

  const [destination] = await db.select()
    .from(destinationsTable)
    .where(and(
      routeResolution.destinationId
        ? eq(destinationsTable.id, routeResolution.destinationId)
        : eq(destinationsTable.slug, slug),
      eq(destinationsTable.isActive, true),
    ))
    .limit(1);

  if (!destination) {
    const fallback = await readCatalogCountryFallback(locale, slug);
    const editorialPublished = fallback
      ? await hasPublishedDetailContent("destination", fallback.destination.catalogCountryId, locale)
      : false;
    if (fallback && catalogCountryRouteAccessible({
      catalogEligible: fallback.meta.catalogEligible,
      editorialPublished,
      directoryListed: fallback.meta.directoryListed,
    })) {
      const [editorial, publishedLocales] = await Promise.all([
        readPublishedDetailContent("destination", fallback.destination.catalogCountryId, locale),
        readPublishedDetailContentLocales(
          "destination",
          fallback.destination.catalogCountryId,
          PROGRAM_SUPPORTED_LOCALES,
        ),
      ]);
      const alternatePaths = Object.fromEntries([...publishedLocales].map(contentLocale => [
        contentLocale,
        `/${contentLocale}/countries/${fallback.destination.slug}`,
      ])) as Partial<Record<ProgramSupportedLocale, string>>;
      res.setHeader("Cache-Control", "public, max-age=60");
      res.setHeader("X-Robots-Tag", "noindex, follow");
      res.setHeader("Content-Location", fallback.meta.canonicalPath);
      res.json({ ...fallback, meta: { ...fallback.meta, alternatePaths }, editorial });
      return;
    }
    res.status(404).json({ error: "Destination not found" });
    return;
  }

  const policy = await getPublicCatalogPolicy();
  const mappedCountry = matchCatalogCountry(destination.country, await db.select().from(countriesTable));
  const aliases = mappedCountry ? countryAliases(mappedCountry) : [destination.country];
  const universityConditions: any[] = [
    sql`lower(trim(${universitiesTable.country})) IN (${sql.join(aliases.map(alias => sql`${alias.toLowerCase().trim()}`), sql`, `)})`,
  ];
  addPublicCatalogConditions(universityConditions, policy);

  const universityRows = await db.select({
    id: universitiesTable.id,
    name: universitiesTable.name,
    city: universitiesTable.city,
    hasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL AND length(trim(${universitiesTable.logoUrl})) > 0`,
    ranking: universitiesTable.ranking,
    universityType: universitiesTable.universityType,
    programCount: sql<number>`(
      SELECT count(*) FROM ${programsTable} p
      WHERE p.university_id = ${universitiesTable.id} AND p.is_active = true
    )`,
  })
    .from(universitiesTable)
    .where(and(...universityConditions))
    .orderBy(asc(universitiesTable.name), asc(universitiesTable.id))
    .limit(internalLinkMode === "published" ? DESTINATION_LINK_CANDIDATE_LIMIT : DESTINATION_LINK_LIMIT);

  const programConditions: any[] = [
    ...universityConditions,
    eq(programsTable.isActive, true),
  ];
  addPublicCatalogConditions(programConditions, policy);
  const [[universityCount], [programCount], programRows, seoState, localizedDelivery] = await Promise.all([
    db.select({ count: sql<number>`count(*)` })
      .from(universitiesTable)
      .where(and(...universityConditions)),
    db.select({ count: sql<number>`count(*)` })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(...programConditions)),
    db.select({
      id: programsTable.id,
      name: sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`,
      degree: programsTable.degree,
      language: programsTable.language,
      duration: sql<string | null>`COALESCE(${programTranslationsTable.duration}, ${programsTable.duration})`,
      tuitionFee: programsTable.tuitionFee,
      currency: programsTable.currency,
      discountedFee: programsTable.discountedFee,
      universityId: programsTable.universityId,
      universityName: universitiesTable.name,
    })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .leftJoin(programTranslationsTable, and(
        eq(programTranslationsTable.programId, programsTable.id),
        eq(programTranslationsTable.locale, locale),
        eq(programTranslationsTable.status, "published"),
      ))
      .where(and(...programConditions))
      .orderBy(asc(universitiesTable.name), asc(programsTable.name), asc(programsTable.id))
      .limit(internalLinkMode === "published" ? DESTINATION_LINK_CANDIDATE_LIMIT : DESTINATION_LINK_LIMIT),
    resolvePublishedEntitySeoState({
      entityType: "destination",
      entityId: destination.id,
      locale,
    }),
    readPublishedLocalizedEntity({
      entityType: "destination",
      entityId: destination.id,
      locale,
    }),
  ]);

  const localizedDestination = resolveLocalizedDestinationFields({
    locale,
    delivery: localizedDelivery,
    base: {
      name: destination.name,
      shortDescription: destination.shortDescription,
      description: destination.description,
      whyStudyHere: destination.whyStudyHere,
      livingCost: destination.livingCost,
      climate: destination.climate,
      language: destination.language,
      currency: destination.currency,
      visaInfo: destination.visaInfo,
      workPermit: destination.workPermit,
      popularCities: String(destination.popularCities || "")
        .split(",")
        .map((city) => city.trim())
        .filter(Boolean)
        .slice(0, 24),
    },
  });
  if (!localizedDestination.available) {
    res.status(404).json({
      error: "Destination translation not published",
      code: "PUBLIC_DESTINATION_TRANSLATION_NOT_PUBLISHED",
    });
    return;
  }

  const [cityRows, cityUniversityCountRows] = await Promise.all([
    db.select({
      id: citiesTable.id,
      name: citiesTable.name,
      country: countriesTable.name,
    })
      .from(citiesTable)
      .innerJoin(countriesTable, eq(citiesTable.countryId, countriesTable.id))
      .where(and(
        eq(citiesTable.isActive, true),
        eq(countriesTable.isActive, true),
        mappedCountry ? eq(countriesTable.id, mappedCountry.id) : sql`false`,
      ))
      .orderBy(asc(citiesTable.name), asc(citiesTable.id))
      .limit(256),
    db.select({
      cityKey: sql<string>`lower(trim(${universitiesTable.city}))`.as("city_key"),
      universityCount: sql<number>`count(*)`.as("university_count"),
    })
      .from(universitiesTable)
      .where(and(
        ...universityConditions,
        sql`nullif(trim(${universitiesTable.city}), '') is not null`,
      ))
      .groupBy(sql`lower(trim(${universitiesTable.city}))`),
  ]);
  const universityCountByCity = new Map(cityUniversityCountRows.map((row) => [row.cityKey, Number(row.universityCount)]));
  const popularCityKeys = new Set(localizedDestination.popularCities.map((city) => city.toLocaleLowerCase("en-US")));
  const cityCandidates = cityRows;
  const cityIdBatches = Array.from(
    { length: Math.max(1, Math.ceil(cityCandidates.length / 64)) },
    (_, index) => cityCandidates.slice(index * 64, (index + 1) * 64).map((row) => row.id),
  );

  const [localizedUniversityDelivery, localizedCityDeliveries, indexableUniversityIds, indexableProgramIds] = await Promise.all([
    readPublishedLocalizedEntities({
      entityType: "university",
      entityIds: universityRows.map((row) => row.id),
      locale,
    }),
    Promise.all(cityIdBatches.map((entityIds) => readPublishedLocalizedEntities({
      entityType: "city",
      entityIds,
      locale,
    }))),
    internalLinkMode === "published"
      ? readIndexableUniversityIds({ locale, universityIds: universityRows.map((row) => row.id) })
      : Promise.resolve(null),
    internalLinkMode === "published"
      ? readIndexableProgramIds({ locale, programIds: programRows.map((row) => row.id) })
      : Promise.resolve(null),
  ]);
  const localizedCityDelivery = {
    mode: localizedCityDeliveries.some((delivery) => delivery.mode === "published")
      ? "published" as const
      : "off" as const,
    snapshots: new Map(localizedCityDeliveries.flatMap((delivery) => [...delivery.snapshots.entries()])),
  };
  const deliveredUniversityRows = universityRows
    .filter((row) => indexableUniversityIds === null || indexableUniversityIds.has(row.id))
    .flatMap((row) => {
      const localized = resolveLocalizedUniversityFields({
        locale,
        delivery: selectLocalizedEntityDelivery(localizedUniversityDelivery, row.id),
        base: {
          name: row.name,
          description: null,
          universityType: row.universityType,
        },
      });
      return localized.available
        ? [{ ...row, name: localized.name, universityType: localized.universityType }]
        : [];
    })
    .slice(0, DESTINATION_LINK_LIMIT);
  const deliveredProgramRows = programRows
    .filter((row) => indexableProgramIds === null || indexableProgramIds.has(row.id))
    .slice(0, DESTINATION_LINK_LIMIT);
  const universities = deliveredUniversityRows.map(({ hasLogo, programCount, ...university }) => ({
    ...university,
    logoUrl: courseFinderUniversityLogoUrl(university.id, hasLogo),
    programCount: Number(programCount),
    canonicalPath: publicCatalogPath({
      locale,
      entityType: "university",
      id: university.id,
      name: university.name,
    }),
  }));
  const programs = deliveredProgramRows.map((program) => ({
    ...program,
    canonicalPath: publicCatalogPath({
      locale,
      entityType: "program",
      id: program.id,
      name: program.name,
    }),
  }));
  const cityCards = cityCandidates.flatMap((city) => {
    const delivery = selectLocalizedEntityDelivery(localizedCityDelivery, city.id);
    const localized = resolveLocalizedCityFields({
      locale,
      delivery,
      base: { name: city.name, country: city.country, description: null },
    });
    if (!localized.available) return [];
    const sourceKey = city.name.toLocaleLowerCase("en-US");
    const localizedKey = localized.name.toLocaleLowerCase("en-US");
    if (popularCityKeys.size && !popularCityKeys.has(sourceKey) && !popularCityKeys.has(localizedKey)) return [];
    return [{
      id: city.id,
      name: localized.name,
      sourceName: city.name,
      universityCount: universityCountByCity.get(sourceKey) ?? 0,
      canonicalPath: delivery.snapshot?.canonicalPath || buildPublicWebCanonicalPath({ entityType: "CITY", entityId: city.id, locale, slug: city.name }),
    }];
  }).slice(0, 24);
  const cities = await Promise.all(cityCards.map(async (city) => {
    const route = matchPublicCatalogRenderPath(city.canonicalPath);
    const rendered = route ? await getPublicCatalogRenderModel(route) : null;
    const editorial = rendered?.value.kind === "city_detail" ? rendered.value.editorial : null;
    return {
      ...city,
      cardHeroImageUrl: editorial?.sections.find((section) => section.key === "hero")?.images?.[0]?.src?.trim() || null,
    };
  }));

  const stats = {
    universityCount: Number(universityCount?.count ?? 0),
    programCount: Number(programCount?.count ?? 0),
  };
  const canonicalPath = localizedDelivery.snapshot?.canonicalPath || seoState.canonicalPath || buildPublicWebCanonicalPath({
    entityType: "DESTINATION",
    entityId: destination.id,
    locale,
    slug: destination.slug,
  });

  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=3600");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Location", canonicalPath);
  res.json({
    destination: {
      ...destination,
      catalogCountryId: mappedCountry?.id ?? null,
      countryCode: mappedCountry?.code ?? null,
      name: localizedDestination.name,
      shortDescription: localizedDestination.shortDescription,
      description: localizedDestination.description,
      whyStudyHere: localizedDestination.whyStudyHere,
      livingCost: localizedDestination.livingCost,
      climate: localizedDestination.climate,
      language: localizedDestination.language,
      currency: localizedDestination.currency,
      visaInfo: localizedDestination.visaInfo,
      workPermit: localizedDestination.workPermit,
      popularCities: localizedDestination.popularCities.join(", ") || null,
      canonicalPath,
    },
    editorial: mappedCountry ? await readPublishedDetailContent("destination", mappedCountry.id, locale) : null,
    universities,
    programs,
    cities,
    stats,
    meta: {
      locale,
      indexable: seoState.indexable,
      canonicalPath,
      alternatePaths: seoState.alternates,
      returnedUniversities: universities.length,
      returnedPrograms: programs.length,
      internalLinkPolicy: internalLinkMode === "published"
        ? "PUBLISHED_INDEXABLE_ONLY"
        : "LEGACY_UNGATED",
      contentPolicy: localizedDestination.contentPolicy,
      generatedAt: new Date().toISOString(),
    },
  });
});

export default router;
