import { courseFinderTuitionForPeriod, fullProgramFeeColumns } from "../lib/programFullFees";
import { lockWriteActor } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import { crmRequired, crmStudentTarget } from "../lib/crmCeiling";
import { lockIntakeActor, handleWriteAuthorityError } from "../lib/writeAuthority";
import { requireActiveBranch, requireBranchLinks } from "../lib/branchAssignment";
import { applicantNationalityContext, courseFinderNationalityScope, NationalitySearchError } from "../lib/courseFinderNationality";
import { currentApplicationAgencyAuthority } from "../lib/applicationAgencyAuthority";
import { respondApplicationEligibilityProblem } from "../lib/applicationEligibilityErrors";
import { assessStudentApplicationEligibility, assertReviewableApplicationIntent } from "../lib/applicationEligibilityRepository";
import { applicationIntentStage, recordApplicationEligibility } from "../lib/applicationEligibilityReceipt";
import { applicationCommandIdentity, parseApplicationIdempotencyKey, positiveApplicationCommandId } from "../lib/applicationCommandIdentity";
import { Router, type IRouter, type Request } from "express";
import { createHash } from "node:crypto";
import { parseCourseFinderDetailContext } from "../lib/courseFinderDetailContext";
import { readIndexableUniversityProgramIds } from "../lib/publicWebDiscoveryReadModel";
import { parsePublicWebInternalLinkMode } from "../lib/publicCatalogRouteContract";
import { readPublicCatalogPrices } from "../lib/publicCatalogPriceReadModel";
import { programWithCurrentPublicFees, projectPublicTuition } from "../lib/publicCatalogTuition";
import { getPublicCatalogCacheGeneration, invalidatePublicCatalogRenderCache } from "../lib/publicCatalogRenderReadModel";
import { db, programsTable, programTranslationsTable, universitiesTable, countriesTable, wishlistsTable, applicationsTable, commissionsTable, serviceFeesTable, studentsTable, pipelineStagesTable, settingsTable, documentsTable, auditLogsTable, catalogOptionsTable, applicationCreationRequestsTable, agentsTable } from "@workspace/db";
import { eq, ne, ilike, sql, and, inArray, isNull, desc, or, type SQL } from "drizzle-orm";
import { loadUniversityTypeCatalog, resolveUniversityType, universityTypeFilter } from "../lib/universityTypeCatalog";
import { requireAuth, requireRole, requireAgentStaffPermission, logAudit } from "../lib/auth";
import { STAFF_ROLES, AGENT_ROLES, ADMIN_ROLES, isAgentRole } from "../lib/roles";
import { usersTable } from "@workspace/db";
import { splitEvenMoneyInstallments } from "../lib/moneyInstallments";
import { resolveAgentCommission } from "../lib/agentCommission";
import { getCurrentSeason, isSeason, resolveRecordSeason } from "../lib/season";
import { checkMandatoryDocsForStudent } from "../lib/mandatoryDocs.js";
import { enqueueOnStageChange, maybeEnqueuePortalSubmission } from "../lib/portalAutoTrigger.js";
import {
  buildPortalDraftPreflightError,
  prepareRoutedPortalDraftPreflight,
} from "../lib/portalDraftPreflight.js";
import { currentMemberSwitches, getEffectivePermissionSet } from "../lib/permissions";
import { getAgentVisibleIds } from "../lib/agentVisibility";
import { getVisibleBranchIds } from "../lib/branchScope";
import { getDocLabel } from "../lib/docNaming";
import {
  normalizeCourseFinderCurrency,
  courseFinderUniversityLogoUrl,
  sanitizeCourseFinderProgram,
} from "../lib/courseFinderVisibility";
import { courseFinderFilterCacheKey, parseCourseFinderFilters } from "../lib/courseFinderFilterCache";
import {
  courseFinderListCacheKey,
  courseFinderVisibilityCacheKey,
} from "../lib/courseFinderListCache";
import { parseCourseFinderPagination } from "../lib/courseFinderPagination";
import {
  canonicalCourseFinderStudyLevels,
  courseFinderStudyLevelSearchValues,
} from "../lib/courseFinderStudyLevels";
import {
  publicCatalogPolicyCacheKey,
  type PublicCatalogPolicy,
} from "../lib/publicCatalogPolicy";
import {
  addPublicCatalogConditions,
  clearPublicCatalogPolicyCache,
  getPublicCatalogPolicy,
} from "../lib/publicCatalogQueryPolicy";
import {
  normaliseCountryRules,
  normaliseStringList,
} from "../lib/publicCatalogPolicy";
import { coalesceRead } from "../lib/readPathCoalescing";
import { normalizeProgramLocale } from "../lib/programTranslationContract";
import { publicCatalogPath } from "../lib/publicCatalogRouteContract";

const router: IRouter = Router();

async function detailReadScope(query: Record<string, unknown>) {
  const universityId = parseCourseFinderDetailContext(query);
  if (universityId === null) return null;
  const locale = normalizeProgramLocale(query.locale);
  const mode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);
  const ids = mode === "published" ? await readIndexableUniversityProgramIds({ universityId, locale }) : null;
  const eligibility = ids === null ? undefined : ids.length ? inArray(programsTable.id, ids) : sql`false`;
  const key = `detail:${universityId}:${locale}:${mode}:${createHash("sha256").update(JSON.stringify(ids)).digest("hex")}`;
  return { universityId, eligibility, key };
}

const COURSE_FINDER_FILTER_CACHE_TTL_MS = 45_000;
const COURSE_FINDER_FILTER_CACHE_MAX = 100;
const COURSE_FINDER_LIST_CACHE_TTL_MS = 15_000;
const COURSE_FINDER_LIST_CACHE_MAX = 200;
const courseFinderFilterCache = new Map<
  string,
  { expiresAt: number; value: CourseFinderFilterPayload }
