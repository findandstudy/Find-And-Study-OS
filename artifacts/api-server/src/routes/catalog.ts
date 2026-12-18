import { fullProgramFeeKeys, isBlankProgramFee, isValidFullProgramFee, readFullProgramFees } from "../lib/programFullFees";
import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { adminCatalogConditions } from "../lib/adminCatalogFilters";
import { readCountryHeroVisibility } from "../lib/countryHeroVisibility";
import { gradeRule, GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { academicExamRule, ACADEMIC_EXAM_DEFAULTS, examRule, EXAM_DEFAULTS } from "@workspace/api-zod/exams";
import { Router, type IRouter, json } from "express";
import { createHash } from "node:crypto";
import { db, countriesTable, citiesTable, cityExternalFactsTable, cityWeatherSnapshotsTable, universitiesTable, programsTable, universityApplicationPeriodsTable, catalogOptionsTable, programDocumentRequirementsTable, degreeDocumentRequirementsTable, integrationsTable, auditLogsTable, settingsTable } from "@workspace/db";
import { eq, ilike, sql, and, or, asc, inArray, notInArray, isNotNull } from "drizzle-orm";
import { requireAuth, requireRole, logAudit } from "../lib/auth";
import { ADMIN_ROLES, MANAGER_ROLES } from "../lib/roles";
import { invalidateDocCatalog as invalidateDocCatalogCache, loadDocCatalog, loadDocCatalogKeySet } from "../lib/docCatalog";
import { normalizeDialCode } from "../lib/dialCodes";
import { normalizeProgramImportRows, collectUniversitiesToCreate } from "../lib/programImportHeaders";
import { CatalogOptionWriteError, catalogOptionCategories, createCatalogOption, invalidateCatalogOption, updateCatalogOption } from "../lib/catalogOptionWrites";
import { invalidatePublicCatalogRenderCache } from "../lib/publicCatalogRenderReadModel";
import { invalidatePublicWebDiscoveryCache } from "../lib/publicWebDiscoveryReadModel";
import { canonicalCountryName, countryMatches } from "../lib/websiteCatalogFilters";
import { clearPublicCatalogPolicyCache } from "../lib/publicCatalogQueryPolicy";
import { loadUniversityTypeCatalog, universityTypeOptions, universityTypeForWrite, UniversityTypeSelectionError } from "../lib/universityTypeCatalog";
import { normaliseCountryRules, normaliseStringList } from "../lib/publicCatalogPolicy";
import { CATALOG_SOURCE_FIELDS, isCatalogSourceMetadataColumn, normalizeCatalogSourceMetadata, normalizeCatalogSourceMetadataFromRow, omitCatalogSourceMetadata } from "../lib/catalogSourceMetadata";
import {
  publicCityWeatherRuntime,
  readCityWeatherAdminStatus,
  readCityWeatherSnapshot,
  refreshCityWeather,
  resolveCityWeatherRuntime,
  scheduleCityWeatherContinuationAfterManualRun,
  syncDueCityWeather,
} from "../lib/cityWeather";
import { decryptConfig, encryptConfig } from "../lib/encryption";
import * as XLSX from "xlsx";

// Catalog bulk-import endpoints accept JSON arrays of thousands of rows
// (Excel imports). The global body limit is intentionally small (1mb) for
// DoS hardening, so these specific authenticated routes opt-in to a larger
// limit. They are already gated by requireAuth + MANAGER_ROLES.
const bulkJson = json({ limit: "20mb" });

const textList = (value: unknown): string[] => Array.isArray(value)
  ? value.map(String).map(item => item.trim()).filter(Boolean)
  : String(value ?? "").split(/[,;|]/).map(item => item.trim()).filter(Boolean);
const optionalNumber = (value: unknown): number | null => value === "" || value == null || !Number.isFinite(Number(value)) ? null : Number(value);
const optionalDate = (value: unknown): Date | null => { const parsed = value ? new Date(String(value)) : null; return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null; };
const jsonArray = (value: unknown): unknown[] => { if (Array.isArray(value)) return value; try { const parsed = JSON.parse(String(value ?? "[]")); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };
const inactiveCell = (value: unknown): boolean => typeof value === "string"
  ? ["inactive", "no", "false", "0", "closed"].includes(value.trim().toLowerCase())
  : value === false;

const normalizeImportRow = (
  row: Record<string, unknown>,
  aliases: Record<string, string>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of Object.entries(row)) {
    const key = rawKey.trim();
    const normalized = key.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();
    const target = aliases[normalized] ?? key;
    if (!(target in out) || out[target] === "" || out[target] == null) out[target] = value;
  }
  return out;
};

const COUNTRY_IMPORT_ALIASES = {
  "name": "name", "iso code": "code", "code": "code", "flag emoji": "flagEmoji",
  "flagemoji": "flagEmoji", "dial code": "dialCode", "dialcode": "dialCode",
  "status": "isActive", "active": "isActive", "isactive": "isActive",
} satisfies Record<string, string>;
const CITY_IMPORT_ALIASES = {
  "id": "id", "city id": "id", "cityid": "id",
  "name": "name", "country": "country", "country code": "countryCode", "countrycode": "countryCode",
  "country id": "countryId", "countryid": "countryId", "transport modes": "transportModes",
  "transportmodes": "transportModes", "campus geography": "campusGeography", "campusgeography": "campusGeography",
  "latitude": "latitude", "longitude": "longitude", "status": "isActive", "active": "isActive", "isactive": "isActive",
  "source name": "sourceName", "sourcename": "sourceName", "source url": "sourceUrl", "sourceurl": "sourceUrl",
  "verified at": "verifiedAt", "verifiedat": "verifiedAt", "notes": "notes",
} satisfies Record<string, string>;
const UNIVERSITY_IMPORT_ALIASES = {
  "name": "name", "country": "country", "city": "city", "website": "website", "description": "description",
  "ranking": "ranking", "type": "universityType", "university type": "universityType", "tax type": "taxType",
  "tax %": "taxPercent", "qs ranking": "qsRanking", "times ranking": "timesRanking",
  "shanghai ranking": "shanghaiRanking", "cwts leiden ranking": "cwtsLeidenRanking", "address": "address",
  "logo url": "logoUrl", "online payment url": "onlinePaymentUrl", "cricos link": "cricosLink",
  "documents link": "documentsLink", "current fee list link": "currentFeeListLink",
  "initial deposit options": "initialDepositOptions", "admission process": "admissionProcess",
  "contact person": "contactPersonName", "contact phone": "contactPersonPhone", "contact email": "contactPersonEmail",
  "status": "status", "active": "isActive", "isactive": "isActive",
} satisfies Record<string, string>;

// PROGRAM_DOC_TYPES'ı kaldırdık (Task #179). Belge sütun anahtarları artık
// admin-managed `catalog_options` (category='documents') tablosundan dinamik
// olarak okunuyor — kataloğa yeni eklenen tipler import'ta otomatik tanınır,
// silinen tipler "Tanımsız belge sütunları" uyarısına düşer. Cache, in-flight
// dedupe ve fallback davranışı `src/lib/docCatalog.ts` içinde.
//
// Bilinen önemli farklar:
//  - sortOrder eskiden hardcoded dizinin index'iydi (deterministik). Artık
//    katalog satırlarının döndüğü sırada index alıyoruz; admin-managed
//    sort_order ile uyumlu olması için içerideki `docCatalog.ts` SQL'i
//    isteğe bağlı olarak ORDER BY eklenebilir. Şu an aynı tipler için
//    sortOrder kararlı (Set/Object.keys ekleme sırasını korur).

function parseDocCellValue(v: any): { value: "mandatory" | "optional" | null; invalid: boolean } {
  if (v === undefined || v === null) return { value: null, invalid: false };
  const s = String(v).trim().toLowerCase();
  if (!s) return { value: null, invalid: false };
  if (s === "mandatory") return { value: "mandatory", invalid: false };
  if (s === "optional") return { value: "optional", invalid: false };
  return { value: null, invalid: true };
}

const router: IRouter = Router();

function invalidateCatalogOptionViews(category: string) {
  invalidateCatalogOption(category);
  if (category === "university_type") {
    clearPublicCatalogPolicyCache();
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    invalidatePublicWebDiscoveryCache();
  }
}

function universityTypeOptionLabel(option: { value: string; metadata: Record<string, unknown> | null }) {
  const label = option.metadata && typeof option.metadata.label === "string"
    ? option.metadata.label.trim()
    : "";
  return label || option.value;
}

type CountryUniversityTypeInput = {
  inheritDefault: boolean;
  universityTypes: string[];
};

class InvalidCountryUniversityTypeError extends Error {}

function readCountryUniversityTypeInput(value: unknown): CountryUniversityTypeInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  return {
    inheritDefault: input.inheritDefault === true,
    universityTypes: normaliseStringList(input.universityTypes),
  };
}

async function persistCountryUniversityTypeRule(
  tx: any,
  country: typeof countriesTable.$inferSelect,
  input: CountryUniversityTypeInput,
) {
  const [optionRows, observedCountries] = await Promise.all([
    universityTypeOptions(tx),
    tx.selectDistinct({ value: universitiesTable.country }).from(universitiesTable),
  ]);
  const availableTypes = new Set(optionRows.map((option: { value: string }) => option.value));
  if (!input.inheritDefault && input.universityTypes.some(value => !availableTypes.has(value))) {
    throw new InvalidCountryUniversityTypeError("Invalid university type option");
  }

  let [settings] = await tx.select().from(settingsTable).limit(1).for("update");
  if (!settings) [settings] = await tx.insert(settingsTable).values({}).returning();
  const rules = normaliseCountryRules(settings.publicCatalogCountryRules);
  for (const key of Object.keys(rules)) {
    if (countryMatches(key, country)) delete rules[key];
  }
  const sourceCountryNames: string[] = [...new Set<string>((observedCountries as Array<{ value: string }>)
    .map((row: { value: string }) => row.value)
    .filter((value: string) => countryMatches(value, country)))];
  if (!input.inheritDefault) {
    for (const key of [...new Set([country.name, ...sourceCountryNames])]) {
      rules[key] = input.universityTypes;
    }
  }
  await tx.update(settingsTable).set({
    publicCatalogCountryRules: rules,
    updatedAt: new Date(),
  }).where(eq(settingsTable.id, settings.id));
  return sourceCountryNames;
}

/* ─── COUNTRIES ─────────────────────────────────────────────── */

router.get("/countries", crmAction("optional.catalog", "catalog.view"), async (req, res): Promise<void> => {
  const { search, name, code, status, withDialCode, page = "1", limit = "200" } = req.query as Record<string, string>;
  const safeInt = (v: string, fallback: number) => /^\d+$/.test(v) ? parseInt(v, 10) : fallback;
  const pageNum = Math.max(1, safeInt(page, 1));
  const limitNum = Math.min(500, Math.max(1, safeInt(limit, 200)));
  const offset = (pageNum - 1) * limitNum;

  const conditions = req.user && MANAGER_ROLES.includes(req.user.role) ? adminCatalogConditions("countries", req.query) : [];
  if (search) conditions.push(ilike(countriesTable.name, `%${search}%`));
  if (name) conditions.push(ilike(countriesTable.name, `%${name}%`));
  if (code) conditions.push(ilike(countriesTable.code, `%${code}%`));
  if (status === "active") conditions.push(eq(countriesTable.isActive, true));
  else if (status === "inactive") conditions.push(eq(countriesTable.isActive, false));
  // Phone-code dropdowns request only countries that actually carry a dial code.
  if (withDialCode === "1" || withDialCode === "true") conditions.push(isNotNull(countriesTable.dialCode));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(countriesTable).where(where);
  const data = await db.select().from(countriesTable).where(where)
    .orderBy(countriesTable.name).limit(limitNum).offset(offset);

  res.json({ data: req.user && MANAGER_ROLES.includes(req.user.role) ? data : data.map(row => omitCatalogSourceMetadata(row)), meta: { total: Number(count), page: pageNum, limit: limitNum } });
});

// Public (no-auth) country list for embed/web-to-lead/public-apply phone and
// nationality selectors. Only active countries; supports `search` and the
// `withDialCode` filter. Mounted under /api/public/* so it is CSRF-exempt.
router.get("/public/countries", async (req, res): Promise<void> => {
  const { search, withDialCode } = req.query as Record<string, string>;
  const conditions = [eq(countriesTable.isActive, true)];
  if (search) {
    const term = search.trim();
    // Match by country name (Turkish-aware, case-insensitive ilike) OR by dial
    // code: normalize both the query and the stored code to digits-only so
    // "90"/"+90"/" 90 " all resolve to Turkey, "213" to Algeria, etc. This
    // mirrors the embed widget's client-side name+code search.
    const digits = term.replace(/[^0-9]/g, "");
    const clauses = [ilike(countriesTable.name, `%${term}%`)];
    if (digits) {
      clauses.push(sql`regexp_replace(coalesce(${countriesTable.dialCode}, ''), '[^0-9]', '', 'g') LIKE ${digits + "%"}`);
    }
    conditions.push(or(...clauses)!);
  }
  if (withDialCode === "1" || withDialCode === "true") conditions.push(isNotNull(countriesTable.dialCode));
  const data = await db
    .select({ id: countriesTable.id, name: countriesTable.name, code: countriesTable.code, flagEmoji: countriesTable.flagEmoji, dialCode: countriesTable.dialCode })
    .from(countriesTable)
    .where(and(...conditions))
    .orderBy(countriesTable.name)
    .limit(500);
  res.json({ data });
});

