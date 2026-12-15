import { publicCatalogRequirements } from "../lib/publicCatalogRequirements";
import { publicCatalogPath } from "../lib/publicCatalogRouteContract";
import { programWithCurrentPublicFees, projectPublicTuition } from "../lib/publicCatalogTuition";
import { readPublicCatalogPrices } from "../lib/publicCatalogPriceReadModel";
import { publicRegistrationConditions } from "../lib/publicCatalogQueryPolicy";
import { admissionRuleSelection } from "../lib/applicationEligibilityRepository";
import { effectiveAdmissionRequirements } from "../lib/applicationEligibilityContext";
import { rejectInvalidExamScores, loadExams, loadGradingSystems } from "../lib/examCatalog";
import { Router, type IRouter } from "express";
import { and, eq, sql, or, ilike, inArray } from "drizzle-orm";
import { z } from "zod/v4";
import { db, programsTable, universitiesTable, countriesTable, catalogOptionsTable } from "@workspace/db";
import { evaluateProgramEligibility, freezeProgramAlternatives } from "../lib/programEligibility";
import { publicStudentMatchingLimiter } from "../lib/limiters";

const router: IRouter = Router();

const code = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);
const answersSchema = z.object({
  nationalityCode: code,
  // Browse state is transient, never part of a signed admissions profile.
  browseSearch: z.string().trim().max(120).optional(),
  browseLanguage: z.string().trim().max(120).optional(),
  previewOnly:z.literal(true).optional(),
  browseAfterId: z.number().int().min(0).max(2147483647).optional(),
  selectedProgramId: z.number().int().positive().max(2147483647).optional(),
  languageTestDate: z.string().datetime().optional(),
  languageSubscores: z.record(z.string().min(1).max(80),z.number().finite().min(0).max(1000))
    .refine(scores => Object.keys(scores).length <= 64).optional(),
  educationCountryCode: code.optional(),
  completedEducationLevel: z.string().trim().min(1).max(80).optional(),
  targetEducationLevel: z.string().trim().min(1).max(80).optional(),
  gradeValue: z.number().finite().min(0).max(1000).optional(),
  gradeScale: z.string().trim().min(1).max(40).optional(),
  languageTest: z.string().trim().min(1).max(40).optional(),
  languageOverall: z.number().finite().min(0).max(1000).optional(),
  preferredCountryCodes: z.array(code).max(20).default([]),
  preferredFields: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  budgetAmount: z.number().finite().nonnegative().max(10_000_000).optional(),
  budgetCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
}).strict();