>();
type CourseFinderListPayload = {
  data: any[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};
const courseFinderListCache = new Map<
  string,
  { expiresAt: number; value: CourseFinderListPayload }
>();
function isInternalCourseFinderRequest(req: Request): boolean {
  const role = req.user?.role;
  return Boolean(role && ([...STAFF_ROLES, ...AGENT_ROLES] as string[]).includes(role));
}

async function resolveCourseFinderPolicy(req: Request, publicDetail: boolean): Promise<PublicCatalogPolicy | null> {
  if (!publicDetail && isInternalCourseFinderRequest(req)) return null;
  return getPublicCatalogPolicy();
}

const medicineDentistrySubjects = String.raw`\m(medicine|dentistry|dental|orthodontics|periodont(ology|ics)|endodontics|pedodontics|maxillofacial|anatomy|histology|oncology|medical (biology|biochemistry|genetics|microbiology|pharmacology)|t[ıi]p|di[şs] hekimli[ğg]i|mbbs|mbchb)\M`;
const separateHealthProfessions = String.raw`\m(nursing|psychology|pharmacy|pharmaceutical|assist(ant|ance)|hem[şs]irelik|psikoloji|eczac[ıi]l[ıi]k)\M`;

function programmeCollectionCondition(collection: string | undefined) {
  if (collection !== "medicine-dentistry") return undefined;
  // The broader Medicine category also contains nursing, psychology and pharmacy.
  return sql`${programsTable.name} !~* ${separateHealthProfessions}
    AND (${programsTable.name} ~* ${medicineDentistrySubjects} OR lower(${programsTable.field}) = 'dentistry')`;
}

type CourseFinderFilterPayload = {
  countries: string[];
  cities: string[];
  universityTypes: string[];
  universities: Array<{ id: number; name: string }>;
  degrees: string[];
  languages: string[];
  fields: string[];
  feeRange: { min: number; max: number };
};

function cacheCourseFinderFilters(
  key: string,
  value: CourseFinderFilterPayload,
): void {
  const now = Date.now();
  for (const [candidate, entry] of courseFinderFilterCache) {
    if (entry.expiresAt <= now) courseFinderFilterCache.delete(candidate);
  }
  if (courseFinderFilterCache.size >= COURSE_FINDER_FILTER_CACHE_MAX) {
    const oldest = courseFinderFilterCache.keys().next().value;
    if (oldest !== undefined) courseFinderFilterCache.delete(oldest);
  }
  courseFinderFilterCache.set(key, {
    expiresAt: now + COURSE_FINDER_FILTER_CACHE_TTL_MS,
    value,
  });
}

function cacheCourseFinderList(
  key: string,
  value: CourseFinderListPayload,
): void {
  const now = Date.now();
  for (const [candidate, entry] of courseFinderListCache) {
    if (entry.expiresAt <= now) courseFinderListCache.delete(candidate);
  }
  if (courseFinderListCache.size >= COURSE_FINDER_LIST_CACHE_MAX) {
    const oldest = courseFinderListCache.keys().next().value;
    if (oldest !== undefined) courseFinderListCache.delete(oldest);
  }
  courseFinderListCache.set(key, {
    expiresAt: now + COURSE_FINDER_LIST_CACHE_TTL_MS,
    value,
  });
}

/**
 * Escape PostgreSQL LIKE/ILIKE pattern metacharacters so user-supplied
 * search input is matched literally. Without this, characters like `%`
 * and `_` are interpreted as wildcards (e.g. searching `50%` would match
 * everything starting with "50").
 */
function escapeLikePattern(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/**
 * Parse a query-string number safely. Returns null for NaN, Infinity, or
 * negative values so the caller can skip the filter instead of injecting
 * `NaN` into the SQL (which Postgres rejects with a 500).
 */
function parseNonNegativeInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

router.get("/course-finder/applicant-context", crmAction("optional.catalog"), async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  try { res.json(await applicantNationalityContext(req)); }
  catch (error) {
    if (error instanceof NationalitySearchError) { res.status(error.status).json({ error: error.code }); return; }
    res.status(500).json({ error: "APPLICANT_CONTEXT_UNAVAILABLE" });
  }
});

router.get("/course-finder", crmAction("optional.catalog"), async (req, res): Promise<void> => {
  const filters = parseCourseFinderFilters(req.query);
  if (!filters) { res.status(400).json({ error: "INVALID_COURSE_FINDER_FILTERS" }); return; }
  let nationalityScope: Awaited<ReturnType<typeof courseFinderNationalityScope>>;
  try { nationalityScope = await courseFinderNationalityScope(req); }
  catch (error) {
    if (error instanceof NationalitySearchError) { res.status(error.status).json({ error: error.code }); return; }
    res.status(500).json({ error: "APPLICANT_CONTEXT_UNAVAILABLE" }); return;
  }
  try { parseCourseFinderDetailContext(req.query); } catch {
    res.status(400).json({ error: "INVALID_DETAIL_UNIVERSITY_CONTEXT" }); return;
  }
  const detailScope = await detailReadScope(req.query);
  const { country, city, universityType, universityId, programId, level, language, locale, field, search, intake, universityStatus, feeMin, feeMax, feePeriod, enrollmentFee, sort, page, limit, scope, publicCollection } = filters;
  // Country and city detail templates also request scope=public. They need the
  // same verified/legacy public tuition projection as a university detail,
  // without inheriting any staff-only fee or contact visibility.
  const publicDetailRequest = detailScope !== null || scope?.toLowerCase() === "public";
  const contentLocale = normalizeProgramLocale(locale);
  const localizedProgramName = sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`;
  // Cap at 500 (was 1000). Lowering further requires StudentDetail.tsx:319
  // to be paginated — currently it requests `limit=500` for a single
  // university's program list. Invalid values fall back safely instead of
  // passing NaN to LIMIT/OFFSET and destabilising the API process.
  const pagination = parseCourseFinderPagination(page, limit);
  const pageNum = pagination.page;
  const limitNum = detailScope ? Math.min(pagination.limit, 64) : pagination.limit;
  const offset = detailScope ? (pageNum - 1) * limitNum : pagination.offset;

  const intakeSearch = typeof intake === "string" ? intake.trim().slice(0, 300) : "";
  const statusFilter = universityStatus === "open" || universityStatus === "closed" ? universityStatus : undefined;
  const conditions = [eq(programsTable.isActive, true)];
  if (nationalityScope?.condition) conditions.push(nationalityScope.condition);
  const publicPolicy = await resolveCourseFinderPolicy(req, publicDetailRequest);
  addPublicCatalogConditions(conditions, publicPolicy);
  const collectionCondition = programmeCollectionCondition(publicCollection);
  if (collectionCondition) conditions.push(collectionCondition);
  if (detailScope?.eligibility) conditions.push(detailScope.eligibility);
  if (programId) {
    const pid = parseInt(programId, 10);
    if (!isNaN(pid)) conditions.push(eq(programsTable.id, pid));
  }
  if (country) {
    const vals = country.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(eq(universitiesTable.country, vals[0]));
    else if (vals.length > 1) conditions.push(inArray(universitiesTable.country, vals));
  }
  if (city) {
    const vals = city.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(eq(universitiesTable.city, vals[0]));
    else if (vals.length > 1) conditions.push(inArray(universitiesTable.city, vals));
  }
  if (universityId) {
    const vals = universityId.split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
    if (vals.length === 1) conditions.push(eq(programsTable.universityId, vals[0]));
    else if (vals.length > 1) conditions.push(inArray(programsTable.universityId, vals));
  }
  if (level) {
    const vals = courseFinderStudyLevelSearchValues(
      level.split(",").map(s => s.trim()).filter(Boolean),
    );
    if (vals.length === 1) conditions.push(ilike(programsTable.degree, `%${vals[0]}%`));
    else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(programsTable.degree, `%${v}%`)))!);
  }
  if (language) {
    const vals = language.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(ilike(programsTable.language, vals[0]));
    else if (vals.length > 1) conditions.push(inArray(programsTable.language, vals));
  }
  if (field) {
    const vals = field.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(ilike(programsTable.field, vals[0]));
    else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(programsTable.field, v)))!);
  }
  if (intakeSearch) {
    const pattern = "%" + escapeLikePattern(intakeSearch) + "%";
    conditions.push(ilike(sql<string>`COALESCE(${programTranslationsTable.intakes}, ${programsTable.intakes})`, pattern));
  }
  if (statusFilter) {
    const status = sql<string>`lower(COALESCE(${universitiesTable.status}, ''))`;
    conditions.push(statusFilter === "open" ? eq(status, "open") : ne(status, "open"));
  }
  const effectiveFee = courseFinderTuitionForPeriod(feePeriod);
  if (feePeriod === "full-program") conditions.push(sql`${effectiveFee} IS NOT NULL`);
  const feeMinNum = parseNonNegativeInt(feeMin);
  if (feeMinNum !== null) conditions.push(sql`${effectiveFee} >= ${feeMinNum}`);
  const feeMaxNum = parseNonNegativeInt(feeMax);
  if (feeMaxNum !== null) conditions.push(sql`${effectiveFee} <= ${feeMaxNum}`);
  if (enrollmentFee === "with") conditions.push(sql`${programsTable.enrollmentFee} > 0`);
  if (enrollmentFee === "without") conditions.push(sql`COALESCE(${programsTable.enrollmentFee}, 0) <= 0`);
  if (search) {
    const escaped = escapeLikePattern(search);
    conditions.push(
      sql`(${ilike(programsTable.name, `%${escaped}%`)} OR ${ilike(programTranslationsTable.name, `%${escaped}%`)} OR ${ilike(programsTable.field, `%${escaped}%`)} OR ${ilike(programTranslationsTable.field, `%${escaped}%`)} OR ${ilike(universitiesTable.name, `%${escaped}%`)})`
    );
  }

  // Page-level and bulk selection must agree even when programmes have
  // identical names or tuition. Only fixed column expressions reach SQL.
  const sortColumns = {
    price: effectiveFee, name: localizedProgramName, university: universitiesTable.name,
    country: universitiesTable.country, degree: programsTable.degree, language: programsTable.language,
  };
  const match = /^(price|name|university|country|degree|language)_(asc|desc)$/.exec(sort ?? "");
  const orderBy: SQL[] = [];
  if (match) {
    const column = sortColumns[match[1] as keyof typeof sortColumns];
    orderBy.push(match[2] === "desc" ? sql`${column} DESC NULLS LAST` : sql`${column} ASC NULLS LAST`);
  }
  orderBy.push(sql`${universitiesTable.name}`, localizedProgramName, sql`${programsTable.id}`);

  const user = req.user;
  const member = user?.role === "agent_staff" ? await currentMemberSwitches(user) : null;
  const canSeeContacts = !publicDetailRequest && user && ([...STAFF_ROLES, ...AGENT_ROLES] as string[]).includes(user.role)
    && (!member || member.has("course_finder"));
  let canSeeInternalFees = !!user && ["super_admin", "agent", "sub_agent"].includes(user.role);
  let canSeeServiceFee = canSeeInternalFees;
  if (member?.has("course_finder")) {
    canSeeInternalFees = member.has("view_commission_amount");
    canSeeServiceFee = member.has("view_service_fee");
  }

  if (publicDetailRequest) { canSeeInternalFees = false; canSeeServiceFee = false; }
  const policyKey = publicPolicy
    ? `public:${publicCatalogPolicyCacheKey(publicPolicy)}`
    : "internal";
  const visibilityKey = courseFinderVisibilityCacheKey({
    contacts: Boolean(canSeeContacts),
    internalFees: canSeeInternalFees,
    serviceFee: canSeeServiceFee,
  });
  const requestKey = courseFinderListCacheKey({
    programId,
    country,
    city,
    universityType,
    universityId,
    level,
    language,
    field,
    publicCollection,
    intake: intakeSearch,
    universityStatus: statusFilter,
    feeMin,
    feeMax,
    feePeriod,
    enrollmentFee,
    search,
    sort,
    page: String(pageNum),
    limit: String(limitNum),
    projection: publicDetailRequest ? "public-prices" : "table",
  });
  const cacheKey = `${getPublicCatalogCacheGeneration()}:${detailScope?.key ?? "default"}:${policyKey}:${nationalityScope?.key ?? "catalogue"}:${visibilityKey}:locale=${contentLocale}:${requestKey}`;
  // Verified detail-card evidence can expire without a catalogue mutation.
  // Keep in-flight coalescing, but never replay its completed price projection.
  const cached = publicDetailRequest ? undefined : courseFinderListCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader("X-Course-Finder-List-Cache", "HIT");
    res.json(cached.value);
    return;
  }

  const { value: payload, coalesced: wasCoalesced } = await coalesceRead({
    namespace: "course-finder-list",
    key: cacheKey,
    enabled: true,
    execute: async (): Promise<CourseFinderListPayload> => {
      const types = await loadUniversityTypeCatalog();
      const typeCondition = universityType ? await universityTypeFilter(universityType.split(","), types) : undefined;
      const where = and(...conditions, typeCondition);
      const countQuery = db
        .select({ count: sql<number>`count(*)` })
        .from(programsTable)
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .leftJoin(programTranslationsTable, and(
          eq(programTranslationsTable.programId, programsTable.id),
          eq(programTranslationsTable.locale, contentLocale),
          eq(programTranslationsTable.status, "published"),
        ))
        .where(where);
      // The catalogue can contain large inline SVGs. PostgreSQL can evaluate
      // trim(logo_url) below a parallel sort, once per matching program. Pick
      // only IDs before projecting any assets or other wide fields. LIMIT is
      // part of the same statement and preserves the full access predicate.
      const pageIds = db.select({ programId: programsTable.id })
        .from(programsTable)
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .leftJoin(programTranslationsTable, and(
          eq(programTranslationsTable.programId, programsTable.id),
          eq(programTranslationsTable.locale, contentLocale),
          eq(programTranslationsTable.status, "published"),
        ))
        .where(where)
        .orderBy(...orderBy)
        .limit(limitNum)
        .offset(offset)
        .as("course_page");
      const rowsQuery = db
        .select({
          id: programsTable.id,
          name: localizedProgramName,
          description: sql<string | null>`COALESCE(${programTranslationsTable.description}, ${programsTable.description})`,
          degree: programsTable.degree,
          field: sql<string | null>`COALESCE(${programTranslationsTable.field}, ${programsTable.field})`,
          language: programsTable.language,
          duration: sql<string | null>`COALESCE(${programTranslationsTable.duration}, ${programsTable.duration})`,
          tuitionFee: programsTable.tuitionFee,
          ...fullProgramFeeColumns,
          priceValidFrom: programsTable.priceValidFrom,
          priceValidUntil: programsTable.priceValidUntil,
          currency: programsTable.currency,
          scholarship: programsTable.scholarship,
          intakes: sql<string | null>`COALESCE(${programTranslationsTable.intakes}, ${programsTable.intakes})`,
          requirements: sql<string | null>`COALESCE(${programTranslationsTable.requirements}, ${programsTable.requirements})`,
          translatedLocale: programTranslationsTable.locale,
          commissionRate: programsTable.commissionRate,
          applicationFee: programsTable.applicationFee,
          enrollmentFee: programsTable.enrollmentFee,
          advancedFee: programsTable.advancedFee,
          depositFee: programsTable.depositFee,
          refundProcess: sql<string | null>`COALESCE(${programTranslationsTable.refundProcess}, ${programsTable.refundProcess})`,
          serviceFeeAmount: programsTable.serviceFeeAmount,
          discountedFee: programsTable.discountedFee,
          languageFee: programsTable.languageFee,
          feeType: programsTable.feeType,
          quota: programsTable.quota,
          isActive: programsTable.isActive,
          universityId: programsTable.universityId,
          universityName: universitiesTable.name,
          universityHasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL
            AND length(trim(${universitiesTable.logoUrl})) > 0`.as("university_has_logo"),
          universityCountry: universitiesTable.country,
          universityCity: universitiesTable.city,
          universityStatus: universitiesTable.status,
          universityType: universitiesTable.universityType,
          universityWebsite: universitiesTable.website,
          universityDescription: universitiesTable.description,
          universityQsRanking: universitiesTable.qsRanking,
          universityTimesRanking: universitiesTable.timesRanking,
          universityShanghaiRanking: universitiesTable.shanghaiRanking,
          universityCwtsLeidenRanking: universitiesTable.cwtsLeidenRanking,
          universityAddress: universitiesTable.address,
          universityTaxType: universitiesTable.taxType,
          universityContactName: universitiesTable.contactPersonName,
          universityContactPhone: universitiesTable.contactPersonPhone,
          universityContactEmail: universitiesTable.contactPersonEmail,
        })
        .from(pageIds)
        .innerJoin(programsTable, eq(programsTable.id, pageIds.programId))
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .leftJoin(programTranslationsTable, and(
          eq(programTranslationsTable.programId, programsTable.id),
          eq(programTranslationsTable.locale, contentLocale),
          eq(programTranslationsTable.status, "published"),
        ))
        // SQL does not guarantee that a join preserves subquery order.
        .orderBy(...orderBy);

      // The total and current page are independent read-only queries. Running
      // them concurrently removes one full DB round trip from every listing load.
      const [[{ count }], rows] = await Promise.all([countQuery, rowsQuery]);
      const detailPrices = publicDetailRequest ? await readPublicCatalogPrices(rows.map(row => row.id)) : null;
      const sanitizedRows = rows.map(({ universityHasLogo, ...row }) => {
        const sanitized = sanitizeCourseFinderProgram({
          ...(publicDetailRequest || !req.user || req.user.role === "student" ? programWithCurrentPublicFees(row) : row),
          universityType: resolveUniversityType(row.universityType, types),
          contentLocale,
          fallbackUsed: contentLocale !== "en" && row.translatedLocale !== contentLocale,
          translatedLocale: undefined,
          universityLogoUrl: courseFinderUniversityLogoUrl(
            row.universityId,
            universityHasLogo,
          ),
        }, {
          contacts: Boolean(canSeeContacts),
          internalFees: canSeeInternalFees,
          serviceFee: canSeeServiceFee,
        });
        return {
          ...sanitized,
          ...(detailPrices ? { tuition: projectPublicTuition(row, detailPrices.get(row.id) ?? []) } : {}),
          canonicalPath: publicCatalogPath({
            locale: contentLocale,
            entityType: "program",
            id: row.id,
            name: row.name,
          }),
          universityPath: publicCatalogPath({
            locale: contentLocale,
            entityType: "university",
            id: row.universityId,
            name: row.universityName,
          }),
        };
      });
      const nextPayload: CourseFinderListPayload = {
        data: sanitizedRows,
        meta: {
          total: Number(count),
          page: pageNum,
          limit: limitNum,
          totalPages: Math.ceil(Number(count) / limitNum),
        },
      };
      if (!publicDetailRequest) cacheCourseFinderList(cacheKey, nextPayload);
      return nextPayload;
    },
  });
  res.setHeader("Cache-Control", publicDetailRequest ? "no-store" : "private, no-cache");
  res.setHeader(
    "X-Course-Finder-List-Cache",
    wasCoalesced ? "COALESCED" : "MISS",
  );
  res.json(payload);
});