router.post("/countries", crmAction("catalog.create"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const { name, code, flagEmoji, dialCode, isActive = true } = req.body;
  if (!name || !code) { res.status(400).json({ error: "name and code are required" }); return; }
  let sourceMetadata: ReturnType<typeof normalizeCatalogSourceMetadata>;
  try { sourceMetadata = normalizeCatalogSourceMetadata("country", req.body.sourceMetadata); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  let showInHomeHero: boolean | undefined;
  try { showInHomeHero = readCountryHeroVisibility(req.body.showInHomeHero); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  const publicUniversityTypes = readCountryUniversityTypeInput(req.body.publicUniversityTypes);
  try {
    const country = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.create"]);
      const [created] = await tx.insert(countriesTable).values({ name, code: code.toUpperCase(), flagEmoji, dialCode: normalizeDialCode(dialCode), isActive, sourceMetadata, showInHomeHero: showInHomeHero ?? true }).returning();
      if (publicUniversityTypes) {
        const sourceCountryNames = await persistCountryUniversityTypeRule(tx, created, publicUniversityTypes);
        await tx.insert(auditLogsTable).values({
          userId: req.user!.id,
          action: "update_country_public_university_types",
          resource: "country",
          resourceId: created.id,
          changes: JSON.stringify({ ...publicUniversityTypes, sourceCountryNames }),
          ipAddress: req.ip || null,
        });
      }
      const auditResult = await (created);
    await writeAuditInTransaction(tx, req.user!.id, "create_country", "country", auditResult.id, { name, code }, req.ip);
    return auditResult;
    });
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    invalidatePublicWebDiscoveryCache();

    res.status(201).json(country);
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    if (error instanceof InvalidCountryUniversityTypeError) { res.status(400).json({ error: error.message }); return; }
    res.status(409).json({ error: "Country code or name already exists" });
  }
});

router.post("/countries/bulk", crmAction("catalog.import"), bulkJson, requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const rawRows: Record<string, unknown>[] = req.body;
  const rows = Array.isArray(rawRows) ? rawRows.map(row => normalizeImportRow(row, COUNTRY_IMPORT_ALIASES)) : rawRows;
  if (!Array.isArray(rows) || rows.length === 0) { res.status(400).json({ error: "Expected non-empty array" }); return; }
  let values: typeof countriesTable.$inferInsert[];
  try { values = rows.map(r => ({ name: String(r.name ?? "").trim(), code: String(r.code ?? "").trim().toUpperCase(), flagEmoji: String(r.flagEmoji ?? "").trim() || null, dialCode: normalizeDialCode(r.dialCode), isActive: !inactiveCell(r.isActive), sourceMetadata: normalizeCatalogSourceMetadataFromRow("country", r) })); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  if (values.some(value => !value.name || !value.code)) { res.status(400).json({ error: "Every country row requires name and code" }); return; }
  const inserted = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.import"]);
    const inserted = await tx.insert(countriesTable).values(values).onConflictDoNothing().returning();
    await writeAuditInTransaction(tx, req.user!.id, "bulk_import_countries", "country", undefined, { count: inserted.length }, req.ip);
    return inserted;
  });
  if (inserted.length > 0) {
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    invalidatePublicWebDiscoveryCache();
  }

  res.json({ inserted: inserted.length, skipped: rows.length - inserted.length });
});

router.get("/countries/:id/public-university-types", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [country] = await db.select().from(countriesTable).where(eq(countriesTable.id, id)).limit(1);
  if (!country) { res.status(404).json({ error: "Not found" }); return; }

  const [[settings], optionRows, observedCountries] = await Promise.all([
    db.select({
      defaultTypes: settingsTable.publicCatalogAllowedUniversityTypes,
      countryRules: settingsTable.publicCatalogCountryRules,
    }).from(settingsTable).limit(1),
    universityTypeOptions(),
    db.selectDistinct({ value: universitiesTable.country }).from(universitiesTable),
  ]);
  const rules = normaliseCountryRules(settings?.countryRules);
  const matchingKeys = [...new Set([
    country.name,
    ...observedCountries.map((row) => row.value).filter((value) => countryMatches(value, country)),
    ...Object.keys(rules).filter((value) => countryMatches(value, country)),
  ])];
  const explicitRules = matchingKeys
    .filter((key) => Object.prototype.hasOwnProperty.call(rules, key))
    .map((key) => rules[key]);
  const inherited = explicitRules.length === 0;
  const defaultTypes = normaliseStringList(settings?.defaultTypes);
  const selectedTypes = inherited
    ? defaultTypes
    : [...new Set(explicitRules.flat())];

  res.json({
    countryId: country.id,
    inherited,
    selectedTypes,
    effectiveTypes: inherited ? defaultTypes : selectedTypes,
    defaultTypes,
    options: optionRows.map((option) => ({
      id: option.id,
      value: option.value,
      label: universityTypeOptionLabel(option),
    })),
  });
});

router.patch("/countries/:id/public-university-types", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const inheritDefault = req.body?.inheritDefault === true;
  const selectedTypes = normaliseStringList(req.body?.universityTypes);
  let saved: { kind: "missing" } | { kind: "saved" };
  try {
    saved = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [country] = await tx.select().from(countriesTable).where(eq(countriesTable.id, id)).limit(1).for("update");
      if (!country) return { kind: "missing" as const };
      const sourceCountryNames = await persistCountryUniversityTypeRule(tx, country, { inheritDefault, universityTypes: selectedTypes });
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "update_country_public_university_types",
        resource: "country",
        resourceId: country.id,
        changes: JSON.stringify({ inheritDefault, universityTypes: selectedTypes, sourceCountryNames }),
        ipAddress: req.ip || null,
      });
      return { kind: "saved" as const };
    });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    if (error instanceof InvalidCountryUniversityTypeError) { res.status(400).json({ error: error.message }); return; }
    throw error;
  }
  if (saved.kind === "missing") { res.status(404).json({ error: "Not found" }); return; }
  clearPublicCatalogPolicyCache();
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();
  res.json({ inherited: inheritDefault, selectedTypes });
});

router.patch("/countries/:id", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const { name, code, flagEmoji, dialCode, isActive } = req.body;
  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (code !== undefined) updates.code = code.toUpperCase();
  if (flagEmoji !== undefined) updates.flagEmoji = flagEmoji;
  if (dialCode !== undefined) updates.dialCode = normalizeDialCode(dialCode);
  if (isActive !== undefined) updates.isActive = isActive;
  if (req.body.sourceMetadata !== undefined) {
    try { updates.sourceMetadata = normalizeCatalogSourceMetadata("country", req.body.sourceMetadata); }
    catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  }
  let showInHomeHero: boolean | undefined;
  try { showInHomeHero = readCountryHeroVisibility(req.body.showInHomeHero); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  const publicUniversityTypes = readCountryUniversityTypeInput(req.body.publicUniversityTypes);
  if (showInHomeHero !== undefined) updates.showInHomeHero = showInHomeHero;
  let country: typeof countriesTable.$inferSelect | undefined;
  try {
    country = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [previous] = await tx.select({ showInHomeHero: countriesTable.showInHomeHero }).from(countriesTable).where(eq(countriesTable.id, id)).for("update");
      if (!previous) return undefined;
      const [updated] = await tx.update(countriesTable).set(updates).where(eq(countriesTable.id, id)).returning();
      if (updated && showInHomeHero !== undefined && previous.showInHomeHero !== showInHomeHero) {
        await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "update_country_home_hero", resource: "country", resourceId: id, changes: JSON.stringify({ before: previous.showInHomeHero, after: showInHomeHero }), ipAddress: req.ip || null });
      }
      if (!updated || !publicUniversityTypes) return updated;
      const sourceCountryNames = await persistCountryUniversityTypeRule(tx, updated, publicUniversityTypes);
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "update_country_public_university_types",
        resource: "country",
        resourceId: updated.id,
        changes: JSON.stringify({ ...publicUniversityTypes, sourceCountryNames }),
        ipAddress: req.ip || null,
      });
      return updated;
    });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    if (error instanceof InvalidCountryUniversityTypeError) { res.status(400).json({ error: error.message }); return; }
    throw error;
  }
  if (!country) { res.status(404).json({ error: "Not found" }); return; }
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();
  res.json(country);
});

router.delete("/countries/:id", crmAction("catalog.delete"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.delete"]);
    return tx.delete(countriesTable).where(eq(countriesTable.id, id))
  });
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();
  res.sendStatus(204);
});

/* ─── CITIES ─────────────────────────────────────────────────── */

type StoredWeatherSettings = {
  apiKey?: unknown;
  automaticSyncEnabled?: unknown;
  batchSize?: unknown;
};

function weatherSettingsResponse(integration?: {
  isEnabled: boolean;
  config: unknown;
  updatedAt: Date;
} | null) {
  const config = integration
    ? decryptConfig((integration.config || {}) as Record<string, unknown>) as StoredWeatherSettings
    : {};
  return {
    isEnabled: integration?.isEnabled ?? false,
    keyConfigured: typeof config.apiKey === "string" && config.apiKey.trim().length > 0,
    automaticSyncEnabled: config.automaticSyncEnabled === true,
    batchSize: Math.max(1, Math.min(Number(config.batchSize) || 45, 45)),
    updatedAt: integration?.updatedAt?.toISOString() ?? null,
  };
}

router.get("/catalog/weather/settings", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...ADMIN_ROLES), async (_req, res): Promise<void> => {
  const [integration] = await db.select({
    isEnabled: integrationsTable.isEnabled,
    config: integrationsTable.config,
    updatedAt: integrationsTable.updatedAt,
  }).from(integrationsTable).where(eq(integrationsTable.key, "openweather")).limit(1);
  res.json(weatherSettingsResponse(integration));
});

router.put("/catalog/weather/settings", crmAction("catalog.edit"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const isEnabled = req.body?.isEnabled === true;
  const automaticSyncEnabled = req.body?.automaticSyncEnabled === true;
  const batchSize = Number(req.body?.batchSize);
  const incomingApiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 45) {
    res.status(400).json({ error: "weather_batch_size_invalid" });
    return;
  }
  if (incomingApiKey && (!/^[A-Za-z0-9_-]{16,128}$/.test(incomingApiKey))) {
    res.status(400).json({ error: "weather_api_key_invalid" });
    return;
  }

  const [existing] = await db.select().from(integrationsTable)
    .where(eq(integrationsTable.key, "openweather")).limit(1);
  const existingConfig = existing
    ? decryptConfig((existing.config || {}) as Record<string, unknown>) as StoredWeatherSettings
    : {};
  const apiKey = incomingApiKey || (typeof existingConfig.apiKey === "string" ? existingConfig.apiKey.trim() : "");
  if (isEnabled && !apiKey) {
    res.status(400).json({ error: "weather_api_key_missing" });
    return;
  }

  const encryptedConfig = encryptConfig({ apiKey, automaticSyncEnabled, batchSize });
  const saved = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["catalog.edit"]);
    const [integration] = await tx.insert(integrationsTable).values({
      key: "openweather",
      name: "OpenWeather",
      category: "data",
      isEnabled,
      config: encryptedConfig,
    }).onConflictDoUpdate({
      target: integrationsTable.key,
      set: {
        name: "OpenWeather",
        category: "data",
        isEnabled,
        config: encryptedConfig,
        updatedAt: new Date(),
      },
    }).returning();
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id,
      action: "update_weather_settings",
      resource: "integration",
      resourceId: integration.id,
      changes: JSON.stringify({
        provider: "openweather",
        isEnabled,
        automaticSyncEnabled,
        batchSize,
        apiKeyChanged: Boolean(incomingApiKey),
      }),
      ipAddress: req.ip || null,
    });
    return integration;
  });
  res.json(weatherSettingsResponse(saved));
});

router.get("/catalog/weather/status", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...ADMIN_ROLES), async (_req, res): Promise<void> => {
  res.json(await readCityWeatherAdminStatus());
});

