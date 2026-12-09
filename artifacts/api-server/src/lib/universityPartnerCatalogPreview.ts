import { normalizeCatalogCurrency } from "@workspace/api-zod/currencies";
import { examRule, scoreValid } from "@workspace/api-zod/exams";
import { gradeRule, splitGpa, validGpa } from "@workspace/api-zod/grades";
import {
  partnerDocumentLevels, partnerFeeFields, partnerIntakeFields, programmeCatalogueFee, programmePolicyLines, programmePolicyMode, programmeSourceLines,
  programmeUniversityLines, type PartnerCatalogChange, type PartnerCatalogField, type PartnerCatalogue, type PartnerProgramRow,
  type PartnerCatalogPreview, type PartnerCatalogReviewReason, type PartnerCatalogTarget, type PartnerDocumentLevel, type PartnerIntakeView,
} from "@workspace/api-zod/university-partner-intake";
import type { programsTable, universitiesTable, universityApplicationPeriodsTable } from "@workspace/db";

type Program = Pick<typeof programsTable.$inferSelect, "id" | "name" | "degree" | "language" | "currency" |
  "requiredEducationLevel" | "minGradeValue" | "gradeScale" | "requirements" | "satRequirement" |
  "applicationFee" | "enrollmentFee" | "depositFee" | "refundProcess"> & Partial<Pick<typeof programsTable.$inferSelect,
    "languageRequirements" | "conditionalAdmission" | "applicationsOpenOverrideAt" | "applicationDeadlineOverrideAt">>;
type University = Pick<typeof universitiesTable.$inferSelect,
  "name" | "nationalityExclusions" | "defaultLanguageRequirements" | "admissionProcess" | "initialDepositOptions">;
type Period = Pick<typeof universityApplicationPeriodsTable.$inferSelect, "termName" | "campusName" |
  "applicationsOpenAt" | "applicationDeadlineAt" | "sourceTimezone">;
type Options = { id: number; category: string; value: string; metadata: unknown }[];
type Evidence = { documentId?: string };
type Change = {
  field: PartnerCatalogField;
  target: PartnerCatalogTarget;
  level?: PartnerDocumentLevel;
  label?: string;
  programmeId?: string;
  programmeMode?: PartnerCatalogChange["programmeMode"];
  publishesToCatalogue?: boolean;
  programmePeriodId?: number;
  current: PartnerCatalogChange["current"];
  proposed: string[];
  documentIds?: Evidence[];
  reasons?: PartnerCatalogReviewReason[];
};