/**
 * Build a WHERE-conditions array from URL query params, optionally
 * skipping a single facet key. Used by the cascading /filters endpoint:
 * each facet's options are computed with all OTHER selected filters
 * applied, so e.g. selecting Country=Turkey narrows the City and
 * University dropdowns but keeps the Country dropdown showing every
 * country (so the user can still switch).
 */
export function buildProgramFacetConditions(
  params: Record<string, string | undefined>,
  excludeKey?:
    | "country" | "city" | "universityType" | "universityId"
    | "level" | "language" | "field" | "fee" | "search",
  opts?: {
    fuzzyField?: boolean;
    publicPolicy?: PublicCatalogPolicy | null;
    detailScope?: Awaited<ReturnType<typeof detailReadScope>>;
    nationalityCondition?: SQL;
    universityTypeCondition?: SQL;
  },
) {
  const conditions = [eq(programsTable.isActive, true)];
  addPublicCatalogConditions(conditions, opts?.publicPolicy ?? null);
  const collectionCondition = programmeCollectionCondition(params.publicCollection);
  if (collectionCondition) conditions.push(collectionCondition);
  if (opts?.nationalityCondition) conditions.push(opts.nationalityCondition);
  if (opts?.detailScope) {
    conditions.push(eq(programsTable.universityId, opts.detailScope.universityId));
    if (opts.detailScope.eligibility) conditions.push(opts.detailScope.eligibility);
  }
  if (excludeKey !== "country" && params.country) {
    const vals = params.country.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(ilike(universitiesTable.country, vals[0]));
    else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(universitiesTable.country, v)))!);
  }
  if (excludeKey !== "city" && params.city) {
    const vals = params.city.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(ilike(universitiesTable.city, vals[0]));
    else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(universitiesTable.city, v)))!);
  }
  if (excludeKey !== "universityType" && params.universityType) {
    if (opts?.universityTypeCondition) {
      conditions.push(opts.universityTypeCondition);
    } else {
      const vals = params.universityType.split(",").map(s => s.trim()).filter(Boolean);
      if (vals.length === 1) conditions.push(ilike(universitiesTable.universityType, vals[0]));
      else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(universitiesTable.universityType, v)))!);
    }
  }
  if (excludeKey !== "universityId" && params.universityId) {
    const vals = params.universityId.split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
    if (vals.length === 1) conditions.push(eq(programsTable.universityId, vals[0]));
    else if (vals.length > 1) conditions.push(inArray(programsTable.universityId, vals));
  }
  if (excludeKey !== "level" && params.level) {
    const vals = courseFinderStudyLevelSearchValues(
      params.level.split(",").map(s => s.trim()).filter(Boolean),
    );
    if (vals.length === 1) conditions.push(ilike(programsTable.degree, `%${vals[0]}%`));
    else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(programsTable.degree, `%${v}%`)))!);
  }
  if (excludeKey !== "language" && params.language) {
    const vals = params.language.split(",").map(s => s.trim()).filter(Boolean);
    if (vals.length === 1) conditions.push(ilike(programsTable.language, vals[0]));
    else if (vals.length > 1) conditions.push(inArray(programsTable.language, vals));
  }
  if (excludeKey !== "field" && params.field) {
    const vals = params.field.split(",").map(s => s.trim()).filter(Boolean);
    if (opts?.fuzzyField) {
      // AI tool: free-text — match loosely against field taxonomy, program name and degree.
      conditions.push(
        or(...vals.flatMap(v => {
          const esc = escapeLikePattern(v);
          return [
            ilike(programsTable.field,  `%${esc}%`),
            ilike(programsTable.name,   `%${esc}%`),
            ilike(programsTable.degree, `%${esc}%`),
          ];
        }))!
      );
    } else {
      // Course Finder facet: exact taxonomy match (unchanged).
      if (vals.length === 1) conditions.push(ilike(programsTable.field, vals[0]));
      else if (vals.length > 1) conditions.push(or(...vals.map(v => ilike(programsTable.field, v)))!);
    }
  }
  if (excludeKey !== "fee") {
    const effectiveFee = courseFinderTuitionForPeriod(params.feePeriod);
    if (params.feePeriod === "full-program") conditions.push(sql`${effectiveFee} IS NOT NULL`);
    const feeMinNum = parseNonNegativeInt(params.feeMin);
    if (feeMinNum !== null) conditions.push(sql`${effectiveFee} >= ${feeMinNum}`);
    const feeMaxNum = parseNonNegativeInt(params.feeMax);
    if (feeMaxNum !== null) conditions.push(sql`${effectiveFee} <= ${feeMaxNum}`);
  }
  if (excludeKey !== "search" && params.search) {
    const escaped = escapeLikePattern(params.search);
    conditions.push(
      sql`(${ilike(programsTable.name, `%${escaped}%`)} OR ${ilike(universitiesTable.name, `%${escaped}%`)})`
    );
  }
  return and(...conditions);
}