router.get("/catalog/weather/cities", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...ADMIN_ROLES), async (_req, res): Promise<void> => {
  const now = new Date();
  const rows = await db.select({
    cityId: citiesTable.id,
    cityName: citiesTable.name,
    countryName: countriesTable.name,
    countryCode: countriesTable.code,
    latitude: citiesTable.latitude,
    longitude: citiesTable.longitude,
    cachedLatitude: cityWeatherSnapshotsTable.latitude,
    cachedLongitude: cityWeatherSnapshotsTable.longitude,
    conditionGroup: cityWeatherSnapshotsTable.conditionGroup,
    description: cityWeatherSnapshotsTable.description,
    temperatureC: cityWeatherSnapshotsTable.temperatureC,
    fetchedAt: cityWeatherSnapshotsTable.fetchedAt,
    staleAfter: cityWeatherSnapshotsTable.staleAfter,
    lastAttemptAt: cityWeatherSnapshotsTable.lastAttemptAt,
    lastErrorCode: cityWeatherSnapshotsTable.lastErrorCode,
    consecutiveFailures: cityWeatherSnapshotsTable.consecutiveFailures,
  }).from(citiesTable)
    .innerJoin(countriesTable, eq(citiesTable.countryId, countriesTable.id))
    .leftJoin(cityWeatherSnapshotsTable, eq(cityWeatherSnapshotsTable.cityId, citiesTable.id))
    .where(eq(citiesTable.isActive, true))
    .orderBy(asc(countriesTable.name), asc(citiesTable.name));

  const data = rows.map(row => {
    const coordinatesReady = row.latitude != null && row.longitude != null;
    const coordinatesMatch = coordinatesReady
      && row.cachedLatitude === row.latitude
      && row.cachedLongitude === row.longitude;
    const isFresh = Boolean(row.fetchedAt && row.staleAfter && row.staleAfter > now && coordinatesMatch);
    const status = !coordinatesReady
      ? "missing_coordinates"
      : !row.fetchedAt
        ? row.lastErrorCode ? "failed" : "never_synced"
        : row.lastErrorCode
          ? "stale_error"
          : isFresh
            ? "fresh"
            : "due";
    return {
      ...row,
      status,
      fetchedAt: row.fetchedAt?.toISOString() || null,
      staleAfter: row.staleAfter?.toISOString() || null,
      lastAttemptAt: row.lastAttemptAt?.toISOString() || null,
    };
  });
  res.json({ data, meta: { total: data.length, generatedAt: now.toISOString() } });
});

router.post("/catalog/weather/refresh-due", crmAction("catalog.edit"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  try {
    const result = await syncDueCityWeather(process.env, new Date(), { manual: true });
    if (result.status === "disabled") {
      const runtime = await resolveCityWeatherRuntime();
      const code = !runtime.liveIntegrationsAllowed
        ? "weather_live_integrations_disabled"
        : !runtime.integrationEnabled
          ? "weather_integration_disabled"
          : "weather_api_key_missing";
      res.status(503).json({ error: code, code });
      return;
    }
    const continuation = await scheduleCityWeatherContinuationAfterManualRun(result);
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    await logAudit(req.user!.id, "refresh_due_city_weather", "catalog", undefined, {
      provider: "openweather",
      requested: result.requested,
      refreshed: result.refreshed,
      failed: result.failed,
      skipped: result.skipped,
      continuationScheduled: continuation.scheduled,
      continuationNextRunAt: continuation.nextRunAt,
    }, req.ip);
    res.json({ ...result, continuation });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    const code = error instanceof Error ? error.message : "weather_sync_failed";
    res.status(502).json({ error: code, code });
  }
});

router.get("/cities", crmAction("optional.catalog", "catalog.view"), async (req, res): Promise<void> => {
  const { countryId, search, name, status, page = "1", limit = "500" } = req.query as Record<string, string>;
  const safeInt = (v: string, fallback: number) => /^\d+$/.test(v) ? parseInt(v, 10) : fallback;
  const pageNum = Math.max(1, safeInt(page, 1));
  const limitNum = Math.min(1000, Math.max(1, safeInt(limit, 500)));
  const offset = (pageNum - 1) * limitNum;

  const conditions = req.user && MANAGER_ROLES.includes(req.user.role) ? adminCatalogConditions("cities", req.query) : [];
  if (countryId && /^\d+$/.test(countryId)) conditions.push(eq(citiesTable.countryId, parseInt(countryId, 10)));
  if (search) conditions.push(ilike(citiesTable.name, `%${search}%`));
  if (name) conditions.push(ilike(citiesTable.name, `%${name}%`));
  if (status === "active") conditions.push(eq(citiesTable.isActive, true));
  else if (status === "inactive") conditions.push(eq(citiesTable.isActive, false));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(citiesTable).where(where);
  const data = await db.select().from(citiesTable).where(where)
    .orderBy(citiesTable.name).limit(limitNum).offset(offset);

  res.json({ data: req.user && MANAGER_ROLES.includes(req.user.role) ? data : data.map(row => omitCatalogSourceMetadata(row)), meta: { total: Number(count), page: pageNum, limit: limitNum } });
});

router.post("/cities", crmAction("catalog.create"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const { name, countryId, isActive = true, transportModes, campusGeography, latitude, longitude } = req.body;
  if (!name || !countryId) { res.status(400).json({ error: "name and countryId are required" }); return; }
  let sourceMetadata: ReturnType<typeof normalizeCatalogSourceMetadata>;
  try { sourceMetadata = normalizeCatalogSourceMetadata("city", req.body.sourceMetadata); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  const [city] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.create"]);
    const [city] = await tx.insert(citiesTable).values({ name, countryId, isActive,
    transportModes: textList(transportModes),
    campusGeography: campusGeography || null, latitude: optionalNumber(latitude), longitude: optionalNumber(longitude), sourceMetadata }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "create_city", "city", city.id, { name, countryId }, req.ip);
    return [city];
  });
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();

  res.status(201).json(city);
});

router.post("/cities/bulk", crmAction("catalog.import"), bulkJson, requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const rawRows: Record<string, unknown>[] = req.body;
  const rows = (Array.isArray(rawRows) ? rawRows.map(row => normalizeImportRow(row, CITY_IMPORT_ALIASES)) : rawRows) as Array<Record<string, unknown> & { name: string; countryId?: number; countryCode?: string }>;
  if (!Array.isArray(rows) || rows.length === 0) { res.status(400).json({ error: "Expected non-empty array" }); return; }

  const allCountries = await db.select().from(countriesTable);
  const codeMap = Object.fromEntries(allCountries.map(c => [c.code.toUpperCase(), c.id]));

  const sourceRows: Array<{ source: (typeof rows)[number]; value: typeof citiesTable.$inferInsert }> = [];
  try {
    rows.forEach(r => {
      const cid = r.countryId ?? (r.countryCode ? codeMap[String(r.countryCode).toUpperCase()] : undefined);
      if (!cid) return;
      sourceRows.push({ source: r, value: { name: String(r.name ?? "").trim(), countryId: Number(cid), isActive: !inactiveCell(r.isActive),
        transportModes: textList(r.transportModes),
        campusGeography: String(r.campusGeography ?? "").trim() || null,
        latitude: optionalNumber(r.latitude), longitude: optionalNumber(r.longitude),
        sourceMetadata: normalizeCatalogSourceMetadataFromRow("city", r) } });
    });
  } catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  const values = sourceRows.map(row => row.value);

  if (values.length === 0) { res.status(400).json({ error: "No valid rows (countryId or countryCode required)" }); return; }
  const inserted = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.import"]);
    const inserted = await tx.insert(citiesTable).values(values).returning();
    for (let index = 0; index < inserted.length; index++) {
      const source = sourceRows[index]?.source;
      if (!source || !["climateProvider", "climateSourceUrl", "climateSummary", "housingProvider", "housingSourceUrl", "housingSummary", "climateMonthsJson", "housingFormatsJson"].some(key => source[key])) continue;
      await tx.insert(cityExternalFactsTable).values({
        cityId: inserted[index].id,
        climateProvider: String(source.climateProvider ?? "").trim() || null,
        climateSourceUrl: String(source.climateSourceUrl ?? "").trim() || null,
        climateSummary: String(source.climateSummary ?? "").trim() || null,
        climateAnnualAverageC: optionalNumber(source.climateAnnualAverageC),
        climateMonths: jsonArray(source.climateMonthsJson) as Array<{ month: string; highC?: number; lowC?: number; condition?: string }>,
        climateVerifiedAt: optionalDate(source.climateVerifiedAt),
        housingProvider: String(source.housingProvider ?? "").trim() || null,
        housingSourceUrl: String(source.housingSourceUrl ?? "").trim() || null,
        housingSummary: String(source.housingSummary ?? "").trim() || null,
        housingFormats: jsonArray(source.housingFormatsJson) as Array<{ name: string; area?: string; priceFrom?: number; currency?: string; billingPeriod?: string; url?: string }>,
        housingVerifiedAt: optionalDate(source.housingVerifiedAt),
      });
    }
    return inserted;
  });
  if (inserted.length > 0) {
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    invalidatePublicWebDiscoveryCache();
  }
  await logAudit(req.user!.id, "bulk_import_cities", "city", undefined, { count: inserted.length }, req.ip);
  res.json({ inserted: inserted.length, skipped: rows.length - inserted.length });
});

router.post("/cities/bulk-coordinates", crmAction("catalog.import"), bulkJson, requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const rawRows: Record<string, unknown>[] = req.body;
  const rows = Array.isArray(rawRows)
    ? rawRows.map(row => normalizeImportRow(row, CITY_IMPORT_ALIASES))
    : [];
  if (rows.length === 0 || rows.length > 500) {
    res.status(400).json({ error: "Expected 1-500 coordinate rows" });
    return;
  }

  const requestedIds = [...new Set(rows.map(row => Number(row.id)).filter(Number.isSafeInteger))];
  const existing = requestedIds.length > 0
    ? await db.select({
      id: citiesTable.id,
      name: citiesTable.name,
      countryCode: countriesTable.code,
      sourceMetadata: citiesTable.sourceMetadata,
    }).from(citiesTable)
      .innerJoin(countriesTable, eq(citiesTable.countryId, countriesTable.id))
      .where(inArray(citiesTable.id, requestedIds))
    : [];
  const cityById = new Map(existing.map(city => [city.id, city]));
  const cleanIdentity = (value: unknown) => String(value ?? "").trim().toLocaleLowerCase("en-US");

  let updated = 0;
  let skipped = 0;
  await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.import"]);
    for (const row of rows) {
      const id = Number(row.id);
      const city = Number.isSafeInteger(id) ? cityById.get(id) : undefined;
      const latitude = optionalNumber(row.latitude);
      const longitude = optionalNumber(row.longitude);
      const nameMatches = city && cleanIdentity(row.name) === cleanIdentity(city.name);
      const countryMatches = city && cleanIdentity(row.countryCode) === cleanIdentity(city.countryCode);
      if (!city || !nameMatches || !countryMatches || latitude === null || longitude === null
          || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        skipped += 1;
        continue;
      }

      const sourceName = String(row.sourceName ?? "GeoNames").trim() || "GeoNames";
      const sourceUrl = String(row.sourceUrl ?? "").trim();
      const rawVerifiedAt = row.verifiedAt;
      const excelDate = typeof rawVerifiedAt === "number"
        || /^\d{5}(?:\.\d+)?$/.test(String(rawVerifiedAt ?? "").trim())
        ? XLSX.SSF.parse_date_code(Number(rawVerifiedAt))
        : null;
      const verifiedAt = excelDate
        ? new Date(Date.UTC(excelDate.y, excelDate.m - 1, excelDate.d)).toISOString()
        : String(rawVerifiedAt ?? new Date().toISOString()).trim();
      const notes = String(row.notes ?? "WGS84 city-centre coordinate matched by city and ISO country code.").trim();
      let sourceMetadata: ReturnType<typeof normalizeCatalogSourceMetadata>;
      try {
        sourceMetadata = normalizeCatalogSourceMetadata("city", {
          ...(city.sourceMetadata || {}),
          coordinates: { sourceName, sourceUrl, verifiedAt, notes },
        });
      } catch {
        skipped += 1;
        continue;
      }

      await tx.update(citiesTable).set({ latitude, longitude, sourceMetadata })
        .where(eq(citiesTable.id, city.id));
      updated += 1;
    }
  });

  if (updated > 0) {
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    invalidatePublicWebDiscoveryCache();
  }
  await logAudit(req.user!.id, "bulk_update_city_coordinates", "city", undefined, {
    requested: rows.length,
    updated,
    skipped,
  }, req.ip);
  res.json({ inserted: 0, updated, skipped });
});

router.patch("/cities/:id", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const { name, countryId, isActive, transportModes, campusGeography, latitude, longitude } = req.body;
  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (countryId !== undefined) updates.countryId = countryId;
  if (isActive !== undefined) updates.isActive = isActive;
  if (transportModes !== undefined) updates.transportModes = textList(transportModes);
  if (campusGeography !== undefined) updates.campusGeography = campusGeography || null;
  if (latitude !== undefined) updates.latitude = optionalNumber(latitude);
  if (longitude !== undefined) updates.longitude = optionalNumber(longitude);
  if (req.body.sourceMetadata !== undefined) {
    try { updates.sourceMetadata = normalizeCatalogSourceMetadata("city", req.body.sourceMetadata); }
    catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  }
  const [city] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.edit"]);
    return tx.update(citiesTable).set(updates).where(eq(citiesTable.id, id)).returning()
  });
  if (!city) { res.status(404).json({ error: "Not found" }); return; }
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();
  res.json(city);
});