const key = (value: string | null | undefined) => (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const literal = (value: string | null | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const knownLevels: Record<PartnerDocumentLevel, readonly string[]> = {
  associate: ["associate", "associate degree", "ön lisans", "önlisans"],
  bachelor: ["bachelor", "bachelor s degree", "bachelor degree", "lisans", "undergraduate"],
  master: ["master", "master s degree", "master degree", "yüksek lisans"],
  doctorate: ["ph d", "phd", "doctorate", "doctoral", "doctoral degree", "doktora"],
  language_course: ["language course", "dil kursu"],
};
const levelOf = (degree: string | null | undefined) => partnerDocumentLevels.find(level => knownLevels[level].includes(key(degree)));
const identity = (name: string | null | undefined, degree: string | null | undefined, language: string | null | undefined) => {
  const parts = [literal(name), levelOf(degree) ?? literal(degree), literal(language)];
  return parts.every(Boolean) ? JSON.stringify(parts) : null;
};
type ProgrammeIdentity = Pick<Program, "id" | "name" | "degree" | "language">;
export function matchPartnerProgrammes<T extends ProgrammeIdentity>(view: PartnerIntakeView, programs: T[], evidenceOnly = false) {
  const readable = new Set(view.documents.filter(file => file.state === "read").map(file => file.id));
  const approved = new Set(view.details?.approvedProgramIds);
  const extracted = (view.programs ?? []).filter(row => readable.has(row.id.split(":")[0]));
  const current = new Map<string, T[]>();
  const occurrences = new Map<string, number>();
  for (const program of programs) {
    const key = identity(program.name, program.degree, program.language);
    if (key) current.set(key, [...(current.get(key) ?? []), program]);
  }
  for (const row of extracted) {
    const key = identity(row.values.name, row.values.degree, row.values.language);
    if (key) occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
  }
  const matches = new Map<string, T>();
  for (const row of extracted) {
    if ((!evidenceOnly && !approved.has(row.id) && !view.programmePolicies?.[row.id]) ||
      row.issues.some(issue => issue === "identity" || issue === "duplicate")) continue;
    const key = identity(row.values.name, row.values.degree, row.values.language);
    const records = key && occurrences.get(key) === 1 && current.get(key);
    if (records && records.length === 1) matches.set(row.id, records[0]);
  }
  return { extracted, matches };
}
const compact = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => Boolean(value?.trim())))];
const feeColumn = { applicationFee: "applicationFee", enrollmentFee: "enrollmentFee", deposit: "depositFee" } as const;
const programmeDestinations: Record<PartnerCatalogField, PartnerCatalogTarget> = {
  process: "programNotes", requiredDocuments: "programDocuments", academicExams: "programAdmission",
  minimumGrade: "programAdmission", ageLimit: "programPolicy", languageScores: "programLanguage", deposit: "programFees",
  refunds: "programFees", enrollmentFee: "programFees", applicationFee: "programFees", calendar: "programCalendar",
  excludedNationalities: "programPolicy",
};
const confirmedEducation: Record<string, string> = {
  "high school": "high_school", "high school diploma": "high_school", "secondary education": "high_school",
  "general secondary education": "high_school", "secondary school": "high_school",
  "secondary school diploma": "high_school", "upper secondary diploma": "high_school",
  "bachelor": "bachelor", "bachelor s degree": "bachelor", "bachelor degree": "bachelor", "bachelor diploma": "bachelor",
  "master": "master", "master s degree": "master", "master degree": "master", "master diploma": "master",
};
const feeValue = (amount: number | null, currency: string | null) => amount == null ? null : [String(amount), normalizeCatalogCurrency(currency)].filter(Boolean).join(" ");
function currentByProgram(programs: Program[], valueOf: (program: Program) => string[]): PartnerCatalogChange["current"] {
  const groups = new Map<string, { values: string[]; programIds: number[] }>();
  for (const program of programs) {
    const values = valueOf(program);
    const identity = JSON.stringify(values);
    const group = groups.get(identity);
    if (group) group.programIds.push(program.id);
    else groups.set(identity, { values, programIds: [program.id] });
  }
  return [...groups.values()];
}

function currentProgrammePolicy(programme: Program, field: PartnerCatalogField, docs: string[]) {
  switch (field) {
    case "applicationFee": case "enrollmentFee": case "deposit": return compact([feeValue(programme[feeColumn[field]], programme.currency)]);
    case "minimumGrade": return compact([programme.requiredEducationLevel,
      programme.minGradeValue == null ? null : [programme.minGradeValue, programme.gradeScale].filter(Boolean).join(" / ")]);
    case "requiredDocuments": return docs;
    case "languageScores": return compact([...(programme.languageRequirements ?? []).map(row => `${row.test} · ${row.overall}`),
      programme.conditionalAdmission ? "Conditional language admission" : null]);
    case "academicExams": return compact([programme.satRequirement ? `SAT · ${programme.satRequirement.minimum}` : null, programme.requirements]);
    case "calendar": return compact([programme.applicationsOpenOverrideAt && `Opens ${programme.applicationsOpenOverrideAt}`,
      programme.applicationDeadlineOverrideAt && `Deadline ${programme.applicationDeadlineOverrideAt}`]);
    case "refunds": return compact([programme.refundProcess]);
    case "process": return compact([programme.requirements]);
    default: return [];
  }
}