router.get("/course-finder/filters", crmAction("optional.catalog"), async (req, res): Promise<void> => {
  const params = parseCourseFinderFilters(req.query);
  if (!params) { res.status(400).json({ error: "INVALID_COURSE_FINDER_FILTERS" }); return; }
  try { parseCourseFinderDetailContext(req.query); } catch {
    res.status(400).json({ error: "INVALID_DETAIL_UNIVERSITY_CONTEXT" }); return;
  }
  try {
    const nationalityScope = await courseFinderNationalityScope(req);
    const detailScope = await detailReadScope(req.query);
    const publicPolicy = await resolveCourseFinderPolicy(req, detailScope !== null || params.scope?.toLowerCase() === "public");
    const policyKey = publicPolicy
      ? `public:${publicCatalogPolicyCacheKey(publicPolicy)}`
      : "internal";
    const cacheKey = `${getPublicCatalogCacheGeneration()}:${detailScope?.key ?? "default"}:${policyKey}:${nationalityScope?.key ?? "catalogue"}:${courseFinderFilterCacheKey(params)}`;
    const cached = courseFinderFilterCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader("Cache-Control", "private, no-cache");
      res.setHeader("X-Course-Finder-Filter-Cache", "HIT");
      res.json(cached.value);
      return;
    }

    const { value: payload, coalesced: wasCoalesced } = await coalesceRead({
      namespace: "course-finder-filters",
      key: cacheKey,
      // Preserve the endpoint's pre-existing unconditional coalescing. The
      // environment flag governs new opt-in call sites, not this established
      // protection.
      enabled: true,
      execute: async (): Promise<CourseFinderFilterPayload> => {
        const join = eq(programsTable.universityId, universitiesTable.id);
        const types = await loadUniversityTypeCatalog();
        const policyOpts = {
          publicPolicy, detailScope, nationalityCondition: nationalityScope?.condition,
          universityTypeCondition: params.universityType ? await universityTypeFilter(params.universityType.split(","), types) : undefined,
        };
        const wCountry = buildProgramFacetConditions(params, "country", policyOpts);
        const wCity = buildProgramFacetConditions(params, "city", policyOpts);
        const wType = buildProgramFacetConditions(params, "universityType", policyOpts);
        const wUni = buildProgramFacetConditions(params, "universityId", policyOpts);
        const wLevel = buildProgramFacetConditions(params, "level", policyOpts);
        const wLang = buildProgramFacetConditions(params, "language", policyOpts);
        const wField = buildProgramFacetConditions(params, "field", policyOpts);
        const wFee = buildProgramFacetConditions(params, "fee", policyOpts);

        const [
          countries,
          cities,
          universityTypes,
          universities,
          degrees,
          languages,
          fields,
          feeRange,
        ] = await Promise.all([
          db.selectDistinct({ country: universitiesTable.country }).from(universitiesTable).innerJoin(programsTable, join)
            .where(and(wCountry, sql`${universitiesTable.country} IS NOT NULL`)).orderBy(universitiesTable.country),
          db.selectDistinct({ city: universitiesTable.city }).from(universitiesTable).innerJoin(programsTable, join)
            .where(and(wCity, sql`${universitiesTable.city} IS NOT NULL`)).orderBy(universitiesTable.city),
          db.selectDistinct({ type: universitiesTable.universityType }).from(universitiesTable).innerJoin(programsTable, join)
            .where(and(wType, sql`${universitiesTable.universityType} IS NOT NULL`)).orderBy(universitiesTable.universityType),
          db.selectDistinct({ id: universitiesTable.id, name: universitiesTable.name }).from(universitiesTable).innerJoin(programsTable, join)
            .where(wUni).orderBy(universitiesTable.name),
          db.selectDistinct({ degree: programsTable.degree }).from(programsTable).innerJoin(universitiesTable, join)
            .where(and(wLevel, sql`${programsTable.degree} IS NOT NULL`)).orderBy(programsTable.degree),
          db.selectDistinct({ language: programsTable.language }).from(programsTable).innerJoin(universitiesTable, join)
            .where(and(wLang, sql`${programsTable.language} IS NOT NULL`)).orderBy(programsTable.language),
          db.selectDistinct({ field: programsTable.field }).from(programsTable).innerJoin(universitiesTable, join)
            .where(and(wField, sql`${programsTable.field} IS NOT NULL AND ${programsTable.field} != ''`)).orderBy(programsTable.field),
          db.select({
            min: sql<number>`MIN(${courseFinderTuitionForPeriod(params.feePeriod)})`,
            max: sql<number>`MAX(${courseFinderTuitionForPeriod(params.feePeriod)})`,
          }).from(programsTable).innerJoin(universitiesTable, join)
            .where(and(wFee, sql`${courseFinderTuitionForPeriod(params.feePeriod)} IS NOT NULL`)),
        ]);

        const presentTypes = new Set(universityTypes.map(row => resolveUniversityType(row.type, types)));
        const payload: CourseFinderFilterPayload = {
          countries: countries
            .map(r => r.country)
            .filter((value): value is string => Boolean(value)),
          cities: cities
            .map(r => r.city)
            .filter((value): value is string => Boolean(value)),
          universityTypes: types.values.filter(type => presentTypes.has(type)),
          universities: universities.map(r => ({ id: r.id, name: r.name })),
          degrees: canonicalCourseFinderStudyLevels(
            degrees
              .map(r => r.degree)
              .filter((value): value is string => Boolean(value)),
          ),
          languages: languages
            .map(r => r.language)
            .filter((value): value is string => Boolean(value)),
          fields: fields
            .map(r => r.field)
            .filter((value): value is string => Boolean(value)),
          feeRange: {
            min: feeRange[0]?.min ?? 0,
            max: feeRange[0]?.max ?? 100000,
          },
        };
        cacheCourseFinderFilters(cacheKey, payload);
        return payload;
      },
    });
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader(
      "X-Course-Finder-Filter-Cache",
      wasCoalesced ? "COALESCED" : "MISS",
    );
    res.json(payload);
  } catch (err: any) {
    if (err instanceof NationalitySearchError) { res.status(err.status).json({ error: err.code }); return; }
    console.error("[course-finder/filters] failed");
    res.status(500).json({ error: "Failed to load filters" });
  }
});