router.get("/cities/:id/external-facts", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [facts] = await db.select().from(cityExternalFactsTable).where(eq(cityExternalFactsTable.cityId, id)).limit(1);
  res.json(facts ?? { cityId: id, climateMonths: [], housingFormats: [] });
});

router.put("/cities/:id/external-facts", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const cityId = parseInt(String(req.params.id), 10);
  const [city] = await db.select({ id: citiesTable.id }).from(citiesTable).where(eq(citiesTable.id, cityId)).limit(1);
  if (!city) { res.status(404).json({ error: "City not found" }); return; }
  const value = {
    cityId,
    climateProvider: String(req.body.climateProvider ?? "").trim() || null,
    climateSourceUrl: String(req.body.climateSourceUrl ?? "").trim() || null,
    climateSummary: String(req.body.climateSummary ?? "").trim() || null,
    climateAnnualAverageC: optionalNumber(req.body.climateAnnualAverageC),
    climateMonths: Array.isArray(req.body.climateMonths) ? req.body.climateMonths : [],
    climateVerifiedAt: optionalDate(req.body.climateVerifiedAt),
    housingProvider: String(req.body.housingProvider ?? "").trim() || null,
    housingSourceUrl: String(req.body.housingSourceUrl ?? "").trim() || null,
    housingSummary: String(req.body.housingSummary ?? "").trim() || null,
    housingFormats: Array.isArray(req.body.housingFormats) ? req.body.housingFormats : [],
    housingVerifiedAt: optionalDate(req.body.housingVerifiedAt),
    updatedAt: new Date(),
  };
  const [facts] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.edit"]);
    const [facts] = await tx.insert(cityExternalFactsTable).values(value).onConflictDoUpdate({ target: cityExternalFactsTable.cityId, set: value }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "update_city_external_facts", "city", cityId, { climateProvider: value.climateProvider, housingProvider: value.housingProvider }, req.ip);
    return [facts];
  });
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });

  res.json(facts);
});

router.get("/cities/:id/weather", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const cityId = parseInt(String(req.params.id), 10);
  if (!Number.isSafeInteger(cityId) || cityId <= 0) { res.status(400).json({ error: "Invalid city id" }); return; }
  const [state] = await db.select({
    latitude: cityWeatherSnapshotsTable.latitude,
    longitude: cityWeatherSnapshotsTable.longitude,
    lastAttemptAt: cityWeatherSnapshotsTable.lastAttemptAt,
    lastErrorCode: cityWeatherSnapshotsTable.lastErrorCode,
    consecutiveFailures: cityWeatherSnapshotsTable.consecutiveFailures,
  }).from(cityWeatherSnapshotsTable).where(eq(cityWeatherSnapshotsTable.cityId, cityId)).limit(1);
  const runtime = await resolveCityWeatherRuntime();
  res.json({
    snapshot: await readCityWeatherSnapshot(cityId),
    sync: state ? {
      latitude: state.latitude,
      longitude: state.longitude,
      lastAttemptAt: state.lastAttemptAt.toISOString(),
      lastErrorCode: state.lastErrorCode,
      consecutiveFailures: state.consecutiveFailures,
    } : null,
    integration: publicCityWeatherRuntime(runtime),
  });
});

router.post("/cities/:id/weather/refresh", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const cityId = parseInt(String(req.params.id), 10);
  if (!Number.isSafeInteger(cityId) || cityId <= 0) { res.status(400).json({ error: "Invalid city id" }); return; }
  try {
    const snapshot = await refreshCityWeather(cityId);
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    await logAudit(req.user!.id, "refresh_city_weather", "city", cityId, { provider: "openweather", fetchedAt: snapshot.fetchedAt }, req.ip);
    res.json({ snapshot });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    const code = error instanceof Error ? error.message : "weather_sync_failed";
    const status = code === "weather_city_not_found" ? 404
      : code === "weather_city_coordinates_missing" ? 400
        : code === "weather_hourly_quota_exhausted" ? 429
        : ["weather_api_key_missing", "weather_integration_disabled", "weather_live_integrations_disabled"].includes(code) ? 503 : 502;
    res.status(status).json({ error: code, code });
  }
});

router.delete("/cities/:id", crmAction("catalog.delete"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.delete"]);
    return tx.delete(citiesTable).where(eq(citiesTable.id, id))
  });
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();
  res.sendStatus(204);
});

/* ─── UNIVERSITIES BULK ──────────────────────────────────────── */

router.post("/universities/bulk", crmAction("catalog.import"), bulkJson, requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const rawRows: Record<string, unknown>[] = req.body;
  const rows = (Array.isArray(rawRows) ? rawRows.map(row => normalizeImportRow(row, UNIVERSITY_IMPORT_ALIASES)) : rawRows) as unknown as {
    name: string; country: string; city?: string; website?: string;
    description?: string; ranking?: number; logoUrl?: string;
    universityType?: string; taxType?: string; taxPercent?: number;
    qsRanking?: number; timesRanking?: number; shanghaiRanking?: number;
    cwtsLeidenRanking?: number; address?: string; onlinePaymentUrl?: string;
    cricosLink?: string; documentsLink?: string; currentFeeListLink?: string;
    initialDepositOptions?: string; admissionProcess?: string;
    contactPersonName?: string; contactPersonPhone?: string; contactPersonEmail?: string;
    status?: string; isActive?: string | boolean; sourceMetadata?: unknown; sourceMetadataJson?: unknown;
  }[];
  if (!Array.isArray(rows) || rows.length === 0) { res.status(400).json({ error: "Expected non-empty array" }); return; }

  const catalogCountries = await db.select({ name: countriesTable.name, code: countriesTable.code }).from(countriesTable);
  let values: typeof universitiesTable.$inferInsert[];
  try { values = rows.filter(r => r.name && r.country).map(r => ({
    name: r.name, country: canonicalCountryName(r.country, catalogCountries), city: r.city ?? null,
    website: r.website ?? null, description: r.description ?? null,
    ranking: r.ranking ? Number(r.ranking) : null, logoUrl: r.logoUrl ?? null,
    universityType: r.universityType ?? null,
    taxType: r.taxType ?? null,
    taxPercent: r.taxPercent ? Number(r.taxPercent) : null,
    qsRanking: r.qsRanking ? Number(r.qsRanking) : null,
    timesRanking: r.timesRanking ? Number(r.timesRanking) : null,
    shanghaiRanking: r.shanghaiRanking ? Number(r.shanghaiRanking) : null,
    cwtsLeidenRanking: r.cwtsLeidenRanking ? Number(r.cwtsLeidenRanking) : null,
    address: r.address ?? null,
    onlinePaymentUrl: r.onlinePaymentUrl ?? null,
    cricosLink: r.cricosLink ?? null,
    documentsLink: r.documentsLink ?? null,
    currentFeeListLink: r.currentFeeListLink ?? null,
    initialDepositOptions: r.initialDepositOptions ?? null,
    admissionProcess: r.admissionProcess ?? null,
    contactPersonName: r.contactPersonName ?? null,
    contactPersonPhone: r.contactPersonPhone ?? null,
    contactPersonEmail: r.contactPersonEmail ?? null,
    status: r.status ?? "open",
    isActive: r.isActive === false || (typeof r.isActive === "string" && ["no", "false", "0"].includes(r.isActive.toLowerCase().trim())) ? false : true,
    sourceMetadata: normalizeCatalogSourceMetadataFromRow("university", r as unknown as Record<string, unknown>),
  })); } catch (error) { res.status(400).json({ error: (error as Error).message }); return; }

  if (values.length === 0) { res.status(400).json({ error: "No valid rows" }); return; }
  let insertedCount: number;
  try {
    insertedCount = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.import"]);
      const types = await loadUniversityTypeCatalog(tx);
      const normalized = values.map(row => ({ ...row, universityType: universityTypeForWrite(row.universityType, types) }));
      const inserted = await tx.insert(universitiesTable).values(normalized).onConflictDoNothing().returning({ id: universitiesTable.id });
      await writeAuditInTransaction(tx, req.user!.id, "bulk_import_universities", "university", undefined, { count: inserted.length }, req.ip);
      return inserted.length;
    });
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    if (!(error instanceof UniversityTypeSelectionError)) throw error;
    res.status(400).json({ error: error.message, code: error.code });
    return;
  }
  if (insertedCount > 0) {
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    invalidatePublicWebDiscoveryCache();
  }

  res.json({ inserted: insertedCount, skipped: rows.length - insertedCount });
});

/* ─── PROGRAMS BULK ──────────────────────────────────────────── */

/**
 * Boş "Programs" Excel şablonu — programs/bulk endpoint'inin tanıdığı
 * tüm sabit sütunları + canlı belge kataloğundaki tüm aktif belge
 * anahtarlarını içeren bir XLSX döner. Admin elle sütun adı takip etmek
 * zorunda kalmasın; şablonu indir → doldur → yükle akışı 0 unknown
 * column ile geçsin diye. Task #181 (Task #179'un üstüne).
 *
 * Sütun sırası: önce sabit alanlar (POST /programs/bulk şemasındaki
 * NON_DOC_COLUMNS ile birebir aynı sıra), sonra `loadDocCatalogKeySet()`
 * çıktısı (admin-managed `sort_order` koruyor). Importer aynı kaynaktan
 * okuduğu için round-trip deterministik.
 *
 * Auth: manager+; katalog hassas yapılandırma, dış istemcilere açmıyoruz.
 */
const PROGRAM_TEMPLATE_FIXED_COLUMNS = [
  "universityId", "universityName", "country", "name", "description", "degree", "field", "language",
  "duration", "tuitionFee", "currency", "scholarship", "intakes", ...fullProgramFeeKeys,
  "requirements", "refundProcess", "commissionRate", "applicationFee", "enrollmentFee", "advancedFee",
  "adaptationFee", "depositFee", "serviceFeeAmount", "discountedFee", "languageFee",
  "priceValidFrom", "priceValidUntil", "financeNotes", "universityApplicationPeriodId",
  "applicationPeriodTermName", "applicationPeriodAcademicYear", "applicationPeriodCampusName",
  "applicationsOpenAt", "applicationDeadlineAt", "applicationPeriodTimezone", "applicationPeriodSourceUrl",
  "applicationsOpenOverrideAt", "applicationDeadlineOverrideAt", "classesStartOverrideOn", "classesEndOverrideOn",
  "feeType", "minGpa", "minLanguageScore", "quota", "isActive",
  "sourceMetadataJson",
] as const;
const PROGRAM_TEMPLATE_SOURCE_COLUMNS = CATALOG_SOURCE_FIELDS.program.flatMap(field => [
  `source.${field}.sourceName`,
  `source.${field}.sourceUrl`,
  `source.${field}.verifiedAt`,
  `source.${field}.validUntil`,
  `source.${field}.notes`,
]);

