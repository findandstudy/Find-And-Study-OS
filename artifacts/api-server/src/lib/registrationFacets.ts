import { and, eq, sql, type SQL } from "drizzle-orm";
import { db, programsTable as p, universitiesTable as u, countriesTable as country } from "@workspace/db";
import { admissionRuleSelection } from "./applicationEligibilityRepository";
import { effectiveAdmissionRequirements } from "./applicationEligibilityContext";
import { evaluateProgramEligibility, type EligibilityAnswers, type EligibilityCatalogs } from "./programEligibility";

// Group only rows with identical academic and nationality inputs. This keeps long
// descriptions, evidence and per-program identifiers out of the filter response.
// Price preferences do not affect academic eligibility. Monetary filtering uses
// the actual projected price on the paged query, never this summary.
export async function registrationFacets(scope: SQL[], answers: EligibilityAnswers, catalogs: EligibilityCatalogs, now: Date) {
  const maxGroups = 12000;
  const groups = await db.select({
    id: sql<number>`min(${p.id})`, count: sql<number>`count(*)::int`,
    universityId: u.id, university: u.name, country: u.country, code: country.code,
    degree:p.degree, language:p.language, field:p.field, currency:p.currency,
    ...admissionRuleSelection,
  }).from(p).innerJoin(u, eq(p.universityId, u.id))
    .leftJoin(country,sql`lower(trim(${country.name})) = lower(trim(${u.country}))`)
    .where(and(...scope))
    .groupBy(u.id, country.code, p.degree, p.language, p.field, p.currency,
      p.requiredEducationLevel, p.minGradeValue, p.gradeScale, p.languageRequirements,
      p.satRequirement, p.conditionalAdmission, p.minGpa, p.minLanguageScore,
      p.admissionSourceUrl, p.admissionVerifiedAt, p.admissionValidUntil)
    .limit(maxGroups+1);
  const rows = new Map<string, { universityId: number; language: string | null; field: string | null; count: number }>();
  const universities = new Map<number, { id:number; name:string; country:string; code:string|null }>();
  const currencies = new Set<string>();
  for (const group of groups.slice(0,maxGroups)) {
    const {id, universityId, degree, code, field, language, currency, programAdmission, institutionAdmission} = group;
    const check = evaluateProgramEligibility(answers, {
      id, degree, countryCode:code, field, ...effectiveAdmissionRequirements(programAdmission,institutionAdmission),
    },catalogs,now);
    if (check.academicStatus==="not_met" || check.decision==="nationality_blocked" || check.decision==="nationality_required") continue;
    universities.set(universityId,{id:universityId,name:group.university,country:group.country,code});
    if (currency && /^[A-Z]{3}$/.test(currency)) currencies.add(currency);
    const key = JSON.stringify([universityId,language,field]);
    const current = rows.get(key) ?? { universityId, language, field, count:0 };
    current.count += group.count;
    rows.set(key,current);
  }
  return { rows:[...rows.values()], universities:[...universities.values()], currencies:[...currencies].sort(),
    partial:groups.length>maxGroups };
}
