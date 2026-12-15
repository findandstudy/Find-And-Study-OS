import { publicCatalogRequirements } from "../lib/publicCatalogRequirements";
import { publicCatalogPath } from "../lib/publicCatalogRouteContract";
import { programWithCurrentPublicFees, projectPublicTuition, publicMinorAmount } from "../lib/publicCatalogTuition";
import { readPublicCatalogPrices } from "../lib/publicCatalogPriceReadModel";
import { publicRegistrationConditions } from "../lib/publicCatalogQueryPolicy";
import { admissionRuleSelection } from "../lib/applicationEligibilityRepository";
import { effectiveAdmissionRequirements } from "../lib/applicationEligibilityContext";
import { rejectInvalidExamScores, loadExams, loadGradingSystems } from "../lib/examCatalog";
import { Router, type IRouter } from "express";
import { and, eq, sql, or, ilike, inArray } from "drizzle-orm";
import { z } from "zod/v4";
import { db, programsTable, universitiesTable, countriesTable, catalogOptionsTable, priceComponentsTable } from "@workspace/db";
import { evaluateProgramEligibility, freezeProgramAlternatives } from "../lib/programEligibility";
import { publicStudentMatchingLimiter } from "../lib/limiters";
import { courseFinderUniversityLogoUrl } from "../lib/courseFinderVisibility";
import { registrationFacets } from "../lib/registrationFacets";

const router: IRouter = Router();