router.get("/programs/import-template", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...MANAGER_ROLES), async (_req, res): Promise<void> => {
  try {
    const catalog = await loadDocCatalog();
    const docKeys = Object.keys(catalog);
    if (docKeys.length === 0) {
      res.status(503).json({ error: "Belge kataloğu yüklenemedi, lütfen tekrar deneyin." });
      return;
    }

    const headerOrder = [...PROGRAM_TEMPLATE_FIXED_COLUMNS, ...PROGRAM_TEMPLATE_SOURCE_COLUMNS, ...docKeys];
    // json_to_sheet derives headers from the keys of the first object,
    // in insertion order. Build a single blank example row so the XLSX
    // surfaces every column even when no data is provided.
    const blankRow: Record<string, string> = Object.create(null);
    for (const h of headerOrder) blankRow[h] = "";

    const ws = XLSX.utils.json_to_sheet([blankRow], { header: headerOrder as string[] });
    ws["!cols"] = headerOrder.map((h) => ({ wch: Math.min(Math.max(h.length + 2, 14), 40) }));

    const notesRows: Record<string, string>[] = [
      { Column: "universityName", Required: "Yes (or universityId)", Notes: "Exact name as it appears in the Universities tab. Case-insensitive but spelling must match." },
      { Column: "universityId", Required: "Yes (or universityName)", Notes: "Numeric university id (alternative to universityName)." },
      { Column: "name", Required: "Yes", Notes: "Canonical English program name (e.g. Computer Engineering)." },
      { Column: "country", Required: "No", Notes: "Used when auto-creating a missing university (for example, Turkey)." },
      { Column: "description", Required: "No", Notes: "Canonical English description. The system automatically queues all configured target translations." },
      { Column: "degree / field / language / duration", Required: "No", Notes: "Free text." },
      { Column: "tuitionFee / scholarship / applicationFee / enrollmentFee / adaptationFee / advancedFee / depositFee / serviceFeeAmount / discountedFee / languageFee", Required: "No", Notes: "Numeric (no currency symbol). Blank is not zero." },
      { Column: "refundProcess", Required: "No", Notes: "Canonical English refund conditions and procedure. Paragraphs and line breaks are preserved." },
      { Column: "currency", Required: "When any fee is present", Notes: "ISO 4217 code such as PLN, USD, EUR, TRY or GBP. Blank is never converted to USD." },
      { Column: "priceValidFrom / priceValidUntil", Required: "No", Notes: "Price-list validity in YYYY-MM-DD format." },
      { Column: "applicationPeriodTermName / applicationPeriodAcademicYear / applicationPeriodCampusName", Required: "No", Notes: "School application-period identity. Teaching dates are not inferred from these fields." },
      { Column: "applicationsOpenAt / applicationDeadlineAt", Required: "No", Notes: "Verified application dates in YYYY-MM-DD; leave unknown dates blank." },
      { Column: "applicationPeriodTimezone / applicationPeriodSourceUrl", Required: "With application period", Notes: "IANA timezone and public HTTPS evidence URL." },
      { Column: "financeNotes", Required: "No", Notes: "Internal-only finance and commission note." },
      { Column: "intakes", Required: "No", Notes: "Comma-separated: 'Fall, Spring, Summer'." },
      { Column: "commissionRate / minGpa / minLanguageScore / quota", Required: "No", Notes: "Numeric." },
      { Column: fullProgramFeeKeys.join(" / "), Required: "No", Notes: "Full-program amounts. Blank keeps an existing value; zero is explicit." },
      { Column: "feeType", Required: "No", Notes: "Free text: 'per year', 'per semester', 'one-time'." },
      { Column: "isActive", Required: "No", Notes: "Yes / No (defaults to Yes)." },
      { Column: "source.<field>.sourceName", Required: "No", Notes: "Official institution or provider for the catalogue field. The template includes every supported program source field." },
      { Column: "source.<field>.sourceUrl", Required: "No", Notes: "Public http(s) evidence URL without embedded credentials." },
      { Column: "source.<field>.verifiedAt / validUntil", Required: "No", Notes: "Use YYYY-MM-DD. validUntil cannot be earlier than verifiedAt." },
      { Column: "source.<field>.notes", Required: "No", Notes: "Internal verification note; not displayed publicly." },
      { Column: "sourceMetadataJson", Required: "No", Notes: "Legacy JSON remains supported. Filled source.<field> columns take priority for that field." },
      { Column: "— Document columns —", Required: "", Notes: `Şablon ${docKeys.length} aktif belge sütunu içerir (admin kataloğundan canlı üretilmiştir).` },
      { Column: "Allowed cell values", Required: "", Notes: "'mandatory' = student MUST upload. 'optional' = shown but not required. (blank) = not requested." },
      { Column: "Removed columns", Required: "", Notes: "Sütunları silerseniz mevcut programlarda DEĞİŞMEZ; sadece dolu hücreler yazılır." },
    ];
    const wsNotes = XLSX.utils.json_to_sheet(notesRows);
    wsNotes["!cols"] = [{ wch: 50 }, { wch: 22 }, { wch: 80 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Programs");
    XLSX.utils.book_append_sheet(wb, wsNotes, "Instructions");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="programs_template_${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(Buffer.from(buf));
  } catch (err: any) {
    console.error("[programs/import-template] failed:", err?.message || err);
    res.status(500).json({ error: "Failed to build template" });
  }
});

function programImportIdentity(university: number | string, row: { name?: unknown; degree?: unknown; language?: unknown }) {
  const key = (value: unknown) => String(value ?? "").trim().toLowerCase();
  return JSON.stringify([university, key(row.name), key(row.degree), key(row.language)]);
}

function isProgramImportRows(rows: unknown): rows is Record<string, unknown>[] {
  return Array.isArray(rows) && rows.length > 0 && rows.every(row => row && typeof row === "object" && !Array.isArray(row));
}

class ProgramImportReviewError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function reviewProgramImport(rows: Record<string, unknown>[], executor: Pick<typeof db, "select">) {
  const universities = await executor.select({ id: universitiesTable.id, name: universitiesTable.name }).from(universitiesTable);
  const universityById = new Map(universities.map((item) => [item.id, item]));
  const universityByName = new Map(universities.map((item) => [item.name.trim().toLowerCase(), item]));
  const relevantUniversities = [...new Set(rows.flatMap(row => {
    const id = Number(row.universityId) || universityByName.get(String(row.universityName ?? "").trim().toLowerCase())?.id;
    return id && universityById.has(id) ? [id] : [];
  }))];
  const existingPrograms = await executor.select({
    id: programsTable.id,
    universityId: programsTable.universityId,
    name: programsTable.name,
    degree: programsTable.degree,
    language: programsTable.language,
    updatedAt: programsTable.updatedAt,
  }).from(programsTable).where(inArray(programsTable.universityId, relevantUniversities)).orderBy(asc(programsTable.id));
  const existingByKey = new Map(existingPrograms.map(program => [programImportIdentity(program.universityId, program), program]));
  const revisions: Array<[number, string] | null> = [];

  const seenKeys = new Set<string>();
  const preview = rows.map((row, index) => {
    const errors: string[] = [];
    const name = String(row.name || "").trim();
    const rawUniversityId = row.universityId === "" || row.universityId == null ? null : Number(row.universityId);
    const universityName = String(row.universityName || "").trim();
    const university = rawUniversityId
      ? universityById.get(rawUniversityId)
      : universityByName.get(universityName.toLowerCase());
    const wouldCreateUniversity = !university && !!universityName;
    const syntheticUniversityKey = university?.id ?? `new:${universityName.toLowerCase()}`;
    const key = programImportIdentity(syntheticUniversityKey, row);
    const existing = existingByKey.get(key);
    revisions.push(existing ? [existing.id, existing.updatedAt.toISOString()] : null);

    if (!name) errors.push("Program name is required");
    if (!university && !universityName) errors.push("University or universityId is required");
    if (rawUniversityId !== null && (!Number.isSafeInteger(rawUniversityId) || !university)) errors.push("University id was not found");
    if (seenKeys.has(key)) errors.push("Duplicate row in this file");
    seenKeys.add(key);

    const feeColumns = ["tuitionFee", "scholarship", "applicationFee", "enrollmentFee", "adaptationFee", "advancedFee", "depositFee", "serviceFeeAmount", "discountedFee", "languageFee", ...fullProgramFeeKeys];
    const hasFee = feeColumns.some((column) => row[column] !== undefined && row[column] !== null && row[column] !== "");
    const currency = String(row.currency || "").trim().toUpperCase();
    if (hasFee && !/^[A-Z]{3}$/.test(currency)) errors.push("A three-letter ISO currency is required when a fee is supplied");
    for (const column of feeColumns) {
      const value = row[column];
      if (value !== undefined && value !== null && value !== "" && !Number.isFinite(Number(value))) errors.push(`${column} must be numeric`);
    }
    for (const key of fullProgramFeeKeys) {
      if (!isValidFullProgramFee(row[key])) errors.push(key + " must be a non-negative amount");
    }
    const validFrom = String(row.priceValidFrom || "").trim();
    const validUntil = String(row.priceValidUntil || "").trim();
    if (validFrom && validUntil && validUntil < validFrom) errors.push("priceValidUntil cannot be earlier than priceValidFrom");
    const overrideOpen = String(row.applicationsOpenOverrideAt || "");
    const overrideDeadline = String(row.applicationDeadlineOverrideAt || "");
    if (overrideOpen && overrideDeadline && overrideDeadline < overrideOpen) errors.push("Program application deadline override cannot be earlier than opening");
    const classStart = String(row.classesStartOverrideOn || "");
    const classEnd = String(row.classesEndOverrideOn || "");
    if (classStart && classEnd && classEnd < classStart) errors.push("Program class end override cannot be earlier than class start");
    const periodName = String(row.applicationPeriodTermName || "").trim();
    if (periodName) {
      const year = Number(row.applicationPeriodAcademicYear);
      if (!Number.isInteger(year) || year < 2000 || year > 2200) errors.push("A valid applicationPeriodAcademicYear is required");
      try {
        if (!row.applicationPeriodTimezone) throw new Error();
        new Intl.DateTimeFormat("en", { timeZone: String(row.applicationPeriodTimezone) });
      } catch { errors.push("A valid applicationPeriodTimezone is required"); }
      if (!/^https:\/\//i.test(String(row.applicationPeriodSourceUrl || ""))) errors.push("A public HTTPS applicationPeriodSourceUrl is required");
      const opens = String(row.applicationsOpenAt || "");
      const deadline = String(row.applicationDeadlineAt || "");
      if (opens && deadline && deadline < opens) errors.push("Application deadline cannot be earlier than applications open");
    }

    const action = errors.length > 0
      ? "error"
      : existing
        ? "update"
        : "add";
    return {
      row: index + 2,
      action,
      program: name || "—",
      university: university?.name || universityName || "—",
      currency: currency || null,
      wouldCreateUniversity,
      errors,
    };
  });

  const summary = preview.reduce((acc, item) => {
    acc[item.action as "add" | "update" | "error"] += 1;
    return acc;
  }, { add: 0, update: 0, error: 0 });
  const revision = createHash("sha256").update(JSON.stringify({ rows, preview, revisions })).digest("hex");
  return { rows: preview, summary, canImport: summary.error === 0, revision };
}

router.post("/programs/bulk/preview", crmAction("catalog.import"), requireAuth, requireRole(...MANAGER_ROLES), bulkJson, async (req, res): Promise<void> => {
  if (!isProgramImportRows(req.body)) { res.status(400).json({ error: "Expected non-empty program rows" }); return; }
  res.json(await reviewProgramImport(normalizeProgramImportRows(req.body), db));
});

router.post("/programs/bulk", crmAction("catalog.import"), requireAuth, requireRole(...MANAGER_ROLES), bulkJson, async (req, res): Promise<void> => {
  try {
  const rows: ({
    universityId?: number; universityName?: string; name: string; description?: string;
    degree?: string; field?: string; language?: string;
    duration?: string; tuitionFee?: number; currency?: string;
    scholarship?: number; intakes?: string; requirements?: string; refundProcess?: string;
    commissionRate?: number; applicationFee?: number; enrollmentFee?: number; adaptationFee?: number; advancedFee?: number;
    depositFee?: number; serviceFeeAmount?: number; discountedFee?: number;
    languageFee?: number; feeType?: string; minGpa?: number; minLanguageScore?: number;
    priceValidFrom?: string; priceValidUntil?: string; financeNotes?: string; universityApplicationPeriodId?: number;
    applicationPeriodTermName?: string; applicationPeriodAcademicYear?: number; applicationPeriodCampusName?: string;
    applicationsOpenAt?: string; applicationDeadlineAt?: string; applicationPeriodTimezone?: string; applicationPeriodSourceUrl?: string;
    applicationsOpenOverrideAt?: string; applicationDeadlineOverrideAt?: string; classesStartOverrideOn?: string; classesEndOverrideOn?: string;
    quota?: number; isActive?: string | boolean; sourceMetadata?: unknown; sourceMetadataJson?: unknown;
  } & Record<string, any>)[] = req.body;
  if (!isProgramImportRows(rows)) { res.status(400).json({ error: "Expected non-empty program rows" }); return; }

  // Round-trip guarantee: the importer must accept the system's own export
  // headers (`Program`, `University`, `Fee Type`, …). Remap friendly headers
  // to internal keys before any validation.
  const normalizedRows = normalizeProgramImportRows(rows) as typeof rows;
  for (const [index, row] of normalizedRows.entries()) {
    const feeColumns = ["tuitionFee", "scholarship", "applicationFee", "enrollmentFee", "adaptationFee", "advancedFee", "depositFee", "serviceFeeAmount", "discountedFee", "languageFee", ...fullProgramFeeKeys] as const;
    const hasFee = feeColumns.some(column => { const value: unknown = row[column]; return value !== undefined && value !== null && value !== ""; });
    const normalizedCurrency = String(row.currency || "").trim().toUpperCase();
    if (hasFee && !/^[A-Z]{3}$/.test(normalizedCurrency)) {
      res.status(400).json({ error: `row ${index + 2}: a three-letter ISO currency is required when a fee is supplied` }); return;
    }
    for (const column of feeColumns) {
      const value: unknown = row[column];
      if (value !== undefined && value !== null && value !== "" && !Number.isFinite(Number(value))) {
        res.status(400).json({ error: `row ${index + 2}: ${column} must be numeric` }); return;
      }
    }
    for (const key of fullProgramFeeKeys) {
      if (!isValidFullProgramFee(row[key])) { res.status(400).json({ error: key + " must be a non-negative amount" }); return; }
    }
    if (row.applicationsOpenOverrideAt && row.applicationDeadlineOverrideAt && row.applicationDeadlineOverrideAt < row.applicationsOpenOverrideAt) {
      res.status(400).json({ error: `row ${index + 2}: program application deadline override cannot be before opening` }); return;
    }
    if (row.classesStartOverrideOn && row.classesEndOverrideOn && row.classesEndOverrideOn < row.classesStartOverrideOn) {
      res.status(400).json({ error: `row ${index + 2}: program class end override cannot be before class start` }); return;
    }
    if (!row.applicationPeriodTermName) continue;
    if (!Number.isInteger(Number(row.applicationPeriodAcademicYear)) || Number(row.applicationPeriodAcademicYear) < 2000 || Number(row.applicationPeriodAcademicYear) > 2200) {
      res.status(400).json({ error: `row ${index + 2}: applicationPeriodAcademicYear is required and must be valid` }); return;
    }
    if (!row.applicationPeriodTimezone || !row.applicationPeriodSourceUrl || !/^https:\/\//i.test(row.applicationPeriodSourceUrl)) {
      res.status(400).json({ error: `row ${index + 2}: application period requires an IANA timezone and public HTTPS source URL` }); return;
    }
    if (row.applicationsOpenAt && row.applicationDeadlineAt && row.applicationDeadlineAt < row.applicationsOpenAt) {
      res.status(400).json({ error: `row ${index + 2}: application deadline cannot be before applications open` }); return;
    }
  }

  // Belge sütun anahtarlarını canlı katalogtan oku (5dk cache, in-flight
  // dedupe, fail→eski cache). Anahtarları sabit bir sıraya (alfabetik)
  // koyuyoruz ki tüm satırlar için sortOrder deterministik kalsın — eski
  // hardcoded dizinin sağladığı garanti.
  // loadDocCatalogKeySet() preserves the admin-managed `sort_order` from
  // catalog_options (loader SELECTs ORDER BY sort_order, id). Spreading
  // the Set keeps that order, so the importer's `sortOrder` field matches
  // what the widget/UI uses elsewhere.
  const docKeySet = await loadDocCatalogKeySet();
  const docKeys = [...docKeySet];
  if (docKeys.length === 0) {
    // Katalog tamamen boş veya DB hiç ulaşılamadı ve cache de yok: import
    // sessizce belge sütunlarını yok sayarsa kullanıcı sebebini anlayamaz.
    res.status(503).json({
      error: "Belge kataloğu yüklenemedi, lütfen tekrar deneyin.",
    });
    return;
  }
  const docKeyOrder = new Map(docKeys.map((k, i) => [k, i]));
  const result = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.import"]);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('program-catalog-import'))`);
    const reviewed = await reviewProgramImport(normalizedRows, tx);
    const previewRevision = req.get("X-Program-Import-Preview");
    if (previewRevision && previewRevision !== reviewed.revision) {
      throw new ProgramImportReviewError(409, "The catalogue changed. Run the import preview again.");
    }
    if (!reviewed.canImport) {
      const first = reviewed.rows.find(row => row.errors.length);
      throw new ProgramImportReviewError(400, first ? `Row ${first.row}: ${first.errors.join(". ")}` : "Invalid import rows");
    }
    const allUnis = await tx.select({ id: universitiesTable.id, name: universitiesTable.name }).from(universitiesTable);
    const uniNameMap = Object.fromEntries(allUnis.map(u => [u.name.trim().toLowerCase(), u.id]));

    // Auto-create universities that don't exist yet (user-approved decision):
    // collect unresolved names first (dedup case-insensitive + trim, so 50
    // programs of one new university create it ONCE), re-check against the DB
    // map, then insert the truly-new ones and extend the name map.
    const createdUniversities: string[] = [];
    {
      // Only rows that would otherwise be valid program rows (non-empty
      // program name) contribute — a fully-invalid import must not pollute
      // the universities catalog with side-effect inserts.
      const values = collectUniversitiesToCreate(
        normalizedRows as Record<string, unknown>[],
        uniNameMap,
      );
      const UNI_CHUNK = 500;
      for (let off = 0; off < values.length; off += UNI_CHUNK) {
        const inserted = await tx.insert(universitiesTable)
          .values(values.slice(off, off + UNI_CHUNK).map(row => ({ ...row, universityType: null })))
          .returning({ id: universitiesTable.id, name: universitiesTable.name });
        for (const u of inserted) {
          uniNameMap[u.name.trim().toLowerCase()] = u.id;
          createdUniversities.push(u.name);
        }
      }
    }

    const periodByIdentity = new Map<string, number>();
    const existingPeriods = await tx.select().from(universityApplicationPeriodsTable);
    for (const period of existingPeriods) {
      periodByIdentity.set(`${period.universityId}|${period.termName.trim().toLowerCase()}|${period.academicYear}|${(period.campusName || "").trim().toLowerCase()}`, period.id);
    }
    const synchronizedPeriodIdentities = new Set<string>();
    for (const row of normalizedRows) {
      if (!row.applicationPeriodTermName) continue;
      const rawName = typeof row.universityName === "string" ? row.universityName.trim().toLowerCase() : "";
      const universityId = Number(row.universityId || uniNameMap[rawName]);
      if (!universityId) continue;
      const termName = String(row.applicationPeriodTermName).trim();
      const academicYear = Number(row.applicationPeriodAcademicYear);
      const campusName = String(row.applicationPeriodCampusName || "").trim() || null;
      const identity = `${universityId}|${termName.toLowerCase()}|${academicYear}|${(campusName || "").toLowerCase()}`;
      let periodId = periodByIdentity.get(identity);
      if (!periodId) {
        const [created] = await tx.insert(universityApplicationPeriodsTable).values({
          universityId, termName, academicYear, campusName,
          applicationsOpenAt: row.applicationsOpenAt || null,
          applicationDeadlineAt: row.applicationDeadlineAt || null,
          classesStartOn: null,
          classesEndOn: null,
          sourceTimezone: String(row.applicationPeriodTimezone),
          sourceUrl: String(row.applicationPeriodSourceUrl),
          verifiedAt: new Date(),
          createdById: req.user!.id,
          updatedById: req.user!.id,
        }).returning({ id: universityApplicationPeriodsTable.id });
        periodId = created.id;
        periodByIdentity.set(identity, periodId);
      } else if (!synchronizedPeriodIdentities.has(identity)) {
        await tx.update(universityApplicationPeriodsTable).set({
          applicationsOpenAt: row.applicationsOpenAt || null,
          applicationDeadlineAt: row.applicationDeadlineAt || null,
          sourceTimezone: String(row.applicationPeriodTimezone),
          sourceUrl: String(row.applicationPeriodSourceUrl),
          verifiedAt: new Date(),
          updatedById: req.user!.id,
          updatedAt: new Date(),
        }).where(eq(universityApplicationPeriodsTable.id, periodId));
      }
      synchronizedPeriodIdentities.add(identity);
      row.universityApplicationPeriodId = periodId;
    }

    // Set of column header names from the incoming payload that we tried to
    // match against the catalog but didn't recognise. Reported back so the
    // admin sees "you imported a column called `xyz_form` that isn't in the
    // catalog — was it renamed or removed?" instead of it silently dropping.
    const unknownDocCols = new Set<string>();
    // Well-known non-document column names from the program payload schema;
    // anything that's neither a known doc key nor one of these gets flagged
    // as an unknown doc-column candidate.
    const NON_DOC_COLUMNS = new Set<string>([
      "universityId", "universityName", "name", "description", "degree", "field", "language",
      "duration", "tuitionFee", "currency", "scholarship", "intakes", ...fullProgramFeeKeys,
      "requirements", "refundProcess", "commissionRate", "applicationFee", "enrollmentFee", "adaptationFee", "advancedFee",
      "depositFee", "serviceFeeAmount", "discountedFee", "languageFee",
      "feeType", "priceValidFrom", "priceValidUntil", "financeNotes", "universityApplicationPeriodId",
      "applicationPeriodTermName", "applicationPeriodAcademicYear", "applicationPeriodCampusName",
      "applicationsOpenAt", "applicationDeadlineAt", "applicationPeriodTimezone", "applicationPeriodSourceUrl",
      "applicationsOpenOverrideAt", "applicationDeadlineOverrideAt", "classesStartOverrideOn", "classesEndOverrideOn",
      "minGpa", "minLanguageScore", "quota", "isActive", "country", "sourceMetadata", "sourceMetadataJson",
    ]);

    type DocumentCell = { documentType: string; mandatory: boolean | null; sortOrder: number };
    const docColsByRowIdx = new Map<number, DocumentCell[]>();
    const rowIdxByParsedIdx: number[] = [];
    let invalidDocCells = 0;
    const skipReasons: { row: number; reason: string }[] = [];
    const parsed = normalizedRows.map((r, rowIdx) => {
      // Excel parsed via XLSX often gives "" for empty cells, which `??` does
      // not treat as missing — coerce blanks to undefined first.
      const rawId = (r.universityId as unknown) === "" || r.universityId === null ? undefined : r.universityId;
      const rawName = typeof r.universityName === "string" && r.universityName.trim() ? r.universityName.trim() : undefined;
      const uid = rawId != null ? Number(rawId) : (rawName ? uniNameMap[rawName.toLowerCase()] : undefined);
      if (!uid) {
        skipReasons.push({
          row: rowIdx + 2,
          reason: rawName
            ? `university not found in system: "${rawName}"`
            : "missing university (fill the University / universityName column)",
        });
        return null;
      }
      if (!r.name) {
        skipReasons.push({ row: rowIdx + 2, reason: "missing program name" });
        return null;
      }
      const documentCells: DocumentCell[] = [];
      // Iterate the row's OWN keys (not the catalog) so we can detect
      // "this column looks like a doc column but isn't in the catalog
      // anymore" — that's the case Task #179 is about. We still validate
      // membership with `docKeySet` so unknown keys never land in the DB.
      for (const colKey of Object.keys(r)) {
        if (NON_DOC_COLUMNS.has(colKey)) continue;
        if (isCatalogSourceMetadataColumn(colKey)) continue;
        if (docKeySet.has(colKey)) {
          const { value, invalid } = parseDocCellValue((r as Record<string, unknown>)[colKey]);
          if (invalid) { invalidDocCells++; continue; }
          documentCells.push({
            documentType: colKey,
            mandatory: value === null ? null : value === "mandatory",
            sortOrder: docKeyOrder.get(colKey) ?? 9999,
          });
        } else {
          // Looks like a doc-column shape but unknown to the catalog.
          // Only flag it if the cell value PARSES as a doc marker
          // (mandatory/optional/yes/no/etc.). Random extra columns that
          // happen to be in the sheet but contain unrelated text would
          // otherwise spam the warning list with false positives.
          const v = (r as Record<string, unknown>)[colKey];
          const parsed = parseDocCellValue(v);
          if (parsed.value !== null || parsed.invalid) {
            unknownDocCols.add(colKey);
          }
        }
      }
      if (documentCells.length > 0) docColsByRowIdx.set(rowIdx, documentCells);
      const numeric = (value: unknown) => value === undefined || value === null || value === "" ? null : Number(value);
      const currency = typeof r.currency === "string" ? r.currency.trim().toUpperCase() : "";
      const hasAnyFee = ([r.tuitionFee, r.scholarship, r.applicationFee, r.enrollmentFee, r.adaptationFee, r.advancedFee, r.depositFee, r.serviceFeeAmount, r.discountedFee, r.languageFee, ...fullProgramFeeKeys.map(key => r[key])] as unknown[])
        .some(value => value !== undefined && value !== null && value !== "");
      if (hasAnyFee && !/^[A-Z]{3}$/.test(currency)) {
        skipReasons.push({ row: rowIdx + 2, reason: "currency is required for fee rows and must be a three-letter ISO code (for example PLN)" });
        return null;
      }
      rowIdxByParsedIdx.push(rowIdx);
      return {
        universityId: uid, name: String(r.name).trim(), description: r.description ?? null, degree: r.degree ?? null,
        field: r.field ?? null, language: r.language ?? null,
        duration: r.duration ?? null,
        tuitionFee: numeric(r.tuitionFee),
        ...readFullProgramFees(r),
        currency: currency || null,
        scholarship: numeric(r.scholarship),
        intakes: r.intakes ?? null, requirements: r.requirements ?? null, refundProcess: r.refundProcess ?? null,
        commissionRate: numeric(r.commissionRate),
        applicationFee: numeric(r.applicationFee),
        enrollmentFee: numeric(r.enrollmentFee),
        adaptationFee: numeric(r.adaptationFee),
        advancedFee: numeric(r.advancedFee),
        depositFee: numeric(r.depositFee),
        serviceFeeAmount: numeric(r.serviceFeeAmount),
        discountedFee: numeric(r.discountedFee),
        languageFee: numeric(r.languageFee),
        feeType: r.feeType ?? null,
        priceValidFrom: r.priceValidFrom || null,
        priceValidUntil: r.priceValidUntil || null,
        financeNotes: r.financeNotes || null,
        universityApplicationPeriodId: numeric(r.universityApplicationPeriodId),
        applicationsOpenOverrideAt: r.applicationsOpenOverrideAt || null,
        applicationDeadlineOverrideAt: r.applicationDeadlineOverrideAt || null,
        classesStartOverrideOn: r.classesStartOverrideOn || null,
        classesEndOverrideOn: r.classesEndOverrideOn || null,
        minGpa: r.minGpa ? Number(r.minGpa) : null,
        minLanguageScore: r.minLanguageScore ? Number(r.minLanguageScore) : null,
        quota: r.quota ? (isNaN(Number(r.quota)) || Math.round(Number(r.quota)) < 1 ? null : Math.round(Number(r.quota))) : null,
        isActive: r.isActive === false || (typeof r.isActive === "string" && ["no", "false", "0"].includes(r.isActive.toLowerCase().trim())) ? false : true,
        sourceMetadata: normalizeCatalogSourceMetadataFromRow("program", r),
      };
    }).filter(Boolean) as (typeof programsTable.$inferInsert)[];

    if (parsed.length === 0) {
      const sample = skipReasons.slice(0, 5).map(s => `row ${s.row}: ${s.reason}`).join("; ");
      const more = skipReasons.length > 5 ? ` (+${skipReasons.length - 5} more)` : "";
      throw new ProgramImportReviewError(400, `No valid rows imported. ${sample}${more}`);
    }

    const universityIds = [...new Set(parsed.map(row => row.universityId))];
    const existingPrograms = await tx.select({ id: programsTable.id, universityId: programsTable.universityId,
      name: programsTable.name, degree: programsTable.degree, language: programsTable.language,
    }).from(programsTable).where(inArray(programsTable.universityId, universityIds)).orderBy(asc(programsTable.id));
    const existingMap = new Map<string, number>();
    for (const p of existingPrograms) {
      const key = programImportIdentity(p.universityId, p);
      existingMap.set(key, p.id);
    }

    let insertedCount = 0;
    let updatedCount = 0;
    const toInsert: typeof parsed = [];
    const insertRowIdxs: number[] = [];
    const docsToReplace = new Map<number, DocumentCell[]>();
    const docKeysToDelete: { program_id: number; document_type: string }[] = [];

    const seenKeys = new Set<string>();
    for (let i = 0; i < parsed.length; i++) {
      const val = parsed[i];
      const origRowIdx = rowIdxByParsedIdx[i] ?? i;
      const key = programImportIdentity(val.universityId, val);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const existingId = existingMap.get(key);
      if (existingId) {
        const { universityId: _uid, sourceMetadata, ...fields } = val;
        const input = normalizedRows[origRowIdx];
        const updates = Object.fromEntries(Object.entries(fields).filter(([key]) => Object.hasOwn(input, key)
          && (!fullProgramFeeKeys.some(fullProgramKey => fullProgramKey === key) || !isBlankProgramFee(input[key]))));
        await tx.update(programsTable).set({
          ...updates,
          ...(sourceMetadata && Object.keys(sourceMetadata).length > 0
            ? { sourceMetadata: sql`${programsTable.sourceMetadata} || ${JSON.stringify(sourceMetadata)}::jsonb` }
            : {}),
          updatedAt: new Date(),
        }).where(eq(programsTable.id, existingId));
        updatedCount++;
        const documentCells = docColsByRowIdx.get(origRowIdx);
        if (documentCells) {
          docsToReplace.set(existingId, documentCells);
          for (const cell of documentCells) docKeysToDelete.push({ program_id: existingId, document_type: cell.documentType });
        }
      } else {
        toInsert.push(val);
        insertRowIdxs.push(origRowIdx);
      }
    }

    // Postgres bind-parameter limit is 32767 (16-bit). For 7000+ row imports,
    // a single INSERT...VALUES blows past this, so we chunk all bulk writes.
    // ~22 cols × 500 rows = 11000 params, well under the limit.
    const INSERT_CHUNK = 500;

    if (toInsert.length > 0) {
      const allInserted: { id: number }[] = [];
      for (let off = 0; off < toInsert.length; off += INSERT_CHUNK) {
        const slice = toInsert.slice(off, off + INSERT_CHUNK);
        const inserted = await tx.insert(programsTable).values(slice).returning({ id: programsTable.id });
        allInserted.push(...inserted);
      }
      insertedCount = allInserted.length;
      allInserted.forEach((p, idx) => {
        const origRowIdx = insertRowIdxs[idx];
        const documentCells = docColsByRowIdx.get(origRowIdx);
        if (documentCells) docsToReplace.set(p.id, documentCells);
      });
    }

    if (docsToReplace.size > 0) {
      const deleteChunkSize = 5000;
      for (let offset = 0; offset < docKeysToDelete.length; offset += deleteChunkSize) {
        const providedCells = JSON.stringify(docKeysToDelete.slice(offset, offset + deleteChunkSize));
        await tx.execute(sql`
          DELETE FROM ${programDocumentRequirementsTable} AS requirement
          USING jsonb_to_recordset(${providedCells}::jsonb) AS provided(program_id integer, document_type text)
          WHERE requirement.program_id = provided.program_id AND requirement.document_type = provided.document_type
        `);
      }
      const allDocRows: { programId: number; documentType: string; mandatory: boolean; sortOrder: number }[] = [];
      for (const [pid, docs] of docsToReplace.entries()) {
        for (const d of docs) {
          if (d.mandatory !== null) {
            allDocRows.push({ programId: pid, documentType: d.documentType, mandatory: d.mandatory, sortOrder: d.sortOrder });
          }
        }
      }
      if (allDocRows.length > 0) {
        // 4 cols × 1000 rows = 4000 params per chunk.
        const DOC_CHUNK = 1000;
        for (let off = 0; off < allDocRows.length; off += DOC_CHUNK) {
          await tx.insert(programDocumentRequirementsTable)
            .values(allDocRows.slice(off, off + DOC_CHUNK));
        }
      }
    }

    const unknownDocColumns = [...unknownDocCols].sort();
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id, action: "bulk_import_programs", resource: "program",
      changes: JSON.stringify({ inserted: insertedCount, updated: updatedCount, docsTouched: docsToReplace.size, invalidDocCells }),
      ipAddress: req.ip ?? null,
    });
    return {
      inserted: insertedCount, updated: updatedCount,
      skipped: rows.length - parsed.length, docsTouched: docsToReplace.size, invalidDocCells,
      unknownDocColumns, createdUniversities,
      ...(unknownDocColumns.length > 0
        ? { unknownDocColumnsMessage: `Tanımsız belge sütunları (katalogda yok, atlandı): ${unknownDocColumns.join(", ")}` }
        : {}),
    };
  });
  invalidatePublicCatalogRenderCache({ entityType: "catalog" });
  invalidatePublicWebDiscoveryCache();
  res.json(result);
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) throw error;
    if (error instanceof ProgramImportReviewError) { res.status(error.status).json({ error: error.message }); return; }
    console.error("[programs/bulk] database write failed");
    res.status(500).json({ error: "Bulk import failed" });
  }
});