export function previewPartnerCatalog(input: {
  school: University; academicYear: number; revision: number; published: boolean; view: PartnerIntakeView;
  programs: Program[]; periods: Period[]; options: Options;
  documents: { programId: number; documentType: string; mandatory: boolean }[];
  catalogue?: PartnerCatalogue;
}): PartnerCatalogPreview {
  const { school, academicYear, revision, published, view, programs, periods, options } = input;
  const documentEvidenceOnly = /^TEST\b/i.test(school.name.trim());
  const staffFields = new Set(view.staffReviewedFields ?? []);
  const useAnswer = (field: PartnerCatalogField) => !documentEvidenceOnly || staffFields.has(field);
  const submitted = view.details;
  const details = submitted && {
    checklist: useAnswer("requiredDocuments") ? submitted.checklist : undefined,
    grades: useAnswer("minimumGrade") ? submitted.grades : undefined,
    gradeExceptions: useAnswer("minimumGrade") ? submitted.gradeExceptions : undefined,
    languageExams: useAnswer("languageScores") ? submitted.languageExams : undefined,
    academicExams: useAnswer("academicExams") ? submitted.academicExams : undefined,
    calendar: useAnswer("calendar") ? submitted.calendar : undefined,
    nationalities: useAnswer("excludedNationalities") ? submitted.nationalities : undefined,
    fees: {
      applicationFee: useAnswer("applicationFee") ? submitted.fees?.applicationFee : undefined,
      enrollmentFee: useAnswer("enrollmentFee") ? submitted.fees?.enrollmentFee : undefined,
      deposit: useAnswer("deposit") ? submitted.fees?.deposit : undefined,
    },
  };
  const read = new Map(view.documents.filter(file => file.state === "read").map(file => [file.id, file.name]));
  const { extracted: extractedPrograms, matches: matched } = matchPartnerProgrammes(view, programs, documentEvidenceOnly);
  const matchedProgramIds = new Set([...matched.values()].map(program => program.id));
  const targets = extractedPrograms.length ? programs.filter(program => matchedProgramIds.has(program.id)) : programs;
  const importedByTarget = new Map<number, PartnerProgramRow>();
  for (const row of extractedPrograms) {
    const target = matched.get(row.id);
    if (target) importedByTarget.set(target.id, row);
  }
  const universityTargets = (field: PartnerCatalogField, rows = targets) => rows.filter(programme => {
    const row = importedByTarget.get(programme.id);
    return !row || programmePolicyMode(view, row, field, programme.id) === "inherit";
  });
  const programDocs = new Map<number, string[]>();
  for (const row of input.documents) {
    const label = row.documentType + (row.mandatory ? " (*)" : "");
    programDocs.set(row.programId, [...(programDocs.get(row.programId) ?? []), label]);
  }
  const sourceRows = <T extends Evidence>(values: readonly T[] | undefined) => values?.filter(row => row.documentId && read.has(row.documentId)) ?? [];
  const findings = (field: PartnerCatalogField) => sourceRows(view.findings[field]);
  const changes: PartnerCatalogChange[] = [];

  function add(change: Change) {
    const { documentIds, reasons: issues = [], ...row } = change;
    const proposed = compact(row.proposed);
    const sources = compact(documentIds?.map(item => item.documentId && read.get(item.documentId)) ?? []);
    const reasons = new Set(issues);
    if (!proposed.length) reasons.add("missingEvidence");
    if (change.target.startsWith("program") && !row.current.length) reasons.add("noProgram");
    if (!row.programmeId && !documentEvidenceOnly && view.progress?.exceptions.some(exception => exception.field === row.field)) reasons.add("programException");
    const unchanged = row.current.length > 0 && row.current.every(group => JSON.stringify(group.values) === JSON.stringify(proposed));
    changes.push({ ...row, proposed, sources, reasons: [...reasons],
      status: !proposed.length ? "missing" : unchanged && !reasons.size ? "unchanged" : reasons.size ? "review" : "proposed" });
  }

  const docRows = sourceRows(view.suggestedDocuments);
  const docNotes = sourceRows(view.suggestedDocumentNotes);
  const gradeRows = sourceRows(view.suggestedGrades);
  const gradeOptions = options.filter(row => row.category === "grading_systems").map(row => ({ ...row, isActive: true }));
  const exceptions = details?.gradeExceptions ?? [];
  const exceptionPrograms = new Set(exceptions.flatMap(row => [...(row.catalogProgramIds ?? []), ...row.programIds.flatMap(id => matched.get(id)?.id ?? [])]));
  const process = findings("process");
  const completeProcess = process.filter(row => !row.missing?.length);
  add({ field: "process", target: "universityProcess", current: [{ values: compact([school.admissionProcess]) }],
    proposed: useAnswer("process") && view.answers.process ? [view.answers.process] : (completeProcess.length ? completeProcess : process).map(row => row.value),
    documentIds: process, reasons: !(useAnswer("process") && view.answers.process) && process.length && !completeProcess.length ? ["missingEvidence"] : [] });
  const ages = findings("ageLimit");
  add({ field: "ageLimit", target: "onboardingAge", current: [],
    proposed: useAnswer("ageLimit") && view.answers.ageLimit ? [view.answers.ageLimit] : ages.map(row => row.value),
    documentIds: ages, reasons: ["packageOnly"] });
  for (const level of partnerDocumentLevels) {
    const scoped = targets.filter(program => levelOf(program.degree) === level);
    const checklist = details?.checklist?.[level];
    const hasLevelEvidence = scoped.length > 0 || Boolean(checklist?.documents.length) ||
      docRows.some(row => row.scope === level) || gradeRows.some(row => row.level === level);
    const forLevel = (row: { scope: string; stage?: string }) =>
      !checklist?.notOffered && (row.scope === level || row.scope === "all" && hasLevelEvidence) &&
      (!row.stage || row.stage === "application");
    const sourced = docRows.filter(forLevel);
    const proposed = checklist?.notOffered ? [] : checklist?.documents.length ? checklist.documents : sourced;
    const notes = docNotes.filter(forLevel);
    const caveat = /\b(or|if|where applicable|alternativ|moi)\b/i;
    add({ field: "requiredDocuments", target: "programDocuments", level,
      current: currentByProgram(universityTargets("requiredDocuments", scoped), program => programDocs.get(program.id) ?? []),
      proposed: [...proposed.map(row => row.name), ...notes.map(row => row.value), ...(checklist?.notes ? [checklist.notes] : [])],
      documentIds: [...sourced, ...notes],
      reasons: proposed.some(row => !row.code || caveat.test(row.name)) || notes.length || checklist?.notes ? ["documentConditions"] : [] });

    if (level === "language_course") continue;
    const sourcedGrades = gradeRows.filter(row => row.level === level);
    const approved = details?.grades?.[level];
    const grades = approved ? [approved] : sourcedGrades;
    const gradeText = grades.map(row => compact([row.qualification, [row.minimum, row.scale].filter(Boolean).join(" / ")]).join(" · "));
    const hasUnknownGrade = grades.some(row => {
      const scale = row.scale.trim().replace(/^%$/, "100").replace(/^(?:0\s*[-–]\s*)?(\d+)(?:\s*[- ]?point|\s*%)?$/i, "$1");
      const parsed = splitGpa(row.minimum, scale);
      return !confirmedEducation[key(row.qualification)] || !parsed || !validGpa(row.minimum, gradeOptions, scale);
    });
    add({ field: "minimumGrade", target: "programAdmission", level,
      current: currentByProgram(universityTargets("minimumGrade", scoped.filter(programme => {
        const row = importedByTarget.get(programme.id);
        return !exceptionPrograms.has(programme.id) || row && view.programmePolicies?.[row.id]?.inherit.includes("minimumGrade");
      })), program =>
        compact([program.requiredEducationLevel, program.minGradeValue == null ? null : [program.minGradeValue, program.gradeScale].filter(Boolean).join(" / ")])),
      proposed: gradeText, documentIds: sourcedGrades,
      reasons: [...(grades.length ? ["officialSource" as const] : []),
        ...(hasUnknownGrade ? ["invalidGrade" as const] : []),
        ...(compact(gradeText).length > 1 ? ["sourceConflict" as const] : []),
        ...(exceptions.some(row => row.programIds.some(id => !matched.has(id)) || !row.programIds.length) && grades.length ? ["programException" as const] : [])] });
  }
  for (const exception of exceptions) {
    const explicitProgrammes = exception.programIds.filter(id => {
      const policy = view.programmePolicies?.[id];
      return !policy?.overrides.minimumGrade && !policy?.inherit.includes("minimumGrade");
    });
    const scoped = programs.filter(program => {
      const row = importedByTarget.get(program.id);
      const policy = row && view.programmePolicies?.[row.id];
      return !policy?.overrides.minimumGrade && !policy?.inherit.includes("minimumGrade") &&
        (exception.catalogProgramIds?.includes(program.id) || explicitProgrammes.some(id => matched.get(id)?.id === program.id));
    });
    if (!scoped.length && !explicitProgrammes.length && (exception.programIds.length || exception.catalogProgramIds?.length)) continue;
    add({ field: "minimumGrade", target: "programAdmission", label: exception.programName || undefined,
      current: currentByProgram(scoped, program => compact([program.requiredEducationLevel, [program.minGradeValue, program.gradeScale].filter(value => value != null).join(" / ")])),
      proposed: compact([exception.qualification, [exception.minimum, exception.scale].filter(Boolean).join(" / ")]),
      reasons: ["officialSource", "programException"] });
  }
  const laterDocuments = docRows.filter(row => row.scope === "unspecified" || (row.stage && row.stage !== "application"));
  const laterNotes = docNotes.filter(row => row.scope === "unspecified" || (row.stage && row.stage !== "application"));
  if (laterDocuments.length || laterNotes.length) {
    add({ field: "requiredDocuments", target: "programNotes", current: currentByProgram(universityTargets("requiredDocuments"), row => compact([row.requirements])),
      proposed: [...laterDocuments.map(row => row.name), ...laterNotes.map(row => row.value)],
      documentIds: [...laterDocuments, ...laterNotes], reasons: ["documentConditions"] });
  }

  const languageSources = sourceRows(view.suggestedLanguageExams);
  const languageAlternatives = sourceRows(view.suggestedLanguageConditions);
  const language = details?.languageExams?.exams.length ? details.languageExams.exams : languageSources;
  const languageChoices = options.flatMap(option => {
    const rule = option.category === "exams" ? examRule(option.metadata) : null;
    return rule ? [{ label: option.value, rule }] : [];
  });
  const languageRows = language.map(row => {
    const label = row.name || row.exam;
    const choice = languageChoices.find(option => key(option.rule.code) === key(row.exam) ||
      key(option.label) === key(label) || option.rule.code === "TOEFL_IBT_120" && /^toefl ibt(?: 0 120(?: scale)?)?$/.test(key(label)) && Number(row.minimum) > 6);
    const score = row.minimum.trim().replace(",", ".");
    return { label, score: row.minimum, sections: row.sectionScores, canonical: choice?.rule.kind === "numeric" && scoreValid(choice.rule, score) ? choice.rule.code : undefined };
  });
  const languageNotes = compact([details?.languageExams?.conditional, ...languageAlternatives.map(row => row.value)]);
  const languageText = languageRows.map(row =>
    compact([row.label, row.canonical === "TOEFL_IBT_120" && row.score ? `${row.score} / 120` : row.score, row.sections]).join(" · "));
  add({ field: "languageScores", target: "universityLanguage",
    current: [{ values: school.defaultLanguageRequirements.map(row => `${row.test.toUpperCase()} · ${row.overall}`) }],
    proposed: [...languageText, ...languageNotes, ...(!languageText.length && !languageNotes.length ? findings("languageScores").map(row => row.value) : [])],
    documentIds: [...languageSources, ...languageAlternatives, ...findings("languageScores")],
    reasons: ["officialSource", ...(languageRows.some(row => !row.canonical || row.sections) || !language.length ? ["examScale" as const] : []),
      ...(languageNotes.length ? ["languageAlternative" as const] : [])] });

  const examSources = sourceRows(view.suggestedExams);
  const exams = details?.academicExams?.exams.length ? details.academicExams.exams : examSources;
  const sat = exams.filter(row => row.exam === "SAT");
  if (sat.length) {
    add({ field: "academicExams", target: "programAdmission", label: "SAT",
      current: currentByProgram(universityTargets("academicExams"), row => compact([row.satRequirement ? `SAT · ${row.satRequirement.minimum}` : null])),
      proposed: sat.map(row => compact(["SAT", row.minimum]).join(" · ")), documentIds: examSources.filter(row => row.exam === "SAT"),
      reasons: ["officialSource", "policyScope", ...(sat.some(row => !/^\d+$/.test(row.minimum) || Number(row.minimum) < 400 ||
        Number(row.minimum) > 1600 || Number(row.minimum) % 10 !== 0) ? ["examScale" as const] : [])] });
  }
  const otherExams = exams.filter(row => row.exam !== "SAT");
  const otherFindings = findings("academicExams");
  if (otherExams.length || otherFindings.length || !sat.length) {
    add({ field: "academicExams", target: "programNotes",
      current: currentByProgram(universityTargets("academicExams"), row => compact([row.requirements])),
      proposed: [...otherExams.map(row => compact([row.name || row.exam, row.minimum]).join(" · ")), ...otherFindings.map(row => row.value)],
      documentIds: [...examSources.filter(row => row.exam !== "SAT"), ...otherFindings], reasons: ["policyScope"] });
  }

  const nationality = details?.nationalities;
  const nationalityFindings = findings("excludedNationalities");
  add({ field: "excludedNationalities", target: "universityNationality",
    current: [{ values: school.nationalityExclusions?.codes ?? [] }],
    proposed: nationality ? compact([...nationality.codes, nationality.notes]) : nationalityFindings.length ? view.suggestedNationalities ?? [] : [],
    documentIds: nationalityFindings, reasons: ["officialSource", ...(nationality?.notes ? ["policyScope" as const] : [])] });

  const calendarSources = sourceRows(view.suggestedCalendar);
  const calendar = details?.calendar?.length ? details.calendar : calendarSources;
  const dateLabel = (term: string, opens: string | null, deadline: string | null, timeZone: string, time?: string) =>
    compact([term, opens && deadline ? `${opens} → ${deadline}` : opens ? `${opens} → ?` : deadline ? `? → ${deadline}` : null,
      timeZone, time]).join(" · ");
  const calendarFindings = findings("calendar");
  const currentPeriods = periods.map(row => dateLabel(compact([row.termName, row.campusName]).join(" · "),
    row.applicationsOpenAt, row.applicationDeadlineAt, row.sourceTimezone));
  add({ field: "calendar", target: "universityCalendar", current: [{ values: currentPeriods }],
    proposed: calendar.length
      ? calendar.map(row => compact([dateLabel(row.term, row.opensOn, row.deadline, row.timeZone, row.deadlineTime), row.notes]).join(" · "))
      : calendarFindings.map(row => row.value),
    documentIds: [...calendarSources, ...calendarFindings],
    reasons: ["officialSource",
      ...(!calendar.length || calendar.some(row => !row.term || !row.deadline || !row.timeZone || row.deadlineTime ||
        Number(row.deadline.slice(0, 4)) < academicYear - 1 || Number(row.deadline.slice(0, 4)) > academicYear + 1)
        ? ["calendarDetails" as const] : []),
      ...(calendar.some(row => periods.filter(period => key(period.termName) === key(row.term)).length > 1) ? ["calendarMatch" as const] : [])] });

  for (const field of partnerFeeFields) {
    const inherited = universityTargets(field);
    const sources = sourceRows(view.suggestedFees).filter(row => row.field === field);
    const approved = details?.fees?.[field];
    const fees = approved?.none ? [] : approved?.rows.length ? approved.rows : sources;
    const variants = fees.map(row => compact([row.title, [row.amount, row.currency].filter(Boolean).join(" "), row.due]).join(" · "));
    const currencies = [...new Set(fees.map(row => normalizeCatalogCurrency(row.currency)))];
    const feeFindings = findings(field);
    add({ field, target: "programFees", current: currentByProgram(inherited, row => compact([feeValue(row[feeColumn[field]], row.currency)])),
      proposed: variants.length ? variants : approved?.none ? ["0"] : feeFindings.map(row => row.value),
      documentIds: [...sources, ...feeFindings],
      reasons: [...(compact(variants).length > 1 || fees.some(fee => !fee.amount || /\b(?:non.eu|outside|except|domestic|resident)\b/i.test(fee.title))
        ? ["feeVariants" as const] : []),
        ...(fees.length && (currencies.includes(null) || currencies.length !== 1 || inherited.some(row => normalizeCatalogCurrency(row.currency) !== currencies[0]))
          ? ["feeCurrency" as const] : []),
        ...(!fees.length && feeFindings.length && !approved?.none ? ["policyScope" as const] : [])] });
  }
  const deposit = findings("deposit");
  add({ field: "deposit", target: "universityDeposit", current: [{ values: compact([school.initialDepositOptions]) }],
    proposed: useAnswer("deposit") && view.answers.deposit ? [view.answers.deposit] : deposit.map(row => row.value), documentIds: deposit });
  const refunds = findings("refunds");
  const refundAnswer = useAnswer("refunds") ? view.answers.refunds : undefined;
  add({ field: "refunds", target: "programFees", current: currentByProgram(universityTargets("refunds"), row => compact([row.refundProcess])),
    proposed: refundAnswer ? [refundAnswer] : refunds.map(row => row.value), documentIds: refunds,
    reasons: !refundAnswer && compact(refunds.map(row => row.value)).length > 1 ? ["sourceConflict"] : [] });

  for (const row of view.programs ?? []) {
    const target = matched.get(row.id);
    const policy = view.programmePolicies?.[row.id];
    const sourceId = row.id.split(":")[0];
    for (const field of partnerIntakeFields) {
      const override = policy?.overrides[field];
      const inherit = policy?.inherit.includes(field);
      const source = read.has(sourceId) ? programmeSourceLines(view, row, field, target?.id) : [];
      if (override === undefined && !inherit && !source.length) continue;
      if (override === undefined && !inherit && field === "minimumGrade" && !row.values.minGpa &&
        exceptions.some(exception => exception.programIds.includes(row.id) || target && exception.catalogProgramIds?.includes(target.id))) continue;
      const programmeMode = override !== undefined ? "override" : inherit ? "inherit" : "source";
      const proposed = override !== undefined ? programmePolicyLines(policy!.overrides, field, input.catalogue) :
        inherit ? programmeUniversityLines(view, row, field, input.catalogue) : source;
      const fee = field === "applicationFee" || field === "enrollmentFee" || field === "deposit" ? policy?.overrides[field] : undefined;
      const projection = fee && target && (field === "applicationFee" || field === "deposit")
        ? programmeCatalogueFee(fee, target.currency, input.catalogue?.currency ?? []) : undefined;
      const catalogueAmount = projection?.amount;
      const publishesToCatalogue = catalogueAmount !== undefined;
      const reasons: PartnerCatalogReviewReason[] = publishesToCatalogue ? [] : ["programException"];
      if (programmeDestinations[field] === "programPolicy") reasons.push("packageOnly");
      if (fee?.rows.some(item => item.currency && target && item.currency !== normalizeCatalogCurrency(target.currency))) reasons.push("feeCurrency");
      if (fee && fee.rows.length > 1) reasons.push("feeVariants");
      if (projection?.reason) reasons.push(projection.reason);
      add({ field, programmeId: row.id, programmeMode, target: programmeDestinations[field], label: row.values.name,
        current: target ? currentByProgram([target], item => currentProgrammePolicy(item, field, programDocs.get(item.id) ?? [])) : [],
        proposed: publishesToCatalogue ? [feeValue(catalogueAmount, target?.currency ?? null) ?? "0"] : proposed,
        publishesToCatalogue, documentIds: source.length ? [{ documentId: sourceId }] : [], reasons });
    }
    for (const [id, scope] of Object.entries(policy?.periods ?? {})) {
      const periodId = Number(id);
      const period = input.catalogue?.periods.find(item => item.id === periodId);
      for (const field of partnerIntakeFields) {
        if (scope.overrides[field] === undefined) continue;
        add({ field, programmeId: row.id, programmePeriodId: periodId, programmeMode: "override",
          target: programmeDestinations[field], label: [row.values.name, period?.term, period?.campus].filter(Boolean).join(" · "),
          current: target ? currentByProgram([target], item => currentProgrammePolicy(item, field, programDocs.get(item.id) ?? [])) : [],
          proposed: programmePolicyLines(scope.overrides, field, input.catalogue), reasons: ["programException"] });
      }
    }
  }

  return { university: school.name, academicYear, revision, published, reviewed: Boolean(view.reviewedAt), documentEvidenceOnly,
    programs: programs.map(({ id, name, degree, language }) => ({ id, name, degree, language })),
    packagePrograms: { matched: matched.size, unresolved: extractedPrograms.length - matched.size },
    programmeMatches: Object.fromEntries([...matched].map(([id, programme]) => [id, programme.id])), changes };
}