router.post("/public/student-registration/matches", publicStudentMatchingLimiter, async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  const parsed = answersSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "INVALID_MATCHING_PROFILE", fields: parsed.error.issues.map(issue => issue.path.join(".")) });
    return;
  }
  if(await rejectInvalidExamScores(res,parsed.data))return;
  const {selectedProgramId,browseAfterId,browseSearch,browseLanguage,previewOnly,...answers} = parsed.data;
  res.setHeader("Cache-Control", "private, no-store");
  const [country] = await db.select({code:countriesTable.code}).from(countriesTable).where(eq(countriesTable.code,answers.nationalityCode)).limit(1);
  if (!country) { res.status(400).json({error:"NATIONALITY_UNKNOWN"}); return; }
  const [grades,exams,currencies] = await Promise.all([
    loadGradingSystems(),loadExams(),
    db.select({value:catalogOptionsTable.value}).from(catalogOptionsTable).where(and(eq(catalogOptionsTable.category,"currency"),eq(catalogOptionsTable.isActive,true))),
  ]);
  const catalogs={grades,exams,currencies:currencies.map(row=>row.value)};
  const evaluatedAt=new Date();
  const published = await publicRegistrationConditions();
  const conditions = [...published];
  const targetAliases: Record<string, string[]> = {
    bachelor: ["bachelor", "undergraduate", "lisans"], master: ["master", "postgraduate", "yüksek lisans", "yuksek lisans"],
    doctorate: ["doctorate", "doctoral", "phd", "doktora"], diploma: ["diploma", "associate", "ön lisans", "on lisans"],
  };
  if (answers.targetEducationLevel) {
    const key = answers.targetEducationLevel.toLowerCase();
    const aliases = Object.hasOwn(targetAliases, key) ? targetAliases[key] : [answers.targetEducationLevel];
    conditions.push(or(...aliases.map(alias => ilike(programsTable.degree, `%${alias.replace(/[\\%_]/g, "\\$&")}%`)))!);
    if (key === "bachelor") {
      conditions.push(sql`${programsTable.degree} !~* '(y[üu]ksek|[öo]n)[[:space:]-]*lisans'`);
    }
  }
  if (answers.preferredCountryCodes.length) conditions.push(inArray(countriesTable.code, answers.preferredCountryCodes));
  if (answers.preferredFields.length) conditions.push(or(...answers.preferredFields.map(field => ilike(programsTable.field, field)))!);
  const selectCandidates = () => db.select({
    id: programsTable.id,
    name: programsTable.name,
    universityId: universitiesTable.id,
    universityName: universitiesTable.name,
    country: universitiesTable.country,
    countryCode: countriesTable.code,
    city: universitiesTable.city,
    degree: programsTable.degree,
    field: programsTable.field,
    language: programsTable.language,
    priceValidFrom: programsTable.priceValidFrom, priceValidUntil:programsTable.priceValidUntil,
    feeType: programsTable.feeType,
    tuitionFee: programsTable.tuitionFee,
    discountedFee: programsTable.discountedFee,
    currency: programsTable.currency,
    ...admissionRuleSelection,
  }).from(programsTable)
    .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .leftJoin(countriesTable, sql`lower(trim(${countriesTable.name})) = lower(trim(${universitiesTable.country}))`)
