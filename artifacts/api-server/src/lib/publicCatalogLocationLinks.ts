import { db, countriesTable, citiesTable, destinationsTable, universitiesTable, programsTable } from "@workspace/db";
import { and, eq, sql, asc, inArray } from "drizzle-orm";
import { countryMatches, countryAliases, catalogName } from "./websiteCatalogFilters";
import { publicCatalogSlug, publicCatalogRouteKey, publicCatalogPath } from "./publicCatalogRouteContract";
import { normalizeProgramLocale } from "./programTranslationContract";
import { addPublicCatalogConditions, getPublicCatalogPolicy } from "./publicCatalogQueryPolicy";
import { readPublishedLocalizedEntity } from "./publicWebDiscoveryReadModel";
import { readPublishedDetailContent, readPublishedDetailContentEntityIds } from "./websiteDetailContent";
import { courseFinderUniversityLogoUrl } from "./courseFinderVisibility";

type Country = { id: number; name: string; code: string; isActive: boolean; showInHomeHero?: boolean };
type Destination = { id: number; country: string; slug: string; isActive: boolean };

export function catalogCountryRouteAccessible(input: {
  catalogEligible: boolean;
  editorialPublished: boolean;
  directoryListed?: boolean;
}): boolean {
  return input.catalogEligible || input.editorialPublished || input.directoryListed === true;
}

export function catalogCountryDirectoryIncluded(input: {
  directoryRestricted: boolean;
  directoryListed: boolean;
  catalogEligible: boolean;
  editorialPublished: boolean;
}): boolean {
  return input.directoryRestricted
    ? input.directoryListed
    : input.catalogEligible || input.editorialPublished;
}

// Per directory read, including inactive rows. An inactive duplicate still
// prevents a match. Only aliases are normalised, slugs require an exact match.
function countryIndex(countries: Country[]) {
  const aliases = new Map<string, Country | null>();
  const slugs = new Map<string, Country | null>();
  for (const country of countries) {
    for (const key of new Set(countryAliases(country).map(catalogName))) {
      aliases.set(key, aliases.has(key) ? null : country);
    }
    const slug = publicCatalogSlug(country.name);
    slugs.set(slug, slugs.has(slug) ? null : country);
  }
  function match(value: string): Country | null {
    const alias = aliases.get(catalogName(value));
    const slug = slugs.get(value);
    if (alias === null || slug === null || (alias && slug && alias !== slug)) return null;
    const country = alias ?? slug;
    return country?.isActive ? country : null;
  }
  return { match, slugs };
}

/** Match only a unique existing identity; never guess among aliases or duplicate slugs. */
export function matchCatalogCountry(value: string, countries: Country[]): Country | null {
  return countryIndex(countries).match(value);
}

export function catalogCountryRoute(country: Country, countries: Country[], destinations: Destination[], locale: string): string | null {
  return indexedCountryRoute(country, countryIndex(countries), destinations, locale);
}

function indexedCountryRoute(country: Country, index: ReturnType<typeof countryIndex>, destinations: Destination[], locale: string): string | null {
  if (!country.isActive || index.match(country.name)?.id !== country.id) return null;
  const matches = destinations.filter(destination => countryMatches(destination.country, country));
  if (matches.length > 1 || matches.some(destination => !destination.isActive)) return null;
  if (matches.length === 1) return `/${locale}/destinations/${matches[0].slug}`;
  const slug = publicCatalogSlug(country.name);
  if (!index.slugs.get(slug)
    || destinations.some(destination => destination.slug === slug)) return null;
  return `/${locale}/countries/${slug}`;
}