/* ─── CATALOG OPTIONS ──────────────────────────────────────── */

const VALID_CATEGORIES: readonly string[] = catalogOptionCategories;
const examCatalogues = { exams: { parse: examRule, defaults: EXAM_DEFAULTS },
  academic_exams: { parse: academicExamRule, defaults: ACADEMIC_EXAM_DEFAULTS } } as const;
const examCatalogueCategory = (category: unknown): category is keyof typeof examCatalogues => category === "exams" || category === "academic_exams";

router.get("/catalog-options", async (_req, res): Promise<void> => {
  const data = await db.select().from(catalogOptionsTable).orderBy(asc(catalogOptionsTable.category), asc(catalogOptionsTable.sortOrder));
  const grouped: Record<string, typeof data> = {};
  for (const row of data) {
    if (!grouped[row.category]) grouped[row.category] = [];
    grouped[row.category].push(row);
  }
  res.json({ data, grouped });
});

router.post("/catalog-options/grading-systems/defaults", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async(req,res):Promise<void>=>{
  const added=await db.transaction(async tx=>{
    await lockWriteActor(tx, req, ["catalog.edit"]);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(61742,931)`);
    const current=await tx.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"grading_systems"));
    let count=0;
    for(const [i,entry] of GRADE_DEFAULTS.entries()){
      if(current.some(o=>gradeRule(o.metadata)?.scale===entry.metadata.scale))continue;
      await tx.insert(catalogOptionsTable).values({category:"grading_systems",value:entry.value,metadata:entry.metadata,sortOrder:i+1});count++;
    }
    const auditResult = await (count);
    await writeAuditInTransaction(tx, req.user!.id, "seed_grading_systems", "catalog_option", undefined, {added:auditResult}, req.ip);
    return auditResult;
  });

  res.json({added});
});

// Add missing official defaults only; never rewrite an administrator's rule or existing score.
router.post("/catalog-options/:category/defaults", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const { category } = req.params;
  if (!examCatalogueCategory(category)) { res.status(404).json({ error: "Exam catalogue not found" }); return; }
  const { parse, defaults } = examCatalogues[category];
  const count = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.edit"]);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(61742, 930)`);
    const current = await tx.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,category));
    const codes = new Set(current.map(o => parse(o.metadata)?.code));
    let added=0;
    for (const [i,entry] of defaults.entries()) {
      if(codes.has(entry.metadata.code)) continue;
      await tx.insert(catalogOptionsTable).values({category,value:entry.value,metadata:entry.metadata,sortOrder:i+1});
      added++;
    }
    const auditResult = await (added);
    await writeAuditInTransaction(tx, req.user!.id, "seed_exam_catalog", "catalog_option", undefined, {added:auditResult}, req.ip);
    return auditResult;
  });

  res.json({added:count});
});