router.get(
  "/course-finder/public-settings",
  crmAction("settings.view"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (_req, res): Promise<void> => {
    const policy = await getPublicCatalogPolicy();
    const [countries, universityTypes] = await Promise.all([
      db.select({ value: countriesTable.name }).from(countriesTable)
        .where(eq(countriesTable.isActive, true)).orderBy(countriesTable.name),
      db
        .select({ value: catalogOptionsTable.value })
        .from(catalogOptionsTable)
        .where(and(
          eq(catalogOptionsTable.category, "university_type"),
          eq(catalogOptionsTable.isActive, true),
        ))
        .orderBy(catalogOptionsTable.sortOrder, catalogOptionsTable.id),
    ]);
    res.json({
      ...policy,
      availableCountries: countries.map((row) => row.value).filter(Boolean),
      availableUniversityTypes: universityTypes.map((row) => row.value).filter(Boolean),
    });
  },
);

router.patch(
  "/course-finder/public-settings",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const allowedCountries = normaliseStringList(req.body?.allowedCountries);
    const allowedUniversityTypes = normaliseStringList(req.body?.allowedUniversityTypes);
    const countryRules = normaliseCountryRules(req.body?.countryRules);
    if (allowedUniversityTypes.length === 0) {
      res.status(400).json({ error: "At least one university type must be selected" });
      return;
    }

    const [countryRows, typeRows] = await Promise.all([
      db.select({ value: countriesTable.name }).from(countriesTable)
        .where(eq(countriesTable.isActive, true)),
      db.select({ value: catalogOptionsTable.value }).from(catalogOptionsTable)
        .where(and(
          eq(catalogOptionsTable.category, "university_type"),
          eq(catalogOptionsTable.isActive, true),
        )),
    ]);
    const availableCountries = new Set(countryRows.map((row) => row.value).filter(Boolean));
    const availableTypes = new Set(typeRows.map((row) => row.value).filter(Boolean));
    if (allowedCountries.some((value) => !availableCountries.has(value))) {
      res.status(400).json({ error: "Invalid public catalogue country" });
      return;
    }
    if (allowedUniversityTypes.some((value) => !availableTypes.has(value))) {
      res.status(400).json({ error: "Invalid public catalogue university type" });
      return;
    }
    if (Object.keys(countryRules).some((country) => !availableCountries.has(country))) {
      res.status(400).json({ error: "Invalid public catalogue country rule" });
      return;
    }
    if (Object.values(countryRules).some((types) =>
      types.some((value) => !availableTypes.has(value))
    )) {
      res.status(400).json({ error: "Invalid university type in public catalogue country rule" });
      return;
    }

    const [existing] = await db.select({ id: settingsTable.id, updatedAt: settingsTable.updatedAt }).from(settingsTable).limit(1);
    const update = {
      // The allow-list is the public country-directory cohort. Per-country
      // rules independently control which university types appear inside it.
      publicCatalogAllowedCountries: allowedCountries,
      publicCatalogAllowedUniversityTypes: allowedUniversityTypes,
      publicCatalogCountryRules: countryRules,
      updatedAt: new Date(),
    };
    const saved = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["settings.edit"]);
      const [row] = existing
        ? await tx.update(settingsTable).set(update)
          .where(and(eq(settingsTable.id, existing.id), eq(settingsTable.updatedAt, existing.updatedAt)))
          .returning({ id: settingsTable.id })
        : await tx.insert(settingsTable).values(update).returning({ id: settingsTable.id });
      if (!row) return null;
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "update_public_catalog_settings",
        resource: "settings",
        resourceId: row.id,
        changes: JSON.stringify({
          allowedCountries: update.publicCatalogAllowedCountries,
          allowedUniversityTypes: update.publicCatalogAllowedUniversityTypes,
          countryRules: update.publicCatalogCountryRules,
        }),
        ipAddress: req.ip || null,
      });
      return row;
    });
    if (!saved) {
      res.status(409).json({ error: "public_catalog_settings_version_conflict" });
      return;
    }
    clearPublicCatalogPolicyCache();
    courseFinderFilterCache.clear();
    invalidatePublicCatalogRenderCache({ entityType: "catalog" });
    const value = await getPublicCatalogPolicy();
    res.json(value);
  },
);

router.get("/course-finder/students", crmAction("course_finder.access"), requireAuth, requireAgentStaffPermission("course_finder", "students"), async (req, res): Promise<void> => {
  const user = req.user!;
  const { search, limit = "10" } = req.query as Record<string, string>;
  const limitNum = Math.min(20, Math.max(1, parseInt(limit, 10)));

  // Always exclude soft-deleted students.
  const conditions: any[] = [isNull(studentsTable.deletedAt)];

  if (user.role === "student") {
    conditions.push(eq(studentsTable.userId, user.id));
  } else {
    const permissions = await getEffectivePermissionSet(user);
    if (!permissions.has("students.view")) { res.status(403).json({error:"Permission denied"}); return; }
    if (isAgentRole(user.role)) {
      const visibleIds = await getAgentVisibleIds(user.id, user.role);
      if (!visibleIds.length) { res.json([]); return; }
      conditions.push(inArray(studentsTable.agentId, visibleIds));
    } else if (!(ADMIN_ROLES as readonly string[]).includes(user.role)) {
      // Preserve the picker's narrow assignment scope and respect unassigned-record revocation.
      const own = eq(studentsTable.assignedToId, user.id);
      conditions.push(permissions.has("records.view_unassigned") ? or(own, isNull(studentsTable.assignedToId)) : own);
    }
  }

  // Branch scoping for staff and agents (super_admin → null = all).
  if (user.role !== "student") {
    const visibleBranchIds = await getVisibleBranchIds(user.id, user.role, user);
    if (visibleBranchIds !== null) conditions.push(inArray(studentsTable.branchId, visibleBranchIds));
  }

  if (search && search.trim()) {
    const s = `%${escapeLikePattern(search.trim())}%`;
    conditions.push(
      or(
        ilike(studentsTable.firstName, s),
        ilike(studentsTable.lastName, s),
        ilike(studentsTable.email, s),
        ilike(studentsTable.phone, s),
        sql`CONCAT(${studentsTable.firstName}, ' ', ${studentsTable.lastName}) ILIKE ${s}`,
      )
    );
  }

  const where = and(...conditions);
  const rows = await db
    .select({
      id: studentsTable.id,
      firstName: studentsTable.firstName,
      lastName: studentsTable.lastName,
      email: studentsTable.email,
      phone: studentsTable.phone,
      nationality: studentsTable.nationality,
      agentId: studentsTable.agentId,
      createdAt: studentsTable.createdAt,
    })
    .from(studentsTable)
    .where(where)
    .orderBy(desc(studentsTable.createdAt))
    .limit(limitNum);

  res.json(rows);
});

