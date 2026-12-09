import { and, asc, eq, inArray } from "drizzle-orm";
import {
  catalogOptionsTable, degreeDocumentRequirementsTable, programDocumentRequirementsTable,
  programsTable, universitiesTable, universityApplicationPeriodsTable,
} from "@workspace/db";
import { academicExamRule, examRule } from "@workspace/api-zod/exams";
import { gradeRule } from "@workspace/api-zod/grades";
import { normalizeCatalogCurrency } from "@workspace/api-zod/currencies";
import { partnerCatalogueLevel, type PartnerCatalogue, type PartnerCatalogChoice, type PartnerExamChoice } from "@workspace/api-zod/university-partner-intake";
import { humaniseDocKey, isSafeDocKey } from "./docCatalog";
import type { AuditTransaction } from "./transactionAudit";
import { ONBOARDING_MAX_PERIODS, ONBOARDING_MAX_PROGRAMS } from "./universityOnboarding";

const categories = ["documents", "exams", "academic_exams", "grading_systems", "degree", "language", "field", "duration", "currency", "fee_type", "intake"] as const;
const examAliases: Readonly<Record<string, readonly string[]>> = {
  TOEFL_IBT_120: ["TOEFL iBT", "TOEFL iBT 0–120", "TOEFL Internet-based Test"],
  TOEFL_IBT_2026: ["TOEFL iBT", "TOEFL iBT 1–6", "TOEFL iBT 2026"],
  IELTS_ACADEMIC: ["IELTS"], IELTS_GENERAL: ["IELTS"],
  CAMBRIDGE_B2_FIRST: ["FCE", "First Certificate in English", "FCE (First Certificate in English)"],
  CAMBRIDGE_C1_ADVANCED: ["CAE", "Certificate in Advanced English", "CAE (Cambridge Certificate of Advanced English)"],
  PTE_ACADEMIC: ["PTE A", "Pearson Test of English Academic", "Pearson Test of English Academic (PTE A)"],
  GRE_VERBAL: ["GRE Verbal", "GRE General Verbal Reasoning"],
  GRE_QUANT: ["GRE Quantitative", "GRE General Quantitative Reasoning"],
  GRE_WRITING: ["GRE Analytical Writing", "GRE Writing"],
  GMAT_805: ["GMAT Focus", "GMAT Focus Edition", "GMAT"],
  GMAT_800: ["GMAT 10th Edition", "GMAT Classic", "GMAT"],
};

