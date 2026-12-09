import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, universityApplicationPeriodsTable, universityOnboardingTable } from "@workspace/db";
import {
  partnerProgrammeRevisionKey, publishedProgrammeAdmission, publishedProgrammeAdmissionKey, publishedProgrammeAdmissionSource,
  type PublishedProgrammeAdmission, type PublishedProgrammeRules,
} from "@workspace/api-zod/university-partner-intake";

export type ProgrammeApplicationScope = { academicYear?: string | number | null; intake?: string | null };
export type PublishedAdmissionSelection = {
  publishedAt?: string;
  validUntil?: string;
  academicYear?: number;
  revision?: number;
  periodId?: number;
  term?: string;
  rules?: PublishedProgrammeRules;
  issue?: "programme_publication_requires_review" | "programme_intake_requires_review";
};
type Period = { id: number; term: string; campus: string | null };
type Context = { linkedPeriodId: number | null; offeredIntakes: string | null; scope?: ProgrammeApplicationScope };
const normalized = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

export function selectPublishedProgrammeAdmission(publication: PublishedProgrammeAdmission, periods: Period[], context: Context): PublishedAdmissionSelection {
  const { general, periods: overrides, publishedAt, academicYear } = publication;
  const yearEnd = new Date(Date.UTC(academicYear + 2, 0, 1) - 1).toISOString();
  const intake = context.scope?.intake?.trim();
  const offered = new Set(context.offeredIntakes?.split(/[,;\n]+/).map(normalized).filter(Boolean));
  const linked = periods.find(period => period.id === context.linkedPeriodId);
  const requested = intake || linked?.term || (offered.size === 1 ? [...offered][0] : "");
  const matches = requested ? periods.filter(period => [period.term, [period.term, period.campus].filter(Boolean).join(" · ")]
    .some(name => normalized(name) === normalized(requested))) : [];
  const selected = !intake && linked ? linked : matches.length === 1 ? matches[0] : undefined;
  const periodRules = overrides.find(row => row.id === selected?.id && row.term === selected.term && row.campus === selected.campus);
  const rules = periodRules ? {
    values: { ...general.values, ...periodRules.values },
    review: [...new Set([...general.review.filter(field => periodRules.values[field] === undefined), ...periodRules.review])],
  } : general;
  const invalidScope = overrides.length && (!selected || overrides.some(row => row.id === selected.id) && !periodRules);
  return { publishedAt, validUntil: yearEnd, academicYear, revision: publication.revision, periodId: selected?.id,
    term: selected && [selected.term, selected.campus].filter(Boolean).join(" · "), rules,
    issue: invalidScope ? "programme_intake_requires_review" : undefined };
}

export async function loadPublishedProgrammeAdmission(executor: Pick<typeof db, "select">, lock: boolean,
  programId: number, universityId: number, context: Context, now: Date): Promise<PublishedAdmissionSelection | undefined> {
  const requestedYear = context.scope?.academicYear;
  const parsedYear = requestedYear != null && /^\d{4}$/.test(String(requestedYear)) ? Number(requestedYear) : undefined;
  const explicitYear = parsedYear !== undefined && parsedYear >= 2000 && parsedYear <= 2200 ? parsedYear : undefined;
  const linkedPeriodQuery = explicitYear === undefined && context.linkedPeriodId != null ? executor.select({
    year: universityApplicationPeriodsTable.academicYear,
  }).from(universityApplicationPeriodsTable).where(and(eq(universityApplicationPeriodsTable.id, context.linkedPeriodId),
    eq(universityApplicationPeriodsTable.universityId, universityId), eq(universityApplicationPeriodsTable.isActive, true))).limit(1) : undefined;
  const [linked] = linkedPeriodQuery ? await (lock ? linkedPeriodQuery.for("share") : linkedPeriodQuery) : [];
  const academicYear = explicitYear ?? linked?.year ?? now.getUTCFullYear();
  const key = publishedProgrammeAdmissionKey(programId);
  const entry = sql`${universityOnboardingTable.entries} -> CAST(${key} AS text)`;
  const query = executor.select({
    entry: sql<unknown>`CASE WHEN octet_length((${entry})::text) <= 524288 THEN ${entry} ELSE NULL END`,
    publishedAt: universityOnboardingTable.publishedAt, revision: universityOnboardingTable.revision,
    programmeRevisionBase: sql<string | null>`${universityOnboardingTable.entries} -> CAST(${partnerProgrammeRevisionKey} AS text) ->> 'value'`,
  }).from(universityOnboardingTable).where(and(eq(universityOnboardingTable.universityId, universityId),
    eq(universityOnboardingTable.academicYear, academicYear), isNotNull(universityOnboardingTable.publishedAt),
    sql`${universityOnboardingTable.entries} ? ${key}`)).limit(1);
  const [row] = await (lock ? query.for("share") : query);
  if (!row) return undefined;
  if (requestedYear != null && explicitYear === undefined) return { issue: "programme_intake_requires_review" };
  const stored = row.entry as { source?: unknown; value?: unknown; actor?: unknown; draft?: unknown; decision?: unknown; baseline?: unknown } | null;
  const review: PublishedAdmissionSelection = { issue: "programme_publication_requires_review" };
  if (stored?.source !== publishedProgrammeAdmissionSource || stored.actor !== "staff" || stored.draft !== false ||
    stored.decision !== "approve" || typeof stored.value !== "string") return review;
  let value: unknown;
  try { value = JSON.parse(stored.value); } catch { return review; }
  const decoded = publishedProgrammeAdmission.safeParse(value);
  if (!decoded.success) return review;
  const publication = decoded.data;
  const exactRevision = publication.revision + 1 === row.revision;
  const revising = row.programmeRevisionBase === publication.publishedAt && publication.revision + 1 < row.revision;
  if (publication.programId !== programId || publication.universityId !== universityId || publication.academicYear !== academicYear ||
    (!exactRevision && !revising) || String(publication.revision) !== stored.baseline ||
    publication.publishedAt !== row.publishedAt?.toISOString() || Date.parse(publication.publishedAt) > now.getTime() ||
    now.getUTCFullYear() > academicYear + 1) return review;
  if (!publication.periods.length) return selectPublishedProgrammeAdmission(publication, [], context);
  const periodsQuery = executor.select({ id: universityApplicationPeriodsTable.id, term: universityApplicationPeriodsTable.termName,
    campus: universityApplicationPeriodsTable.campusName }).from(universityApplicationPeriodsTable)
    .where(and(eq(universityApplicationPeriodsTable.universityId, universityId), eq(universityApplicationPeriodsTable.academicYear, academicYear),
      eq(universityApplicationPeriodsTable.isActive, true))).limit(251);
  const periods = await (lock ? periodsQuery.for("share") : periodsQuery);
  return selectPublishedProgrammeAdmission(publication, periods.length > 250 ? [] : periods, context);
}