const code = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);
const answersSchema = z.object({
  nationalityCode: code,
  // Browse state is transient, never part of a signed admissions profile.
  browseSearch: z.string().trim().max(120).optional(),
  browseLanguage: z.string().trim().max(120).optional(),
  // A page in the interactive browser is independent of the legacy ID cursor.
  cards: z.object({
    offset: z.number().int().min(0).max(10_000_000),
    sort: z.enum(["university", "program"]).default("university"),
    universityId: z.number().int().positive().max(2147483647).optional(),
    field: z.string().trim().min(1).max(240).optional(),
    tuition: z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      min: z.number().finite().min(0).max(100_000_000).optional(),
      max: z.number().finite().min(0).max(100_000_000).optional(),
    }).strict().refine(range => (range.min ?? 0) <= (range.max ?? Infinity)).optional(),
  }).strict().optional(),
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
  const {selectedProgramId,browseAfterId,browseSearch,browseLanguage,previewOnly,cards,...answers} = parsed.data;
  if (cards && (selectedProgramId || previewOnly || browseAfterId !== undefined)) {
    res.status(400).json({error:"INVALID_MATCHING_PROFILE"}); return;
  }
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
  const unfiltered = cards?.offset === 0 && !browseSearch && !browseLanguage && !cards.field &&
    !cards.universityId && !cards.tuition && !answers.preferredCountryCodes.length && !answers.preferredFields.length;
  const facets = unfiltered ? await registrationFacets(conditions, answers, catalogs, evaluatedAt) : undefined;
  if (answers.preferredCountryCodes.length) conditions.push(inArray(countriesTable.code, answers.preferredCountryCodes));
  const fields = cards?.field ? [cards.field] : answers.preferredFields;
  if (fields.length) conditions.push(or(...fields.map(field =>
    sql`lower(trim(regexp_replace(${programsTable.field}, '[[:space:]]+', ' ', 'g'))) = lower(${field.replace(/\s+/g, " ")})`))!);
  if (cards?.universityId) conditions.push(eq(universitiesTable.id,cards.universityId));
  if (cards?.tuition) {
    // Avoid filling the scan window with unrelated fees. Retain candidates that
    // might have a matching intake price even if their legacy currency differs.
    // The bounded, verified public projection below always makes the final check.
    const {currency,min=0,max}=cards.tuition;
    const fee=sql`coalesce(${programsTable.discountedFee},${programsTable.tuitionFee})`;
    const pc=priceComponentsTable;
    const unit=publicMinorAmount(1,currency);
    const minorUnits=unit ? Math.round(1/unit) : null;
    conditions.push(or(
      and(sql`upper(trim(${programsTable.currency})) = ${currency}`, sql`${fee} >= ${min}::real`,
        max==null ? undefined : sql`${fee} <= ${max}::real`),
      sql`exists (
        select 1 from ${pc}
        where ${pc.programId} = ${programsTable.id} and ${pc.componentType} = 'TUITION'
          and ${pc.status} = 'ACTIVE' and upper(trim(${pc.currencyCode})) = ${currency}
          and ${pc.amountMinor} >= ${min}::numeric * ${minorUnits}::numeric
          ${max==null ? sql`` : sql`and ${pc.amountMinor} <= ${max}::numeric * ${minorUnits}::numeric`}
      )`
    )!);
  }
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
    .leftJoin(countriesTable, sql`lower(trim(${countriesTable.name})) = lower(trim(${universitiesTable.country}))`);
  const browsing = browseAfterId !== undefined || !!cards;
  if (browsing) {
    if (browseAfterId !== undefined) conditions.push(sql`${programsTable.id} > ${browseAfterId}`);
    if (browseLanguage) conditions.push(sql`lower(${browseLanguage.replace(/\s+/g," ")}) = ANY(
      regexp_split_to_array(lower(trim(regexp_replace(${programsTable.language}, '[[:space:]]+', ' ', 'g'))), ' *[,;/+&|] *'))`);
    const terms = browseSearch?.split(/\s+/).filter(Boolean) ?? [];
    for (const term of terms) {
      const pattern = "%" + term.replace(/[\\%_]/g, "\\$&") + "%";
      conditions.push(or(ilike(programsTable.name,pattern),ilike(universitiesTable.name,pattern))!);
    }
  }
  const page = selectedProgramId && previewOnly ? [] : await selectCandidates().where(and(...conditions))
    .orderBy(...(cards?.sort === "program" ? [programsTable.name, programsTable.id]
      : browseAfterId !== undefined ? [programsTable.id] : [universitiesTable.name, programsTable.name, programsTable.id]))
    .offset(cards?.offset ?? 0).limit(1001);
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
  if (cards) {
    // Page only through evaluated, published matches. Price projection is batched and
    // identical to the detail page. Never compare fees from different currencies.
    const rows = [];
    let consumed = candidates.length;
    const pageSize = 48;
    const range = cards.tuition;
    for (let i=0; i<visible.length; i+=pageSize) {
      const batch = visible.slice(i, i+pageSize);
      const prices = await readPublicCatalogPrices(batch.map(row=>row.id),evaluatedAt);
      for (const row of batch) {
        const tuition = projectPublicTuition(row, prices.get(row.id) ?? []);
        if (range && (!tuition || tuition.currency !== range.currency ||
            tuition.amount < (range.min ?? 0) || tuition.amount > (range.max ?? Infinity))) continue;
        rows.push({row,tuition});
        if (rows.length === pageSize) {
          consumed = candidates.findIndex(candidate=>candidate.id===row.id)+1;
          break;
        }
      }
      if (rows.length === pageSize) break;
    }
    const extra = rows.length ? await db.select({
      id:programsTable.id, duration:programsTable.duration, intakes:programsTable.intakes,
      universityType:universitiesTable.universityType,
      hasLogo:sql<boolean>`length(trim(${universitiesTable.logoUrl})) > 0`, version:universitiesTable.updatedAt,
    }).from(programsTable).innerJoin(universitiesTable,eq(programsTable.universityId,universitiesTable.id))
      .where(and(...published, inArray(programsTable.id,rows.map(({row})=>row.id)))) : [];
    const byId = new Map(extra.map(info=>[info.id,info]));
    const programs = rows.flatMap(({row,tuition})=>{
      const info=byId.get(row.id);
      if (!info) return [];
      const {id,name,universityId,universityName,city,country,countryCode,degree,field,language,status,academicStatus,feeType}=row;
      return [{id,name,universityId,universityName,city,country,countryCode,degree,field,language,status,academicStatus,
        duration:info.duration,intakes:info.intakes,universityType:info.universityType,tuition,feeType,
        logo:courseFinderUniversityLogoUrl(universityId,info.hasLogo,info.version)}];
    });
    const nextOffset = page.length > consumed ? cards.offset + consumed : undefined;
    res.json({programs,facets,meta:{nextOffset,truncated:nextOffset!==undefined}});
    return;
  }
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
      hasLogo:sql<boolean>`length(trim(${universitiesTable.logoUrl})) > 0`, logoVersion:universitiesTable.updatedAt,
    }).from(programsTable).innerJoin(universitiesTable,eq(programsTable.universityId,universitiesTable.id))
      .where(and(eq(programsTable.id,selectedProgramId),...published)).limit(1);
    if (!info) {res.status(422).json({error:"SELECTED_PROGRAM_UNAVAILABLE"});return;}
    const canonicalPath=publicCatalogPath({locale:"en",entityType:"program",id:info.id,name:selected.name});
    const prices=await readPublicCatalogPrices([info.id],evaluatedAt);
    const {hasLogo,logoVersion,...facts}=info;
    const publicPrices=prices.get(info.id)??[];
    details={...programWithCurrentPublicFees(facts,evaluatedAt),
      logo:courseFinderUniversityLogoUrl(selected.universityId,hasLogo,logoVersion),
      serviceFees:prices.get(info.id)?.truncated ? [] : publicPrices.filter(price=>price.componentType==="SERVICE_FEE")
        .flatMap(price=>{
          const amount=publicMinorAmount(price.amountMinor,price.currencyCode);
          return amount==null?[]:[{amount,currency:price.currencyCode,frequency:price.frequency}];
        }),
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