router.post("/catalog-options", crmAction("catalog.create"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const category = catalogOptionCategories.find(key => key === req.body?.category);
  if (!category) { res.status(400).json({ error: "Invalid category" }); return; }
  try {
    const option = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.create"]);
    return createCatalogOption(tx, category, req.body, { id: req.user!.id, ip: req.ip });
  });
    invalidateCatalogOptionViews(option.category);
    res.status(201).json(option);
  } catch (error) {
    if (!(error instanceof CatalogOptionWriteError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

router.patch("/catalog-options/:id", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) { res.status(404).json({ error: "Not found" }); return; }
  try {
    const option = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.edit"]);
    return updateCatalogOption(tx, id, req.body, { id: req.user!.id, ip: req.ip });
  });
    invalidateCatalogOptionViews(option.category);
    res.json(option);
  } catch (error) {
    if (!(error instanceof CatalogOptionWriteError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

/* ─── Usage / orphan tooling for documents & degree catalog options ─────
 *
 * Belge tipi (catalog_options where category='documents') ve akademik
 * derece (category='degree') seçenekleri sistemde başka tablolardan
 * referans alıyor:
 *   - program_document_requirements.document_type (text, FK yok)
 *   - degree_document_requirements.document_type   (text, FK yok)
 *   - degree_document_requirements.catalog_option_id (FK CASCADE — sessiz
 *     veri kaybı riski; bu yüzden silmeden önce burada uyarıyoruz)
 *
 * `RESTRICT` davranışını uygulama katmanında uyguluyoruz: önce referans
 * sayımı, varsa 409 + nerede kullanıldığını söyleyen payload. CASCADE
 * istemiyoruz çünkü 47 programın zorunlu belgesinin sessizce silinmesi
 * domain için kabul edilemez.
 *
 * `getDocumentUsage()` belge anahtarı için, `getDegreeUsage()` derece
 * option id'si için kullanılır; yetim taraması da bu helper'lara dayanır.
 * ─────────────────────────────────────────────────────────────────────── */

type DocumentUsage = {
  programs: { id: number; name: string; universityName: string; mandatory: boolean }[];
  degrees: { id: number; value: string; mandatory: boolean }[];
  totals: { programs: number; degrees: number; total: number };
};

// Accepts an optional drizzle transaction client so the delete handler can
// read usage on the same snapshot/locks as its FOR UPDATE; outside a tx
// (proactive usage, orphan scan) the default `db` client is fine.
type DbOrTx = typeof db;
async function getDocumentUsage(documentType: string, dbx: DbOrTx = db): Promise<DocumentUsage> {
  const programRows = await dbx
    .select({
      id: programsTable.id,
      name: programsTable.name,
      universityName: universitiesTable.name,
      mandatory: programDocumentRequirementsTable.mandatory,
    })
    .from(programDocumentRequirementsTable)
    .innerJoin(programsTable, eq(programDocumentRequirementsTable.programId, programsTable.id))
    .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .where(eq(programDocumentRequirementsTable.documentType, documentType))
    .orderBy(asc(universitiesTable.name), asc(programsTable.name));

  const degreeRows = await dbx
    .select({
      id: catalogOptionsTable.id,
      value: catalogOptionsTable.value,
      mandatory: degreeDocumentRequirementsTable.mandatory,
    })
    .from(degreeDocumentRequirementsTable)
    .innerJoin(catalogOptionsTable, eq(degreeDocumentRequirementsTable.catalogOptionId, catalogOptionsTable.id))
    .where(eq(degreeDocumentRequirementsTable.documentType, documentType))
    .orderBy(asc(catalogOptionsTable.value));

  return {
    programs: programRows,
    degrees: degreeRows,
    totals: {
      programs: programRows.length,
      degrees: degreeRows.length,
      total: programRows.length + degreeRows.length,
    },
  };
}

type DegreeUsage = {
  documents: { documentType: string; mandatory: boolean; sortOrder: number }[];
  totals: { documents: number };
};

async function getDegreeUsage(catalogOptionId: number, dbx: DbOrTx = db): Promise<DegreeUsage> {
  const rows = await dbx
    .select({
      documentType: degreeDocumentRequirementsTable.documentType,
      mandatory: degreeDocumentRequirementsTable.mandatory,
      sortOrder: degreeDocumentRequirementsTable.sortOrder,
    })
    .from(degreeDocumentRequirementsTable)
    .where(eq(degreeDocumentRequirementsTable.catalogOptionId, catalogOptionId))
    .orderBy(asc(degreeDocumentRequirementsTable.sortOrder));
  return { documents: rows, totals: { documents: rows.length } };
}

// GET /api/catalog-options/:id/usage — proactive lookup for the UI so
// admins see "kullanılıyor mu?" before they even click delete.
router.get("/catalog-options/:id/usage", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (Number.isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [opt] = await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.id, id));
  if (!opt) { res.status(404).json({ error: "Not found" }); return; }
  if (opt.category === "documents") {
    const usage = await getDocumentUsage(opt.value);
    res.json({ category: opt.category, value: opt.value, ...usage });
    return;
  }
  if (opt.category === "degree") {
    const usage = await getDegreeUsage(opt.id);
    res.json({ category: opt.category, value: opt.value, ...usage });
    return;
  }
  res.json({ category: opt.category, value: opt.value, totals: { total: 0 } });
});

// GET /api/catalog-options/orphans?category=documents
// Lists document_type values that are referenced by program / degree
// requirements but no longer exist in catalog_options (any active state).
// Includes a usage breakdown per orphan so the admin can decide whether to
// purge the references or restore the catalog entry.
router.get("/catalog-options/orphans", crmAction("catalog.view", "course_finder.access", "applications.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const category = String(req.query.category || "documents");
  if (category !== "documents") {
    // Degree orphans don't exist: degree_document_requirements.catalog_option_id
    // is FK ON DELETE CASCADE, so a deleted degree takes its rows with it.
    // We surface an empty list for forward-compat with the UI.
    res.json({ category, orphans: [] });
    return;
  }

  const validValuesRows = await db
    .select({ value: catalogOptionsTable.value })
    .from(catalogOptionsTable)
    .where(eq(catalogOptionsTable.category, "documents"));
  const validValues = validValuesRows.map((r) => r.value);

  const fromPrograms = await db
    .select({ documentType: programDocumentRequirementsTable.documentType })
    .from(programDocumentRequirementsTable)
    .where(validValues.length > 0
      ? notInArray(programDocumentRequirementsTable.documentType, validValues)
      : isNotNull(programDocumentRequirementsTable.documentType));

  const fromDegrees = await db
    .select({ documentType: degreeDocumentRequirementsTable.documentType })
    .from(degreeDocumentRequirementsTable)
    .where(validValues.length > 0
      ? notInArray(degreeDocumentRequirementsTable.documentType, validValues)
      : isNotNull(degreeDocumentRequirementsTable.documentType));

  const orphanKeys = Array.from(new Set([
    ...fromPrograms.map((r) => r.documentType),
    ...fromDegrees.map((r) => r.documentType),
  ])).sort();

  const orphans = await Promise.all(orphanKeys.map(async (key) => {
    const usage = await getDocumentUsage(key);
    return {
      documentType: key,
      programCount: usage.totals.programs,
      degreeCount: usage.totals.degrees,
      total: usage.totals.total,
    };
  }));

  res.json({ category, orphans });
});

// POST /api/catalog-options/orphans/cleanup
// Body: { documentType, action: "delete_refs" | "restore_to_catalog" }
//   delete_refs       → drop the orphan rows from both requirement tables
//   restore_to_catalog → re-insert the document_type as a (humanised) entry
//                        in catalog_options so existing program/degree
//                        config keeps working.
router.post("/catalog-options/orphans/cleanup", crmAction("catalog.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const { documentType, action } = (req.body || {}) as { documentType?: unknown; action?: unknown };
  if (typeof documentType !== "string" || !documentType.trim()) {
    res.status(400).json({ error: "documentType is required" }); return;
  }
  const key = documentType.trim();
  // Reuse the embed-widget key whitelist so we can't pass shady payloads
  // (incl. __proto__) through this endpoint.
  if (!/^[a-z0-9_\-]{1,64}$/i.test(key)
      || /^(?:__proto__|constructor|prototype)$/i.test(key)) {
    res.status(400).json({ error: "Invalid document type key" }); return;
  }
  if (action !== "delete_refs" && action !== "restore_to_catalog") {
    res.status(400).json({ error: "action must be delete_refs or restore_to_catalog" }); return;
  }

  if (action === "delete_refs") {
    // Orphan-only guard: this endpoint exists to clean up references to
    // catalog entries that no longer exist. If the document_type is still
    // a live catalog option, refuse — otherwise a privileged user with
    // direct API access could wipe legitimate program/degree requirements
    // for an in-use document type. UI only exposes orphan keys, but the
    // API contract must be tight too.
    let removed = 0;
    let conflict = false;
    await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      const [live] = await tx.select({ id: catalogOptionsTable.id })
        .from(catalogOptionsTable)
        .where(and(eq(catalogOptionsTable.category, "documents"), eq(catalogOptionsTable.value, key)))
        .for("update");
      if (live) { conflict = true; return; }
      const p = await tx.delete(programDocumentRequirementsTable)
        .where(eq(programDocumentRequirementsTable.documentType, key))
        .returning({ id: programDocumentRequirementsTable.id });
      const d = await tx.delete(degreeDocumentRequirementsTable)
        .where(eq(degreeDocumentRequirementsTable.documentType, key))
        .returning({ id: degreeDocumentRequirementsTable.id });
      removed = p.length + d.length;
    });
    if (conflict) {
      res.status(409).json({
        error: "not_orphan",
        message: "Bu belge tipi hâlâ katalogda mevcut; önce katalog seçeneğini silin veya pasife alın.",
        documentType: key,
      });
      return;
    }
    await logAudit(req.user!.id, "cleanup_orphan_document_refs", "catalog_option", undefined, { documentType: key, removed }, req.ip);
    res.json({ ok: true, action, documentType: key, removed });
    return;
  }

  // restore_to_catalog: don't clobber an existing entry if one is somehow
  // already there (race with another admin); re-activate it instead.
  const [existing] = await db.select().from(catalogOptionsTable)
    .where(and(eq(catalogOptionsTable.category, "documents"), eq(catalogOptionsTable.value, key)));
  if (existing) {
    if (!existing.isActive) {
      await db.transaction(async tx => {
        await lockWriteActor(tx, req, ["catalog.edit"]);
        return tx.update(catalogOptionsTable).set({ isActive: true }).where(eq(catalogOptionsTable.id, existing.id))
      });
    }
    invalidateDocCatalogCache();
    await logAudit(req.user!.id, "restore_orphan_document_to_catalog", "catalog_option", existing.id, { documentType: key, reactivated: !existing.isActive }, req.ip);
    res.json({ ok: true, action, documentType: key, restoredId: existing.id });
    return;
  }

  const humanised = key
    .replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()
    .split(" ").map((w) => w ? w[0].toUpperCase() + w.slice(1) : w).join(" ");
  const [opt] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["catalog.edit"]);
    const [opt] = await tx.insert(catalogOptionsTable).values({
    category: "documents",
    value: key,
    sortOrder: 9999,
    metadata: { label: humanised, icon: "📎", accept: ".pdf,.jpg,.jpeg,.png" },
  } as never).returning();
    await writeAuditInTransaction(tx, req.user!.id, "restore_orphan_document_to_catalog", "catalog_option", opt.id, { documentType: key, created: true }, req.ip);
    return [opt];
  });
  invalidateDocCatalogCache();

  res.json({ ok: true, action, documentType: key, restoredId: opt.id });
});