type CourseCreationReceipt = {
  application: Pick<typeof applicationsTable.$inferSelect,
    "id" | "studentId" | "branchId" | "programId" | "universityId" | "programName" | "universityName" | "season" | "stage">;
  eligibilityReceipt?: Awaited<ReturnType<typeof recordApplicationEligibility>> | null;
};

// The immutable internal receipt can contain ledger rows and staff-only prices.
// Project at the HTTP boundary, including for receipts written by earlier versions.
// Financial details are read separately through the current branch and payee checks.
function creationConfirmation({ application, eligibilityReceipt }: CourseCreationReceipt) {
  const { id, studentId, branchId, programId, universityId, programName, universityName, season, stage } = application;
  return {
    application: { id, studentId, branchId, programId, universityId, programName, universityName, season, stage },
    status: stage,
    eligibilityReceipt: eligibilityReceipt && {
      id: eligibilityReceipt.id, contentHash: eligibilityReceipt.contentHash, decision: eligibilityReceipt.decision,
    },
  };
}

router.post("/course-finder/apply", crmAction("applications.create", "course_finder.access"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES, "student"), requireAgentStaffPermission("course_finder"), async (req, res): Promise<void> => {
  try {
  res.setHeader("Cache-Control", "private, no-store");
  const { studentId, programId: requestedProgramId, notes, uploadedDocumentIds: requestedDocumentIds } = req.body;
  const commandKey = parseApplicationIdempotencyKey(req.headers["idempotency-key"]);
  const programId = positiveApplicationCommandId(requestedProgramId);
  if (!programId ||
      (notes != null && (typeof notes !== "string" || Buffer.byteLength(notes, "utf8") > 16_384))) {
    res.status(400).json({ error: "Invalid application command" }); return;
  }
  const isStudentRole = req.user!.role === "student";
  const requestedSeason = req.body.season;
  if (requestedSeason != null && requestedSeason !== "" && (isStudentRole || !isSeason(requestedSeason))) {
    res.status(400).json({ error: "Invalid season" }); return;
  }

  let resolvedStudentId = isStudentRole ? null : positiveApplicationCommandId(studentId);
  if (!isStudentRole && !resolvedStudentId) { res.status(400).json({ error: "Invalid studentId" }); return; }
  if (isStudentRole) {
      const target = crmStudentTarget(req.user!);
      const owned = await db.select({ id: studentsTable.id }).from(studentsTable)
        .where(and(eq(studentsTable.userId, req.user!.id), isNull(studentsTable.deletedAt))).limit(2);
      if (owned.length !== 1 || (crmRequired() && target?.id !== owned[0].id)) {
        res.status(403).json({ error: "A linked student profile is required" }); return;
      }
      resolvedStudentId = owned[0].id;
  }

  if (!resolvedStudentId || !programId) {
    res.status(400).json({ error: "studentId and programId are required" });
    return;
  }

  const [student] = await db.select().from(studentsTable).where(eq(studentsTable.id, Number(resolvedStudentId)));
  if (!student) { res.status(404).json({ error: "Student not found" }); return; }

  if (requestedDocumentIds !== undefined && !Array.isArray(requestedDocumentIds)) {
    res.status(400).json({ error: "uploadedDocumentIds must be an array" });
    return;
  }
  const requestedDocumentIdCount = Array.isArray(requestedDocumentIds) ? requestedDocumentIds.length : 0;
  const uploadedDocumentIds = Array.from(new Set(
    (Array.isArray(requestedDocumentIds) ? requestedDocumentIds : [])
      .map((value: unknown) => Number(value))
      .filter((value: number) => Number.isInteger(value) && value > 0),
  ));
  if (uploadedDocumentIds.length > 50 || uploadedDocumentIds.length !== requestedDocumentIdCount) {
    res.status(400).json({ error: "uploadedDocumentIds contains invalid or duplicate document ids" });
    return;
  }

  // The dossier owns the branch. An explicit conflicting value is never a transfer.
  if (!student.branchId || (req.body.branchId != null && req.body.branchId !== student.branchId)) {
    res.status(403).json({ error: "You do not have access to this student" });
    return;
  }
  // Repeat current actor and branch checks under lock for both new and retried commands.
  if (!isStudentRole && !(ADMIN_ROLES as readonly string[]).includes(req.user!.role)) {
    if (student.deletedAt) {
      res.status(403).json({ error: "You do not have access to this student" });
      return;
    }
    if (isAgentRole(req.user!.role)) {
      const visibleIds = await getAgentVisibleIds(req.user!.id, req.user!.role);
      if (!student.agentId || !visibleIds.includes(student.agentId)) {
        res.status(403).json({ error: "You do not have access to this student" });
        return;
      }
    } else {
      // Non-admin staff: assigned to caller (or unassigned).
      if (student.assignedToId != null && student.assignedToId !== req.user!.id) {
        res.status(403).json({ error: "You do not have access to this student" });
        return;
      }
    }
    const visibleBranchIds = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
    if (visibleBranchIds !== null && !visibleBranchIds.includes(student.branchId)) {
      res.status(403).json({ error: "You do not have access to this student" });
      return;
    }
  }

  const command = applicationCommandIdentity({ actorUserId: req.user!.id, key: commandKey,
    studentId: student.id, programId: Number(programId), notes: notes || null, uploadedDocumentIds, season: requestedSeason || undefined });

  async function assertCurrentApplicationAuthority(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
    const actor = await lockIntakeActor(tx, req, "course_finder");
    const [currentStudent] = await tx.select().from(studentsTable).where(eq(studentsTable.id, student.id)).for("update");
    if (!currentStudent || currentStudent.deletedAt || currentStudent.userId !== student.userId || currentStudent.agentId !== student.agentId || currentStudent.assignedToId !== student.assignedToId || currentStudent.branchId !== student.branchId) {
      throw Object.assign(new Error("Student assignment changed; refresh before applying"), { status: 409 });
    }
    const branch = await requireActiveBranch(tx, currentStudent.branchId);
    const agency = await currentApplicationAgencyAuthority(tx,{id:req.user!.id,role:actor.role,managingAgentId:actor.managingAgentId},currentStudent.agentId,branch);
    if (isAgentRole(actor.role)) {
      if (!agency || !currentStudent.agentId) throw Object.assign(new Error("Agency required"),{status:403});
    } else if (actor.role !== "student" && actor.role !== "super_admin" && actor.branchId !== branch) {
      throw Object.assign(new Error("Branch changed"), { status: 403 });
    }
    if (currentStudent.agentId && !agency) {
      await requireBranchLinks(tx, [branch], currentStudent.agentId);
    }
    return currentStudent;
  }

  async function readApplicationReplay(tx: Parameters<typeof assertCurrentApplicationAuthority>[0]) {
    // Actor-bound command lock also serializes first use before a receipt exists.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`application-create:${command.keyHash}`}, 0))`);
    const [receipt] = await tx.select().from(applicationCreationRequestsTable)
      .where(and(eq(applicationCreationRequestsTable.actorUserId, req.user!.id), eq(applicationCreationRequestsTable.keyHash, command.keyHash))).limit(1);
    if (!receipt) return null;
    if (receipt.receiptVersion !== 1 || receipt.requestHash !== command.requestHash || receipt.studentId !== student.id) {
      throw Object.assign(new Error("Idempotency-Key was already used for a different application command"), { status: 409 });
    }
    await assertCurrentApplicationAuthority(tx);
    const [currentApplication] = await tx.select().from(applicationsTable)
      .where(eq(applicationsTable.id, receipt.applicationId)).for("share");
    if (!currentApplication || currentApplication.deletedAt || currentApplication.studentId !== student.id ||
        currentApplication.branchId !== student.branchId || currentApplication.agentId !== student.agentId) {
      throw Object.assign(new Error("The original application is no longer available"), { status: 409 });
    }
    const snapshot = receipt.response as CourseCreationReceipt;
    if (snapshot.application?.id !== currentApplication.id || snapshot.application.studentId !== currentApplication.studentId ||
        snapshot.application.branchId !== currentApplication.branchId) {
      throw Object.assign(new Error("Application receipt no longer matches the current record"), { status: 409 });
    }
    return snapshot;
  }

  // A historical retry returns its frozen result after CURRENT authorization,
  // without reapplying today's catalogue prices/readiness or external triggers.
  const replay = await db.transaction(readApplicationReplay);
  if (replay) { res.status(200).json(creationConfirmation(replay)); return; }

  // Only profile documents belonging to the resolved student may be bound to
  // this application. This prevents guessed cross-student document ids.
  const uploadedDocuments = uploadedDocumentIds.length > 0
    ? await db.select().from(documentsTable).where(and(
        inArray(documentsTable.id, uploadedDocumentIds),
        eq(documentsTable.studentId, student.id),
        isNull(documentsTable.applicationId),
        isNull(documentsTable.deletedAt),
      ))
    : [];
  if (uploadedDocuments.length !== uploadedDocumentIds.length) {
    res.status(400).json({ error: "One or more uploaded documents are invalid for this student" });
    return;
  }

  const programSnapshotColumns = {
      id: programsTable.id,
      name: programsTable.name,
      degree: programsTable.degree,
      language: programsTable.language,
      tuitionFee: programsTable.tuitionFee,
      priceValidFrom: programsTable.priceValidFrom,
      priceValidUntil: programsTable.priceValidUntil,
      discountedFee: programsTable.discountedFee,
      currency: programsTable.currency,
      scholarship: programsTable.scholarship,
      commissionRate: programsTable.commissionRate,
      serviceFeeAmount: programsTable.serviceFeeAmount,
      applicationFee: programsTable.applicationFee,
      enrollmentFee: programsTable.enrollmentFee,
      depositFee: programsTable.depositFee,
      // This mutation reads the base program, not the localized catalogue
      // projection. Referencing program_translations without a join makes
      // every otherwise-valid application fail with PostgreSQL 42P01.
      refundProcess: programsTable.refundProcess,
      advancedFee: programsTable.advancedFee,
      languageFee: programsTable.languageFee,
      intakes: programsTable.intakes,
      universityId: programsTable.universityId,
      universityName: universitiesTable.name,
      universityCountry: universitiesTable.country,
      universityType: universitiesTable.universityType,
    };
  const [program] = await db
    .select(programSnapshotColumns)
    .from(programsTable)
    .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .where(and(eq(programsTable.isActive, true), eq(universitiesTable.isActive, true), eq(programsTable.id, Number(programId))));

  if (!program) { res.status(404).json({ error: "Program not found" }); return; }

  // Self-service applications use the active intake, not the student's registration year.
  const season = await resolveRecordSeason(requestedSeason, isStudentRole ? null : student.season);
  const admissionScope = { academicYear: season };
  const eligibilityPreview = await assessStudentApplicationEligibility(student.id, program.id, undefined, false, undefined, admissionScope);
  assertReviewableApplicationIntent(eligibilityPreview.assessment);

  const docStatus = await checkMandatoryDocsForStudent(
    program.id,
    student.id,
    program.degree,
  );
  if (docStatus.missing.length > 0) {
    const missingDocLabels = docStatus.missing.map(getDocLabel);
    res.status(422).json({
      error: `Mandatory student documents are missing: ${missingDocLabels.join(", ")}`,
      code: "STUDENT_DOCS_REQUIRED",
      missingDocTypes: docStatus.missing,
      missingDocLabels,
    });
    return;
  }

  // Portal-aware readiness runs before INSERT. It combines the destination
  // adapter's actual field/document contract with safe enrichment from the
  // student's existing files. This prevents an apparently-valid CRM
  // application from entering Inquiry only to fail silently in the worker.
  const routedPreflight = await prepareRoutedPortalDraftPreflight({
    authority: { draft: "course_finder", request: req },
    universityId: program.universityId,
    universityName: program.universityName,
    draft: {
      studentId: student.id,
      programId: program.id,
      level: program.degree ?? null,
      programName: program.name,
      universityName: program.universityName,
    },
    actorUserId: req.user!.id,
    ip: req.ip,
    // Student profile changes belong to the reviewed document-approval flow;
    // checking an application's readiness must not silently apply OCR fields.
    autoEnrich: req.user!.role !== "student",
  });
  if (
    eligibilityPreview.assessment.decision === "compatible" &&
    routedPreflight?.preflight.supported &&
    !routedPreflight.preflight.ready
  ) {
    res.status(422).json(buildPortalDraftPreflightError(routedPreflight));
    return;
  }

  const applicationCurrency = normalizeCourseFinderCurrency(program.currency);
  if (!applicationCurrency) {
    res.status(422).json({ error: "Program currency must be configured before creating financial records", code: "PROGRAM_CURRENCY_REQUIRED" });
    return;
  }
  let serviceFeeInstallments: ReturnType<typeof splitEvenMoneyInstallments> | null = null;
  if (program.serviceFeeAmount && program.serviceFeeAmount > 0) {
    try { serviceFeeInstallments = splitEvenMoneyInstallments(program.serviceFeeAmount); }
    catch { res.status(422).json({ error: "Program service fee is outside the supported monetary precision", code: "PROGRAM_SERVICE_FEE_INVALID" }); return; }
  }
  const effectiveFee = program.discountedFee ?? program.tuitionFee;
  const studentName = `${student.firstName || ""} ${student.lastName || ""}`.trim();

  // Business state and its receipts commit together. In particular, no portal
  // trigger can observe a half-created application after a late finance error.
  const outcome = await db.transaction(async (tx) => {
    const concurrentReplay = await readApplicationReplay(tx);
    if (concurrentReplay) return { replayed: true as const, receipt: concurrentReplay };
    const currentStudent = await assertCurrentApplicationAuthority(tx);
    if (!isStudentRole && !requestedSeason && currentStudent.season !== student.season) {
      throw Object.assign(new Error("Student season changed; refresh before applying"), { status: 409 });
    }
    const [currentProgramSnapshot] = await tx.select(programSnapshotColumns).from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(eq(programsTable.isActive, true), eq(universitiesTable.isActive, true), eq(programsTable.id, program.id))).for("share", { of: [programsTable, universitiesTable] });
    if (!currentProgramSnapshot || JSON.stringify(currentProgramSnapshot) !== JSON.stringify(program)) {
      throw Object.assign(new Error("Program details changed; refresh before applying"), { status: 409 });
    }
    const eligibility = await assessStudentApplicationEligibility(student.id, program.id, tx, true, undefined, admissionScope);
    assertReviewableApplicationIntent(eligibility.assessment);
    // A prior failed readiness check cannot become submission-ready merely
    // because the catalogue changed between preview and this transaction.
    if (routedPreflight?.preflight.supported && !routedPreflight.preflight.ready) {
      eligibility.assessment = { ...eligibility.assessment, decision: "review_required", reasons: [...eligibility.assessment.reasons, { code: "portal_preflight_requires_review", outcome: "review" }] };
    }
    const intentStage = await applicationIntentStage(tx, eligibility.assessment.decision);
    const retainedDocuments = uploadedDocumentIds.length > 0
      ? await tx.select().from(documentsTable).where(and(inArray(documentsTable.id, uploadedDocumentIds), eq(documentsTable.studentId, student.id), isNull(documentsTable.applicationId), isNull(documentsTable.deletedAt))).for("share")
      : [];
    if (retainedDocuments.length !== uploadedDocumentIds.length) {
      throw Object.assign(new Error("Student documents changed; refresh before applying"), { status: 409 });
    }
    async function commandAudit(userId: number | null, action: string, resource: string, resourceId: number, changes: object, ipAddress?: string) {
      await tx.insert(auditLogsTable).values({ userId, action, resource, resourceId, changes: JSON.stringify(changes), ipAddress: ipAddress || null });
    }
    const [application] = await tx.insert(applicationsTable).values({
      branchId: currentStudent.branchId,
      studentId: student.id,
      programId: program.id,
      universityId: program.universityId,
      agentId: student.agentId || null,
      // Preserve the platform ownership lane when an agency-owned student
      // applies through Course Finder. Agency-internal assignment remains on
      // students.agency_assigned_to_id and is intentionally not copied here.
      assignedToId: student.assignedToId || null,
      season,
      stage: intentStage,
      // Authenticated panel Course Finder "apply" = staff/admin (also agents).
      createdSource: "staff",
      programName: program.name,
      universityName: program.universityName,
      country: program.universityCountry || null,
      level: program.degree || null,
      instructionLanguage: program.language || null,
      tuitionFee: program.tuitionFee ?? null,
      discountedFee: program.discountedFee ?? null,
      scholarship: program.scholarship ?? null,
      commissionRate: program.commissionRate ?? null,
      serviceFeeAmount: program.serviceFeeAmount ?? null,
      applicationFee: program.applicationFee ?? null,
      enrollmentFee: program.enrollmentFee ?? null,
      depositFee: program.depositFee ?? null,
      advancedFee: program.advancedFee ?? null,
      languageFee: program.languageFee ?? null,
      currency: applicationCurrency,
      intake: eligibility.program?.publishedAdmission?.term ?? (program.intakes || null),
      notes: notes || null,
    }).returning();

    // Keep a reusable profile copy and bind only this request's newly uploaded
    // records to the application by referencing the same stored object.
    if (retainedDocuments.length > 0) {
      await tx.insert(documentsTable).values(retainedDocuments.map((document) => ({
        studentId: student.id,
        applicationId: application.id,
        name: document.name,
        type: document.type,
        status: document.status,
        fileKey: document.fileKey,
        fileUrl: document.fileUrl,
        mimeType: document.mimeType,
        sizeBytes: document.sizeBytes,
        extractedData: document.extractedData,
        confidenceScore: document.confidenceScore,
        fileData: document.fileData,
        notes: document.notes,
        source: "course_finder",
      })));
    }

    const eligibilityReceipt = await recordApplicationEligibility(tx, { applicationId: application.id, studentId: student.id,
      actorUserId: req.user!.id, source: "course_finder", purpose: "creation", assessment: eligibility });

    await commandAudit(req.user!.id, "create_application", "application", application.id,
      { studentId: student.id, programId: program.id, source: "course_finder" }, req.ip);

    const [appMadeStage] = await tx.select({ key: pipelineStagesTable.key })
      .from(pipelineStagesTable)
      .where(and(eq(pipelineStagesTable.entityType, "student"), eq(pipelineStagesTable.variant, "won")));
    const wonStage = eligibility.assessment.decision === "compatible" && appMadeStage && (currentStudent.status === "active" || currentStudent.status === "inactive") ? appMadeStage.key : null;
    if (wonStage) await tx.update(studentsTable).set({ status: wonStage }).where(eq(studentsTable.id, student.id));

    let commission = null;
    if (program.commissionRate && program.commissionRate > 0 && effectiveFee && effectiveFee > 0) {
      const universityCommAmount = Math.round((effectiveFee * program.commissionRate) + Number.EPSILON) / 100;
      const agentComm = await resolveAgentCommission(student.agentId, universityCommAmount, tx);
      [commission] = await tx.insert(commissionsTable).values({
        applicationId: application.id,
        studentId: student.id,
        agentId: agentComm.agentId,
        studentName,
        universityName: program.universityName,
        programName: program.name,
        isStateUniversity: ["public", "state"].includes((program.universityType ?? "").toLowerCase()),
        season,
        currency: applicationCurrency,
        programFee: String(effectiveFee),
        universityCommissionRate: String(program.commissionRate),
        universityCommissionAmount: String(universityCommAmount),
        universityCollected: "0",
        agentCommissionRate: agentComm.agentCommissionRate || "0",
        agentCommissionAmount: agentComm.agentCommissionAmount || "0",
        agentPaid: "0",
        subAgentId: agentComm.subAgentId,
        subAgentCommissionRate: agentComm.subAgentCommissionRate,
        subAgentCommissionAmount: agentComm.subAgentCommissionAmount,
        status: "potential",
        offsetAmount: "0",
      }).returning();
      await commandAudit(req.user!.id, "create_commission", "commission", commission.id,
        { studentName, source: "course_finder_apply" }, req.ip);
    }

    let serviceFee = null;
    if (program.serviceFeeAmount && program.serviceFeeAmount > 0) {
      const total = program.serviceFeeAmount;
      const installments = serviceFeeInstallments!;
      [serviceFee] = await tx.insert(serviceFeesTable).values({
        applicationId: application.id,
        studentId: student.id,
        agentId: student.agentId || null,
        studentName,
        universityName: program.universityName,
        isStateUniversity: ["public", "state"].includes((program.universityType ?? "").toLowerCase()),
        payerType: "student",
        season,
        currency: applicationCurrency,
        totalAmount: String(total),
        firstInstallmentAmount: installments.firstAmount,
        firstInstallmentPaidAt: null,
        secondInstallmentAmount: installments.secondAmount,
        secondInstallmentPaidAt: null,
        status: "pending",
      }).returning();
      await commandAudit(req.user!.id, "create_service_fee", "service_fee", serviceFee.id,
        { studentName, source: "course_finder_apply" }, req.ip);
    }

    const response = JSON.parse(JSON.stringify({ application, commission, serviceFee, status: application.stage, eligibilityReceipt }));
    // Postgres jsonb adds spacing; leave headroom under its 128 KiB constraint.
    if (Buffer.byteLength(JSON.stringify(response), "utf8") > 120_000) {
      throw Object.assign(new Error("Application result exceeds receipt size limit"), { status: 422 });
    }
    await tx.insert(applicationCreationRequestsTable).values({ actorUserId: req.user!.id,
      keyHash: command.keyHash, requestHash: command.requestHash, studentId: student.id,
      applicationId: application.id, response });
    return { replayed: false as const, receipt: { application, eligibilityReceipt }, wonStage };
  });
  const confirmation = creationConfirmation(outcome.receipt);
  if (outcome.replayed) { res.status(200).json(confirmation); return; }
  const { application } = outcome.receipt;
  const { wonStage } = outcome;

  // Portal automation auto-trigger (fire-and-forget — never blocks response).
  if (application.stage !== "eligibility_review") maybeEnqueuePortalSubmission({
    applicationId:  application.id,
    studentId:      application.studentId,
    newStage:       String(application.stage),
    universityName: application.universityName ?? null,
    universityId:   application.universityId ?? null,
    actorUserId:    req.user?.id ?? null,
  }).catch((err) =>
    console.error("[portal-auto] Trigger failed for new app", application.id, ":", err),
  );

  if (wonStage) void enqueueOnStageChange({ applicationId: application.id, studentId: student.id, newStage: wonStage, universityName: application.universityName ?? null, universityId: application.universityId ?? null, actorUserId: req.user!.id }).catch((err) => console.error("[portal-auto] Committed stage trigger failed", application.id, err));

  res.status(201).json(confirmation);
  } catch (error) {
    if (respondApplicationEligibilityProblem(res, error)) return;
    throw error;
  }
});