;
  const browsing = browseAfterId !== undefined;
  if (browsing) {
    conditions.push(sql`${programsTable.id} > ${browseAfterId}`);
    if (browseLanguage) conditions.push(sql`trim(${programsTable.language}) = ${browseLanguage}`);
    const terms = browseSearch?.split(/\s+/).filter(Boolean) ?? [];
    for (const term of terms) {
      const pattern = "%" + term.replace(/[\\%_]/g, "\\$&") + "%";
      conditions.push(or(ilike(programsTable.name,pattern),ilike(universitiesTable.name,pattern))!);
    }
  }
  const page = selectedProgramId && previewOnly ? [] : await selectCandidates().where(and(...conditions))
    .orderBy(...(browsing ? [programsTable.id] : [universitiesTable.name, programsTable.name, programsTable.id]))
    .limit(1001);
  const candidates = page.slice(0, 1000);

  const asProgram = (row: typeof candidates[number]) => {
    const { programAdmission, institutionAdmission, priceValidFrom, priceValidUntil, ...publicFields } = programWithCurrentPublicFees(row,evaluatedAt);
    return { ...publicFields, ...effectiveAdmissionRequirements(programAdmission, institutionAdmission), fee: publicFields.discountedFee ?? publicFields.tuitionFee };
  };
  const evaluated = candidates.map(row => {
    const program = asProgram(row);
    const assessment=evaluateProgramEligibility(answers,program,catalogs,evaluatedAt);
    return {...program,...assessment,status:assessment.decision==="compatible"?"compatible" as const:assessment.decision==="nationality_blocked"||assessment.decision==="nationality_required"?"not_met" as const:"review_required" as const};
  });
  // A declaration below an academic threshold can still be selected for adviser
  // review. It creates no application or portal-submission authority here.
  const allowed=evaluated.filter(row=>row.status!=="not_met");
  // Known failed criteria may still be reviewed in a direct preview, but
  // must not appear as suggested matches or inflate the destination totals.
  const visible = browsing ? allowed.filter(row => row.academicStatus !== "not_met") : allowed.slice(0, 100);
  let preview:ReturnType<typeof freezeProgramAlternatives>|null=null;
  let previewAlternativeSearchLimited=false;
  let details;

  if (selectedProgramId) {
    const [selected]=await selectCandidates().where(and(eq(programsTable.id,selectedProgramId),...published)).limit(1);
    if (!selected) {res.status(422).json({error:"SELECTED_PROGRAM_UNAVAILABLE"});return;}
    // Public program information only. Avoid loading long descriptions for the
    // entire catalogue or storing them in the immutable eligibility preview.
    const [info] = await db.select({
      id:programsTable.id, description:programsTable.description, requirements:programsTable.requirements,
      intakes:programsTable.intakes, duration:programsTable.duration,
      applicationFee:programsTable.applicationFee, enrollmentFee:programsTable.enrollmentFee,
      depositFee:programsTable.depositFee, scholarship:programsTable.scholarship, languageFee:programsTable.languageFee,
      priceValidFrom:programsTable.priceValidFrom, priceValidUntil:programsTable.priceValidUntil,
      universityType:universitiesTable.universityType,
    }).from(programsTable).innerJoin(universitiesTable,eq(programsTable.universityId,universitiesTable.id))
      .where(and(eq(programsTable.id,selectedProgramId),...published)).limit(1);
    if (!info) {res.status(422).json({error:"SELECTED_PROGRAM_UNAVAILABLE"});return;}
    const canonicalPath=publicCatalogPath({locale:"en",entityType:"program",id:info.id,name:selected.name});
    const prices=await readPublicCatalogPrices([info.id],evaluatedAt);
    details={...programWithCurrentPublicFees(info,evaluatedAt),
      requirements:publicCatalogRequirements(info.requirements,{canonicalPath,id:info.id}),
      tuition:projectPublicTuition(selected,prices.get(info.id)??[])};

    const assessment=evaluateProgramEligibility(answers,asProgram(selected),catalogs,evaluatedAt);
    if (assessment.decision==="nationality_blocked"||assessment.decision==="nationality_required") {res.status(422).json({error:"SELECTED_PROGRAM_NATIONALITY_NOT_ACCEPTED"});return;}
    const alternatives=await selectCandidates().where(and(
      ...published,
      sql`lower(trim(${programsTable.name})) = lower(trim(${selected.name}))`,
      sql`lower(trim(${programsTable.language})) = lower(trim(${selected.language}))`,
      sql`lower(trim(${universitiesTable.country})) = lower(trim(${selected.country}))`,
    )).orderBy(programsTable.id).limit(1000);
    preview=freezeProgramAlternatives({selected:asProgram(selected),answers,candidates:alternatives.map(asProgram),catalogs,now:evaluatedAt});
    previewAlternativeSearchLimited=alternatives.length===1000;
  }
  const destinationMap = new Map<string, { code: string; name: string; compatible: number; reviewRequired: number }>();
  for (const row of visible) {
    if (!row.countryCode) continue;
    const current = destinationMap.get(row.countryCode) ?? { code: row.countryCode, name: row.country, compatible: 0, reviewRequired: 0 };
    if (row.status === "compatible") current.compatible++;
    else current.reviewRequired++;
    destinationMap.set(row.countryCode, current);
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    preview, details,
    destinations: [...destinationMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    programs: browsing ? visible.map(({ id, name, universityName, country, countryCode, degree, field, language, status, academicStatus }) =>
      ({ id, name, universityName, country, countryCode, degree, field, language, status, academicStatus })) : visible,
    meta: {
      evaluated: evaluated.length,
      compatible: evaluated.filter(row => row.status === "compatible").length,
      reviewRequired: evaluated.filter(row => row.status === "review_required").length,
      excluded: evaluated.filter(row => row.status === "not_met").length,
      truncated: page.length > candidates.length || (!browsing && allowed.length > 100),
      nextAfterId: browsing && page.length > candidates.length ? candidates[candidates.length - 1].id : undefined,
      alternativeSearchLimited: previewAlternativeSearchLimited,
    },
  });
});

export default router;