router.delete("/catalog-options/:id", crmAction("catalog.delete"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (Number.isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const [exam] = await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.id,id));
  if(examCatalogueCategory(exam?.category)||exam?.category==="grading_systems"){res.status(409).json({error:"Deactivate an exam instead of deleting its historical scale"});return;}

  // Atomic check + delete: a previous version did `select → check → delete`
  // as separate statements, which left a TOCTOU window where a concurrent
  // staff request could insert a new requirement row between the check and
  // the delete. For category='degree', this is particularly bad because
  // degree_document_requirements.catalog_option_id is FK ON DELETE CASCADE,
  // so the racing row would be silently wiped.
  //
  // Fix:
  // 1) Wrap everything in a single transaction.
  // 2) SELECT ... FOR UPDATE on the catalog_options row. For 'degree' this
  //    is the FK parent, so PG blocks concurrent INSERT into
  //    degree_document_requirements (which needs FOR KEY SHARE on the
  //    parent) until we commit. For 'documents' there's no FK; we still
  //    serialise admin-initiated mutations on the same option and accept
  //    the small remaining race against staff inserts of new program
  //    requirements (the orphan scanner is the safety net for that case).
  type CurrencyUsage = {
    programs: number;
    commissions: number;
    serviceFees: number;
    total: number;
  };
  type BlockedReason =
    | { kind: "documents"; usage: DocumentUsage }
    | { kind: "degree"; usage: DegreeUsage }
    | { kind: "currency"; usage: CurrencyUsage };

  let opt: typeof catalogOptionsTable.$inferSelect | undefined;
  let blocked: BlockedReason | null = null;

  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["catalog.delete"]);
    const [row] = await tx
      .select()
      .from(catalogOptionsTable)
      .where(eq(catalogOptionsTable.id, id))
      .for("update");
    if (!row) return; // already gone — idempotent
    opt = row;

    if (row.category === "documents") {
      const usage = await getDocumentUsage(row.value, tx as unknown as DbOrTx);
      if (usage.totals.total > 0) { blocked = { kind: "documents", usage }; return; }
    } else if (row.category === "degree") {
      const usage = await getDegreeUsage(row.id, tx as unknown as DbOrTx);
      if (usage.totals.documents > 0) { blocked = { kind: "degree", usage }; return; }
    } else if (row.category === "currency") {
      const code = String(row.value).toUpperCase();
      const { commissionsTable, serviceFeesTable } = await import("@workspace/db");
      const [pRow] = await tx.select({ c: sql<number>`count(*)` }).from(programsTable)
        .where(sql`upper(${programsTable.currency}) = ${code}`);
      const [cRow] = await tx.select({ c: sql<number>`count(*)` }).from(commissionsTable)
        .where(sql`upper(${commissionsTable.currency}) = ${code}`);
      const [sRow] = await tx.select({ c: sql<number>`count(*)` }).from(serviceFeesTable)
        .where(sql`upper(${serviceFeesTable.currency}) = ${code}`);
      const programs = Number(pRow?.c ?? 0);
      const commissions = Number(cRow?.c ?? 0);
      const serviceFees = Number(sRow?.c ?? 0);
      const total = programs + commissions + serviceFees;
      if (total > 0) { blocked = { kind: "currency", usage: { programs, commissions, serviceFees, total } }; return; }
    }

    await tx.delete(catalogOptionsTable).where(eq(catalogOptionsTable.id, id));
    await writeAuditInTransaction(tx,req.user!.id,"delete_catalog_option","catalog_option",id,{category:row.category,value:row.value},req.ip);
  });

  if (!opt) { res.sendStatus(204); return; }

  const b = blocked as (BlockedReason | null);
  if (b) {
    await logAudit(req.user!.id, "delete_catalog_option_blocked", "catalog_option", id, {
      category: opt.category, value: opt.value,
      totals: b.kind === "currency" ? b.usage : b.usage.totals,
    }, req.ip);
    if (b.kind === "documents") {
      res.status(409).json({
        error: "in_use",
        message: "Bu belge tipi şu programlarda veya derecelerde kullanılıyor. Önce buralardan kaldırın, sonra silmeyi tekrar deneyin.",
        category: opt.category,
        value: opt.value,
        ...b.usage,
      });
    } else if (b.kind === "degree") {
      res.status(409).json({
        error: "in_use",
        message: "Bu dereceye bağlı belge gereksinimleri var. Önce bunları temizleyin, sonra silmeyi tekrar deneyin.",
        category: opt.category,
        value: opt.value,
        ...b.usage,
      });
    } else {
      const u = b.usage;
      const parts: string[] = [];
      if (u.programs > 0) parts.push(`${u.programs} program`);
      if (u.commissions > 0) parts.push(`${u.commissions} komisyon`);
      if (u.serviceFees > 0) parts.push(`${u.serviceFees} hizmet bedeli`);
      res.status(409).json({
        error: "in_use",
        message: `Bu para birimi (${opt.value}) ${parts.join(", ")} kaydında kullanılıyor. Önce bu kayıtların para birimini değiştirin, sonra silmeyi tekrar deneyin.`,
        category: opt.category,
        value: opt.value,
        usage: u,
      });
    }
    return;
  }


  invalidateCatalogOptionViews(opt.category);
  res.sendStatus(204);
});

export default router;