export async function readPublicCatalogCountryDirectory(localeInput: unknown, options: { includeAllActive?: boolean } = {}) {
  const locale = normalizeProgramLocale(localeInput);
  const conditions: any[] = [];
  const policy = await getPublicCatalogPolicy();
  addPublicCatalogConditions(conditions, policy);
  const [countries, destinations, counts] = await Promise.all([
    db.select().from(countriesTable).orderBy(asc(countriesTable.name)),
    db.select().from(destinationsTable),
    db.select({ country: universitiesTable.country,
      universityCount: sql<number>`count(distinct ${universitiesTable.id})`,
      programCount: sql<number>`count(${programsTable.id})` })
      .from(universitiesTable).leftJoin(programsTable, and(eq(programsTable.universityId, universitiesTable.id), eq(programsTable.isActive, true)))
      .where(and(...conditions)).groupBy(universitiesTable.country),
  ]);
  const publishedCountryIds = await readPublishedDetailContentEntityIds(
    "destination",
    countries.map((country) => country.id),
    locale,
  );
  const index = countryIndex(countries);
  const countsById = new Map<number, typeof counts>();
  for (const row of counts) {
    const country = index.match(row.country);
    if (!country) continue;
    const group = countsById.get(country.id);
    if (group) group.push(row);
    else countsById.set(country.id, [row]);
  }
  const explicitlyListedCountryIds = new Set(policy.allowedCountries.flatMap((name) => {
    const country = index.match(name);
    return country ? [country.id] : [];
  }));
  const directoryRestricted = policy.allowedCountries.length > 0;
  const entries = countries.flatMap(country => {
    if (!country.isActive) return [];
    const canonicalPath = indexedCountryRoute(country, index, destinations, locale) || "";
    const sourceCounts = countsById.get(country.id) ?? [];
    const catalogEligible = sourceCounts.length > 0;
    const editorialPublished = publishedCountryIds.has(country.id);
    const directoryListed = explicitlyListedCountryIds.has(country.id);
    if ((!canonicalPath && !options.includeAllActive) || (!options.includeAllActive && !catalogCountryDirectoryIncluded({
      directoryRestricted,
      directoryListed,
      catalogEligible,
      editorialPublished,
    }))) return [];
    return [{ country, canonicalPath, destination: destinations.find(row => countryMatches(row.country, country)) ?? null,
      catalogEligible, editorialPublished, directoryListed,
      sourceCountryNames: sourceCounts.map(row => row.country),
      universityCount: sourceCounts.reduce((sum, row) => sum + Number(row.universityCount), 0),
      programCount: sourceCounts.reduce((sum, row) => sum + Number(row.programCount), 0) }];
  });
  return { locale, countries, destinations, entries };
}

export async function resolvePublicCatalogLocationLinks(input: { locale: unknown; country: string; city?: string | null }) {
  const locale = normalizeProgramLocale(input.locale);
  const [countries, destinations] = await Promise.all([db.select().from(countriesTable), db.select().from(destinationsTable)]);
  const index = countryIndex(countries);
  const country = index.match(input.country);
  let countryPath = country ? indexedCountryRoute(country, index, destinations, locale) : null;
  if (!country || !countryPath) return { countryPath: null, cityPath: null };
  const conditions: any[] = [sql`lower(trim(${universitiesTable.country})) IN (${sql.join(countryAliases(country).map(alias => sql`${alias.toLowerCase().trim()}`), sql`, `)})`];
  addPublicCatalogConditions(conditions, await getPublicCatalogPolicy());
  const [visible] = await db.select({ id: universitiesTable.id }).from(universitiesTable).where(and(...conditions)).limit(1);
  if (!visible) return { countryPath: null, cityPath: null };
  const destination = destinations.find(row => countryMatches(row.country, country));
  if (destination) {
    const delivery = await readPublishedLocalizedEntity({ entityType: "destination", entityId: destination.id, locale });
    countryPath = delivery.snapshot?.canonicalPath ?? countryPath;
  }
  if (!input.city) return { countryPath, cityPath: null };
  const cities = await db.select().from(citiesTable).where(eq(citiesTable.countryId, country.id));
  const matches = cities.filter(city => catalogName(city.name) === catalogName(input.city!));
  if (matches.length !== 1 || !matches[0].isActive) return { countryPath, cityPath: null };
  const delivery = await readPublishedLocalizedEntity({ entityType: "city", entityId: matches[0].id, locale });
  return { countryPath, cityPath: delivery.snapshot?.canonicalPath ?? `/${locale}/cities/${publicCatalogRouteKey(matches[0].id, matches[0].name)}` };
}