router.get("/wishlists", crmAction("course_finder.access"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const rows = await db.select().from(wishlistsTable).where(eq(wishlistsTable.userId, userId));
  res.json(rows.map(r => r.programId));
});

router.get("/wishlists/details", crmAction("course_finder.access"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const rows = await db.select().from(wishlistsTable).where(eq(wishlistsTable.userId, userId));
  if (rows.length === 0) { res.json([]); return; }
  const programIds = rows.map(r => r.programId);
  const programs = await db
    .select({
      id: programsTable.id,
      name: programsTable.name,
      degree: programsTable.degree,
      language: programsTable.language,
      duration: programsTable.duration,
      tuitionFee: programsTable.tuitionFee,
      priceValidFrom: programsTable.priceValidFrom,
      priceValidUntil: programsTable.priceValidUntil,
      discountedFee: programsTable.discountedFee,
      currency: programsTable.currency,
      scholarship: programsTable.scholarship,
      intakes: programsTable.intakes,
      universityId: programsTable.universityId,
      universityName: universitiesTable.name,
      universityCountry: universitiesTable.country,
      universityCity: universitiesTable.city,
      universityLogo: universitiesTable.logoUrl,
    })
    .from(programsTable)
    .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .where(and(eq(programsTable.isActive, true), eq(universitiesTable.isActive, true), inArray(programsTable.id, programIds)));
  res.json(programs);
});