export async function loadPartnerCatalogue(tx: AuditTransaction, universityId: number, year: number): Promise<PartnerCatalogue | null> {
  const rows = await tx.select().from(catalogOptionsTable)
    .where(and(eq(catalogOptionsTable.isActive, true), inArray(catalogOptionsTable.category, categories)))
    .orderBy(asc(catalogOptionsTable.sortOrder), asc(catalogOptionsTable.id)).limit(2401);
  const [school] = await tx.select({
    defaultRequiredEducationLevel: universitiesTable.defaultRequiredEducationLevel,
    defaultMinGradeValue: universitiesTable.defaultMinGradeValue, defaultGradeScale: universitiesTable.defaultGradeScale,
    defaultLanguageRequirements: universitiesTable.defaultLanguageRequirements, defaultConditionalAdmission: universitiesTable.defaultConditionalAdmission,
    nationalityPolicy: universitiesTable.nationalityPolicy, acceptedNationalityCodes: universitiesTable.acceptedNationalityCodes,
    nationalityExclusions: universitiesTable.nationalityExclusions,
  }).from(universitiesTable).where(eq(universitiesTable.id, universityId));
  const programs = await tx.select({
    id: programsTable.id, name: programsTable.name, degree: programsTable.degree, language: programsTable.language, field: programsTable.field,
    duration: programsTable.duration, intakes: programsTable.intakes, currency: programsTable.currency, feeType: programsTable.feeType,
    qualification: programsTable.requiredEducationLevel, minimum: programsTable.minGradeValue, scale: programsTable.gradeScale,
  }).from(programsTable).where(and(eq(programsTable.universityId, universityId), eq(programsTable.isActive, true)))
    .orderBy(asc(programsTable.id)).limit(ONBOARDING_MAX_PROGRAMS + 1);
  const periods = await tx.select({
    id: universityApplicationPeriodsTable.id, term: universityApplicationPeriodsTable.termName, campus: universityApplicationPeriodsTable.campusName,
    opensOn: universityApplicationPeriodsTable.applicationsOpenAt, deadline: universityApplicationPeriodsTable.applicationDeadlineAt,
    timeZone: universityApplicationPeriodsTable.sourceTimezone,
  }).from(universityApplicationPeriodsTable).where(and(eq(universityApplicationPeriodsTable.universityId, universityId),
    eq(universityApplicationPeriodsTable.academicYear, year), eq(universityApplicationPeriodsTable.isActive, true)))
    .orderBy(asc(universityApplicationPeriodsTable.id)).limit(ONBOARDING_MAX_PERIODS + 1);
  if (!school || rows.length > 2400 || programs.length > ONBOARDING_MAX_PROGRAMS || periods.length > ONBOARDING_MAX_PERIODS) return null;

  const toChoice = ({ id, value, metadata, sortOrder, updatedAt }: typeof rows[number], label = value): PartnerCatalogChoice => {
    const aliases = Array.isArray(metadata?.aliases) ? metadata.aliases.filter((alias): alias is string =>
      typeof alias === "string" && alias.length > 0 && alias.length <= 100).slice(0, 12) : [];
    return { id, value, label, sortOrder, updatedAt: updatedAt.toISOString(), ...(aliases.length ? { aliases } : {}) };
  };
  const choices = (category: typeof categories[number]) => rows.filter(row => row.category === category && row.value.trim() && row.value.length <= 100)
    .map(row => toChoice(row, typeof row.metadata?.label === "string" && row.metadata.label.trim() ? row.metadata.label.trim().slice(0, 100) : row.value));
  const degree = choices("degree");
  const docs = rows.filter(row => row.category === "documents" && isSafeDocKey(row.value))
    .map(row => ({ ...toChoice(row, typeof row.metadata?.label === "string" && row.metadata.label.trim() ?
      row.metadata.label.trim().slice(0, 100) : humaniseDocKey(row.value)),
      document: { accept: typeof row.metadata?.accept === "string" ? row.metadata.accept : ".pdf,.jpg,.jpeg,.png",
        icon: typeof row.metadata?.icon === "string" ? row.metadata.icon : "📄" } }));
  const exams = (category: "exams" | "academic_exams"): PartnerExamChoice[] => rows.flatMap(row => {
    if (row.category !== category) return [];
    const rule = (category === "exams" ? examRule : academicExamRule)(row.metadata);
    return rule ? [{ ...toChoice(row), value: rule.code, rule,
      aliases: [...(toChoice(row).aliases ?? []), ...(examAliases[rule.code] ?? [])] }] : [];
  });
  const grade = rows.flatMap(row => {
    const rule = row.category === "grading_systems" ? gradeRule(row.metadata) : null;
    return rule ? [{ ...toChoice(row), value: String(rule.scale), rule }] : [];
  });
  const limit = ONBOARDING_MAX_PROGRAMS * 30;
  const programDocs = programs.length ? await tx.select({
    id: programDocumentRequirementsTable.programId, code: programDocumentRequirementsTable.documentType,
    mandatory: programDocumentRequirementsTable.mandatory,
  }).from(programDocumentRequirementsTable).where(inArray(programDocumentRequirementsTable.programId, programs.map(program => program.id)))
    .orderBy(asc(programDocumentRequirementsTable.sortOrder)).limit(limit + 1) : [];
  const levelDocs = degree.length ? await tx.select({
    id: degreeDocumentRequirementsTable.catalogOptionId, code: degreeDocumentRequirementsTable.documentType,
    mandatory: degreeDocumentRequirementsTable.mandatory,
  }).from(degreeDocumentRequirementsTable).where(inArray(degreeDocumentRequirementsTable.catalogOptionId, degree.map(option => option.id)))
    .orderBy(asc(degreeDocumentRequirementsTable.sortOrder)).limit(limit + 1) : [];
  if (programDocs.length > limit || levelDocs.length > limit) return null;
  const activeDocumentCodes = new Set(docs.map(doc => doc.value));
  const byProgram = new Map<number, PartnerCatalogue["programs"][number]["documents"]>();
  const byLevel: PartnerCatalogue["levelDocuments"] = {};
  const degreeById = new Map(degree.map(option => [option.id, partnerCatalogueLevel(option.value)]));
  for (const item of programDocs) {
    if (!activeDocumentCodes.has(item.code)) continue;
    const list = byProgram.get(item.id) ?? [];
    list.push({ code: item.code, mandatory: item.mandatory });
    byProgram.set(item.id, list);
  }
  for (const item of levelDocs) {
    const level = degreeById.get(item.id);
    if (level && activeDocumentCodes.has(item.code)) (byLevel[level] ??= []).push({ code: item.code, mandatory: item.mandatory });
  }
  return {
    documents: docs, exams: exams("exams"), academicExams: exams("academic_exams"), grades: grade, degree,
    language: choices("language"), field: choices("field"), duration: choices("duration"), intake: choices("intake"),
    currency: choices("currency").flatMap(option => {
      const code = normalizeCatalogCurrency(option.value);
      return code ? [{ ...option, value: code }] : [];
    }), fee_type: choices("fee_type"), periods, levelDocuments: byLevel,
    programs: programs.map(({ qualification, minimum, scale, ...program }) =>
      ({ ...program, grade: { qualification, minimum, scale }, documents: byProgram.get(program.id) ?? [] })),
    current: { grade: { qualification: school.defaultRequiredEducationLevel, minimum: school.defaultMinGradeValue, scale: school.defaultGradeScale },
      language: school.defaultLanguageRequirements.map(({ test, overall }) => ({ test, overall })),
      conditionalLanguage: school.defaultConditionalAdmission, nationalityPolicy: school.nationalityPolicy,
      acceptedNationalities: school.acceptedNationalityCodes, excludedNationalities: school.nationalityExclusions?.codes ?? [] },
  };
}
