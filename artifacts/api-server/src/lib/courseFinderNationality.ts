import type { Request } from "express";
import { createHash } from "node:crypto";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { db, countriesTable, leadsTable, studentsTable, universitiesTable, usersTable } from "@workspace/db";
import { nationalityCodeFromCatalog } from "@workspace/api-zod/nationalities";
import { evaluateProgramEligibility } from "@workspace/portal-runner/admission/programEligibility";
import { assertCanAccessStudent } from "./studentAccess";
import { currentApplicationAgencyAuthority } from "./applicationAgencyAuthority";
import { STAFF_ROLES, AGENT_ROLES, ADMIN_ROLES, isAgentRole } from "./roles";
import { canAccessAssignedRecord, getEffectivePermissionSet } from "./permissions";
import { isInBranchScope } from "./branchScope";

export class NationalitySearchError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
const problem = (status: number, code: string): never => { throw new NationalitySearchError(status, code); };
export type ApplicantNationalityContext = {
  schemaVersion: 1; authorizationEffect: "NONE";
  nationalityCode: string | null; source: "student" | "lead" | "declaration" | "missing";
  countries: Array<{ name: string; code: string }>;
};
const scalar = (raw: unknown): string | undefined => raw === undefined ? undefined
  : typeof raw === "string" && raw.length <= 160 ? raw : problem(400, "INVALID_NATIONALITY_CONTEXT");

/** Resolves only the actual applicant. An agency's own nationality is never used. */
export async function applicantNationalityContext(req: Request): Promise<ApplicantNationalityContext> {
  const countries = await db.select({ name: sql<string>`left(${countriesTable.name},161)`, code: sql<string>`left(${countriesTable.code},3)` })
    .from(countriesTable).orderBy(countriesTable.name).limit(501);
  if (countries.length > 500) problem(409, "NATIONALITY_CATALOG_REVIEW_REQUIRED");
  const choices = countries.filter(x => x.name.length <= 160 && /^[A-Z]{2}$/.test(x.code));
  const requestedStudent = scalar(req.query.studentId);
  const requestedLead = scalar(req.query.leadId);
  if (requestedStudent !== undefined && requestedLead !== undefined) problem(400, "INVALID_NATIONALITY_CONTEXT");
  const declared = scalar(req.query.nationalityCode);
  let stored: unknown;
  let hasStudent = false;
  let hasLead = false;
  if (requestedLead !== undefined) {
    const user = req.user;
    if (!user?.isActive) return problem(401, "APPLICANT_CONTEXT_UNAVAILABLE");
    if (![...STAFF_ROLES, ...AGENT_ROLES].includes(user.role as never)) problem(403, "APPLICANT_CONTEXT_UNAVAILABLE");
    if (!/^[1-9]\d{0,9}$/.test(requestedLead)) problem(400, "INVALID_NATIONALITY_CONTEXT");
    const [lead] = await db.select({ nationality: sql<string | null>`left(${leadsTable.nationality},161)`, agentId: leadsTable.agentId, branchId: leadsTable.branchId, assignedToId: leadsTable.assignedToId })
      .from(leadsTable).where(and(eq(leadsTable.id, Number(requestedLead)), isNull(leadsTable.deletedAt)));
    if (!lead) return problem(404, "APPLICANT_CONTEXT_UNAVAILABLE");
    if (isAgentRole(user.role)) {
      const [actor] = await db.select({ managingAgentId: usersTable.managingAgentId, permissions: usersTable.agentStaffPermissions }).from(usersTable).where(eq(usersTable.id, user.id));
      if (user.role === "agent_staff" && (!Array.isArray(actor?.permissions) || !actor.permissions.includes("leads") || !actor.permissions.includes("course_finder"))) problem(403, "APPLICANT_CONTEXT_UNAVAILABLE");
      try { await currentApplicationAgencyAuthority(db, { ...user, managingAgentId: actor?.managingAgentId ?? null }, lead.agentId); }
      catch { return problem(404, "APPLICANT_CONTEXT_UNAVAILABLE"); }
    } else if (!(ADMIN_ROLES as readonly string[]).includes(user.role)) {
      if (!await isInBranchScope(user.id, user.role, lead.branchId, user)) problem(404, "APPLICANT_CONTEXT_UNAVAILABLE");
      const permissions = await getEffectivePermissionSet(user);
      if ((lead.agentId !== null && !permissions.has("records.view_others")) || !canAccessAssignedRecord(permissions, lead.assignedToId, user.id)) problem(404, "APPLICANT_CONTEXT_UNAVAILABLE");
    }
    stored = lead.nationality; hasLead = true;
  } else if (requestedStudent !== undefined) {
    if (!req.user?.isActive) problem(401, "APPLICANT_CONTEXT_UNAVAILABLE");
    if (![...STAFF_ROLES, ...AGENT_ROLES, "student"].includes(req.user!.role as never)) problem(403, "APPLICANT_CONTEXT_UNAVAILABLE");
    if (!/^[1-9]\d{0,9}$/.test(requestedStudent)) problem(400, "INVALID_NATIONALITY_CONTEXT");
    if (req.user!.role === "agent_staff") {
      const [actor] = await db.select({ permissions: usersTable.agentStaffPermissions }).from(usersTable).where(eq(usersTable.id, req.user!.id));
      if (!Array.isArray(actor?.permissions) || !actor.permissions.includes("students") || !actor.permissions.includes("course_finder")) problem(403, "APPLICANT_CONTEXT_UNAVAILABLE");
    }
    const access = await assertCanAccessStudent(req, Number(requestedStudent));
    if (!access.ok) problem(404, "APPLICANT_CONTEXT_UNAVAILABLE");
    if (access.ok) {
      if (isAgentRole(req.user!.role)) {
        const [actor] = await db.select({ managingAgentId: usersTable.managingAgentId }).from(usersTable).where(eq(usersTable.id, req.user!.id));
        try { await currentApplicationAgencyAuthority(db, { ...req.user!, managingAgentId: actor?.managingAgentId ?? null }, access.student.agentId); }
        catch { problem(404, "APPLICANT_CONTEXT_UNAVAILABLE"); }
      }
      stored = access.student.nationality; hasStudent = true;
    }
  } else if (req.user?.role === "student") {
    if (!req.user.isActive) problem(403, "APPLICANT_CONTEXT_UNAVAILABLE");
    const own = await db.select({ nationality: sql<string | null>`left(${studentsTable.nationality},161)` }).from(studentsTable)
      .where(and(eq(studentsTable.userId, req.user.id), isNull(studentsTable.deletedAt))).limit(2);
    if (own.length !== 1) problem(409, "APPLICANT_CONTEXT_UNAVAILABLE");
    stored = own[0].nationality; hasStudent = true;
  }
  const known = nationalityCodeFromCatalog(stored, countries);
  // A supplied declaration cannot overwrite a known student nationality.
  const nationalityCode = known ?? nationalityCodeFromCatalog(declared, countries);
  if (declared && !nationalityCode) problem(400, "INVALID_NATIONALITY_CODE");
  return { schemaVersion: 1, authorizationEffect: "NONE", nationalityCode,
    source: known && hasStudent ? "student" : known && hasLead ? "lead" : nationalityCode ? "declaration" : "missing", countries: choices };
}