router.post("/wishlists", crmAction("course_finder.access"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const programId = positiveApplicationCommandId(req.body?.programId);
  if (!programId) { res.status(400).json({ error: "programId required" }); return; }
  try {
    const row = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["course_finder.access"]);
      const [program] = await tx.select({id: programsTable.id}).from(programsTable)
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .where(and(eq(programsTable.id, programId), eq(programsTable.isActive, true), eq(universitiesTable.isActive, true))).for("share");
      if (!program) return null;
      const [created] = await tx.insert(wishlistsTable).values({userId, programId}).returning();
      return created;
    });
    if (!row) { res.status(404).json({error: "Program not found"}); return; }
    res.status(201).json(row);
  } catch (error) {
    if ((error as {code?: string})?.code !== "23505" && (error as {cause?: {code?: string}})?.cause?.code !== "23505") throw error;
    res.status(409).json({ error: "Already in wishlist" });
  }
});

router.delete("/wishlists/:programId", crmAction("course_finder.access"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const programId = positiveApplicationCommandId(req.params.programId);
  if (!programId) { res.status(400).json({ error: "Invalid programId" }); return; }
  await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["course_finder.access"]);
    return tx.delete(wishlistsTable)
      .where(and(eq(wishlistsTable.userId, userId), eq(wishlistsTable.programId, programId)))
  });
  res.sendStatus(204);
});

router.use(handleWriteAuthorityError);
export default router;