/** Catalogue-only country projection; does not manufacture a destination/publication record. */
export async function readCatalogCountryFallback(localeInput: unknown, slug: string) {
  const directory = await readPublicCatalogCountryDirectory(localeInput);
  const listedEntry = directory.entries.find(row => !row.destination && publicCatalogSlug(row.country.name) === slug);
  const routeOnlyCandidates = listedEntry ? [] : directory.countries.filter(country => {
    if (!country.isActive || publicCatalogSlug(country.name) !== slug) return false;
    return catalogCountryRoute(country, directory.countries, directory.destinations, directory.locale)
      === `/${directory.locale}/countries/${slug}`;
  });
  const routeOnlyCountry = routeOnlyCandidates.length === 1 ? routeOnlyCandidates[0] : null;
  const entry = listedEntry ?? (routeOnlyCountry ? {
    country: routeOnlyCountry,
    canonicalPath: `/${directory.locale}/countries/${slug}`,
    destination: null,
    catalogEligible: false,
    editorialPublished: false,
    directoryListed: false,
    sourceCountryNames: countryAliases(routeOnlyCountry),
    universityCount: 0,
    programCount: 0,
  } : null);
  if (!entry) return null;
  const conditions: any[] = [inArray(universitiesTable.country, entry.sourceCountryNames)];
  addPublicCatalogConditions(conditions, await getPublicCatalogPolicy());
  const [universities, cities, cityUniversityCountRows] = await Promise.all([
    db.select({ id: universitiesTable.id, name: universitiesTable.name, city: universitiesTable.city,
      universityType: universitiesTable.universityType,
      hasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL AND length(trim(${universitiesTable.logoUrl})) > 0` })
      .from(universitiesTable).where(and(...conditions)).orderBy(asc(universitiesTable.name)).limit(24),
    db.select({ id: citiesTable.id, name: citiesTable.name }).from(citiesTable)
      .where(and(eq(citiesTable.countryId, entry.country.id), eq(citiesTable.isActive, true))).orderBy(asc(citiesTable.name)).limit(24),
    db.select({
      cityKey: sql<string>`lower(trim(${universitiesTable.city}))`.as("city_key"),
      universityCount: sql<number>`count(*)`.as("university_count"),
    }).from(universitiesTable)
      .where(and(...conditions, sql`nullif(trim(${universitiesTable.city}), '') is not null`))
      .groupBy(sql`lower(trim(${universitiesTable.city}))`),
  ]);
  const universityCountByCity = new Map(cityUniversityCountRows.map(row => [row.cityKey, Number(row.universityCount)]));
  const cityLinks = await Promise.all(cities.map(async city => {
    const [delivery, editorial] = await Promise.all([
      readPublishedLocalizedEntity({ entityType: "city", entityId: city.id, locale: directory.locale }),
      readPublishedDetailContent("city", city.id, directory.locale),
    ]);
    return {
      ...city,
      sourceName: city.name,
      universityCount: universityCountByCity.get(city.name.trim().toLocaleLowerCase("en-US")) ?? 0,
      canonicalPath: delivery.snapshot?.canonicalPath ?? `/${directory.locale}/cities/${publicCatalogRouteKey(city.id, city.name)}`,
      cardHeroImageUrl: editorial?.sections
        .find(section => section.key === "hero")
        ?.images?.[0]?.src?.trim() || null,
    };
  }));
  const programCounts = universities.length ? await db.select({ universityId: programsTable.universityId,
    count: sql<number>`count(*)` }).from(programsTable)
    .where(and(inArray(programsTable.universityId, universities.map(row => row.id)), eq(programsTable.isActive, true)))
    .groupBy(programsTable.universityId) : [];
  const countsByUniversity = new Map(programCounts.map(row => [row.universityId, Number(row.count)]));
  return {
    destination: { id: null, catalogCountryId: entry.country.id, countryCode: entry.country.code, source: "catalog" as const,
      name: entry.country.name, country: entry.country.name, slug, canonicalPath: entry.canonicalPath,
      shortDescription: null, description: null, whyStudyHere: null, livingCost: null, climate: null,
      language: null, currency: null, visaInfo: null, workPermit: null, imageUrl: null,
      popularCities: cityLinks.map(city => city.name).join(", "), isFeatured: false },
    universities: universities.map(({ hasLogo, ...university }) => ({ ...university,
      logoUrl: courseFinderUniversityLogoUrl(university.id, hasLogo),
      programCount: countsByUniversity.get(university.id) ?? 0,
      canonicalPath: publicCatalogPath({ locale: directory.locale, entityType: "university", id: university.id, name: university.name }) })),
    programs: [], cities: cityLinks,
    stats: { universityCount: entry.universityCount, programCount: entry.programCount },
    meta: { locale: directory.locale, indexable: false, canonicalPath: entry.canonicalPath, alternatePaths: {},
      contentPolicy: "CATALOG_SOURCE_FALLBACK", catalogEligible: Boolean(entry.catalogEligible),
      directoryListed: Boolean(entry.directoryListed) },
  };
}