/** Fresh bounded institution policy reads precede every cache lookup. No N+1
 * programme reads; exclusion applies in SQL before pagination/count/facets. */
export async function courseFinderNationalityScope(req: Request, required = false, verifiedContext?: ApplicantNationalityContext) {
  const mode = scalar(req.query.applicationSearch) ?? (required ? "1" : undefined);
  if (mode === undefined && req.query.nationalityCode === undefined && req.query.studentId === undefined && req.query.leadId === undefined) return null;
  if (mode !== "1") problem(400, "INVALID_APPLICATION_SEARCH_MODE");
  const context = verifiedContext ?? await applicantNationalityContext(req);
  if (!context.nationalityCode) problem(422, "NATIONALITY_REQUIRED");
  const rows = await db.select({
    id: universitiesTable.id,
    nationalityPolicy: sql<string>`CASE WHEN octet_length(${universitiesTable.nationalityPolicy}) <= 80 THEN ${universitiesTable.nationalityPolicy} ELSE 'unknown' END`,
    acceptedNationalityCodes: sql<unknown>`CASE WHEN octet_length(${universitiesTable.acceptedNationalityCodes}::text) <= 8192 THEN ${universitiesTable.acceptedNationalityCodes} ELSE '{"requiresReview":true}'::jsonb END`,
    nationalityExclusions: sql<unknown>`CASE WHEN octet_length(${universitiesTable.nationalityExclusions}::text) > 8192 THEN '{"requiresReview":true}'::jsonb ELSE ${universitiesTable.nationalityExclusions} END`,
    nationalitySourceUrl: sql<string | null>`CASE WHEN octet_length(${universitiesTable.admissionSourceUrl}) <= 2000 THEN ${universitiesTable.admissionSourceUrl} ELSE NULL END`,
    nationalityVerifiedAt: universitiesTable.admissionVerifiedAt, nationalityValidUntil: universitiesTable.admissionValidUntil,
  }).from(universitiesTable).orderBy(universitiesTable.id).limit(10001);
  if (rows.length > 10000) problem(409, "NATIONALITY_CATALOG_REVIEW_REQUIRED");
  const now = new Date();
  const blocked = rows.filter(row => evaluateProgramEligibility({ nationalityCode: context.nationalityCode! },
    { ...row, languageRequirements: [] }, { grades: [], exams: [], currencies: [] }, now).decision === "nationality_blocked").map(row => row.id);
  return { context, condition: blocked.length ? notInArray(universitiesTable.id, blocked) : undefined,
    key: createHash("sha256").update(JSON.stringify([context.nationalityCode, blocked])).digest("hex") };
}
