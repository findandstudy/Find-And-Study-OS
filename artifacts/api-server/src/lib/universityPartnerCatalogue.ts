import { scoreValid } from "@workspace/api-zod/exams";
import {
  catalogueExam, catalogueGrade, catalogueProgrammeFields, catalogueText, matchCatalogueChoice, partnerCatalogueLevel, partnerDocumentLevels, partnerFeeFields,
  partnerIntakeFields, partnerProgramCatalogue, partnerProgramKeys, programmePolicyDetails, type PartnerAcademicExam, type PartnerCatalogChoice, type PartnerCatalogue,
  type PartnerCatalogueReview, type PartnerCatalogueSelection, type PartnerExamChoice, type PartnerGradeRule, type PartnerIntakeDetails,
  type PartnerIntakeView, type PartnerProgramKey, type PartnerProgramRow, type PartnerRequiredDocument,
} from "@workspace/api-zod/university-partner-intake";

function academicDocumentCode(name: string) {
  const title = catalogueText(name);
  const transcript = /\b(transcript|record of grades|marks sheet)\b/.test(title);
  const diploma = /\b(diploma|certificate|degree)\b/.test(title);
  if (!transcript && !diploma) return undefined;
  // A level printed next to the document is distinct from the level applied for.
  if (/\b(bachelor|bachelors)\b/.test(title)) return transcript ? "bachelors_transcript" : "bachelors_certificate";
  if (/\b(master|masters)\b/.test(title)) return transcript ? "masters_transcript" : "masters_certificate";
  if (/\b(high school|secondary education|secondary school)\b/.test(title)) return transcript ? "diploma_transcript" : "diploma_certificate";
  return undefined;
}

function matchedDocument<T extends PartnerRequiredDocument>(row: T, catalogue: PartnerCatalogue): T {
  const aliases: Record<string, string> = { recommendation: "lor", language_certificate: "ielts_pte_gre_gmat_toefl_duolingo" };
  const academic = academicDocumentCode(row.name);
  const legacy = row.code && aliases[row.code];
  const option = row.optionId ? catalogue.documents.find(choice => choice.id === row.optionId) :
    (matchCatalogueChoice(catalogue.documents, row.name) ??
      (academic ? matchCatalogueChoice(catalogue.documents, academic) : undefined) ??
      (row.code ? matchCatalogueChoice(catalogue.documents, row.code) : undefined) ??
      (legacy ? matchCatalogueChoice(catalogue.documents, legacy) : undefined));
  return option ? { ...row, optionId: option.id, code: option.value } : row;
}

export function matchedExam<T extends PartnerAcademicExam>(row: T, choices: readonly PartnerExamChoice[]): T {
  const { option, score, original } = catalogueExam(row, choices);
  return option ? { ...row, exam: option.value, optionId: option.id, minimum: score,
    ...(original !== option.value ? { original } : {}) } : row;
}

function matchedGrade<T extends PartnerGradeRule>(row: T, catalogue: PartnerCatalogue): T {
  const { option, score, qualification } = catalogueGrade(row, catalogue.grades);
  return { ...row, qualification: qualification ?? row.qualification,
    ...(option && (!row.minimum || score !== undefined) ? { scale: option.value, scaleOptionId: option.id, minimum: score ?? row.minimum } : {}) };
}

export function partnerCatalogueProgramRows(programs: PartnerProgramRow[], catalogue: PartnerCatalogue) {
  return programs.map(row => {
    const { mapped, unmatched } = catalogueProgrammeFields(row.values, catalogue);
    const matches = Object.fromEntries(Object.entries(mapped).map(([field, options]) => [field, options.map(option => option.id)]));
    const values = { ...row.values, ...Object.fromEntries(Object.entries(mapped).map(([field, options]) =>
      [field, options.map(option => option.value).join(", ")])) } as Partial<Record<PartnerProgramKey, string>>;
    const rawChoices = Object.fromEntries(partnerProgramKeys.flatMap(field =>
      values[field] && row.values[field] && values[field] !== row.values[field] ? [[field, row.values[field]]] : []));
    return { ...row, values, catalogueMatches: matches, catalogueInput: rawChoices, unmatchedChoices: unmatched,
      issues: [...row.issues.filter(issue => issue !== "catalog"), ...(unmatched.length ? ["catalog" as const] : [])] };
  });
}

export function viewWithPartnerCatalogue(view: PartnerIntakeView, catalogue: PartnerCatalogue): PartnerIntakeView {
  return {
    ...view,
    suggestedDocuments: view.suggestedDocuments?.map(row => matchedDocument(row, catalogue)),
    suggestedExams: view.suggestedExams?.map(row => matchedExam(row, catalogue.academicExams)),
    suggestedLanguageExams: view.suggestedLanguageExams?.map(row => matchedExam(row, catalogue.exams)),
    suggestedGrades: view.suggestedGrades?.map(row => matchedGrade(row, catalogue)),
    programs: view.programs && partnerCatalogueProgramRows(view.programs, catalogue),
  };
}

export function normalizePartnerCatalogueDetails(details: PartnerIntakeDetails, catalogue: PartnerCatalogue): PartnerIntakeDetails {
  const checklist = details.checklist && { ...details.checklist };
  if (checklist) for (const level of Object.keys(checklist) as (keyof typeof checklist)[]) {
    const item = checklist[level];
    if (item) checklist[level] = { ...item, documents: item.documents.map(row => matchedDocument(row, catalogue)) };
  }
  const exams = (rows: PartnerAcademicExam[], choices: PartnerExamChoice[]) => rows.map(row => matchedExam(row, choices));
  const fees = details.fees && { ...details.fees };
  if (fees) for (const field of Object.keys(fees) as (keyof typeof fees)[]) {
    const values = fees[field];
    if (values) fees[field] = { ...values, rows: values.rows.map(row => {
      const choice = row.currencyOptionId ? catalogue.currency.find(item => item.id === row.currencyOptionId) : matchCatalogueChoice(catalogue.currency, row.currency);
      return choice ? { ...row, currency: choice.value, currencyOptionId: choice.id } : row;
    }) };
  }
  return {
    ...details, checklist, fees,
    grades: details.grades && Object.fromEntries(Object.entries(details.grades).map(([level, row]) => [level, matchedGrade(row, catalogue)])),
    gradeExceptions: details.gradeExceptions?.map(row => matchedGrade(row, catalogue)),
    academicExams: details.academicExams && { ...details.academicExams, exams: exams(details.academicExams.exams, catalogue.academicExams) },
    languageExams: details.languageExams && { ...details.languageExams,
      exams: details.languageExams.exams.map(row => matchedExam(row, catalogue.exams)) },
    calendar: details.calendar?.map(row => {
      const period = catalogue.periods.find(item => item.id === row.periodId);
      const intake = catalogue.intake.find(item => item.id === row.intakeOptionId) ?? matchCatalogueChoice(catalogue.intake, row.term);
      if (period) return { ...row, term: period.term, campus: period.campus ?? undefined };
      if (intake) return { ...row, term: intake.value, intakeOptionId: intake.id };
      return row;
    }),
  };
}

type Ref = { id: number | undefined; kind: string; value: string };
function selectedRefs(details: PartnerIntakeDetails): Ref[] {
  return [
    ...Object.values(details.checklist ?? {}).flatMap(level => level.documents.map(doc => ({ kind: "document", id: doc.optionId, value: doc.code ?? "" }))),
    ...[...Object.values(details.grades ?? {}), ...(details.gradeExceptions ?? [])].map(row =>
      ({ kind: "grade", id: row.scaleOptionId, value: JSON.stringify([row.scale, row.minimum]) })),
    ...(details.academicExams?.exams ?? []).map(row => ({ kind: "academicExam", id: row.optionId, value: JSON.stringify([row.exam, row.minimum]) })),
    ...(details.languageExams?.exams ?? []).map(row => ({ kind: "exam", id: row.optionId, value: JSON.stringify([row.exam, row.minimum, row.sectionScores]) })),
    ...Object.values(details.fees ?? {}).flatMap(fee => fee.rows.map(row => ({ kind: "currency", id: row.currencyOptionId, value: row.currency }))),
    ...(details.calendar ?? []).flatMap(row => [{ id: row.periodId, kind: "period", value: row.term }, { id: row.intakeOptionId, kind: "intake", value: row.term }]),
    ...(details.gradeExceptions ?? []).flatMap(row => (row.catalogProgramIds ?? []).map(id => ({ id, kind: "program", value: "" }))),
  ].filter(ref => ref.id !== undefined);
}

export function validPartnerCatalogueDetails(details: PartnerIntakeDetails, catalogue: PartnerCatalogue, previous: PartnerIntakeDetails, submit: boolean) {
  const allowedIds = new Map<string, Set<number>>([
    ["document", new Set(catalogue.documents.map(option => option.id))], ["grade", new Set(catalogue.grades.map(option => option.id))],
    ["exam", new Set(catalogue.exams.map(option => option.id))], ["academicExam", new Set(catalogue.academicExams.map(option => option.id))],
    ["currency", new Set(catalogue.currency.map(option => option.id))], ["period", new Set(catalogue.periods.map(option => option.id))],
    ["intake", new Set(catalogue.intake.map(option => option.id))], ["program", new Set(catalogue.programs.map(option => option.id))],
  ]);
  const existing = new Set(selectedRefs(previous).map(ref => JSON.stringify(ref)));
  if (selectedRefs(details).some(ref => !allowedIds.get(ref.kind)?.has(ref.id!) && !existing.has(JSON.stringify(ref)))) return false;
  if (!submit) return true;
  const examsValid = (rows: PartnerAcademicExam[], choices: PartnerExamChoice[]) => rows.every(row => {
    const option = choices.find(item => item.id === row.optionId);
    return !option || !row.minimum || scoreValid(option.rule, catalogueExam(row, choices).score);
  });
  return examsValid(details.academicExams?.exams ?? [], catalogue.academicExams) &&
    examsValid(details.languageExams?.exams ?? [], catalogue.exams) &&
    [...Object.values(details.grades ?? {}), ...(details.gradeExceptions ?? [])].every(row => !row.minimum ||
      !catalogue.grades.some(option => option.id === row.scaleOptionId) || catalogueGrade(row, catalogue.grades).score !== undefined);
}

export function partnerCatalogueReview(details: PartnerIntakeDetails, catalogue: PartnerCatalogue): PartnerCatalogueReview {
  const normalized = normalizePartnerCatalogueDetails(details, catalogue);
  return {
    documents: catalogue.documents, academic: catalogue.academicExams, language: catalogue.exams,
    rows: [
      ...Object.entries(normalized.checklist ?? {}).flatMap(([level, checklist]) => checklist.documents.flatMap((row, index) =>
        catalogue.documents.some(option => option.id === row.optionId) ? [] :
          [{ key: `document:${level}:${index}`, kind: "document" as const, name: row.name, scope: level as keyof NonNullable<PartnerIntakeDetails["checklist"]> }])),
      ...(["academic", "language"] as const).flatMap(kind => {
        const exams = kind === "academic" ? normalized.academicExams?.exams : normalized.languageExams?.exams;
        const options = kind === "academic" ? catalogue.academicExams : catalogue.exams;
        return (exams ?? []).flatMap((row, index) => options.some(option => option.id === row.optionId) ? [] :
          [{ key: `${kind}:${index}`, kind, name: row.name || row.original || row.exam, minimum: row.minimum }]);
      }),
    ],
  };
}

export function partnerCatalogueSelections(view: PartnerIntakeView, catalogue: PartnerCatalogue): PartnerCatalogueSelection[] {
  const rows = packageCatalogueSelections(view, catalogue);
  for (const programme of view.programs ?? []) {
    const policy = view.programmePolicies?.[programme.id];
    if (!policy) continue;
    const level = partnerCatalogueLevel(programme.values.degree) ?? "bachelor";
    const scopes = [{ periodId: undefined, overrides: policy.overrides }, ...Object.entries(policy.periods ?? {})
      .map(([id, scope]) => ({ periodId: Number(id), overrides: scope.overrides }))];
    for (const { periodId, overrides } of scopes) {
      const period = catalogue.periods.find(item => item.id === periodId);
      for (const field of partnerIntakeFields) {
        if (overrides[field] === undefined) continue;
        const details = programmePolicyDetails(overrides, field, level);
        for (const row of packageCatalogueSelections({ answers: {}, findings: {}, documents: [], submittedAt: view.submittedAt, details }, catalogue)) {
          if (row.key) rows.push({ ...row, level, programme: [programme.values.name, period?.term, period?.campus].filter(Boolean).join(" · "),
            programmeId: programme.id, periodId, key: `programme-policy:${programme.id}:${periodId === undefined ? "" : `${periodId}:`}${row.key}` });
        }
      }
    }
  }
  return rows;
}

function packageCatalogueSelections(view: PartnerIntakeView, catalogue: PartnerCatalogue): PartnerCatalogueSelection[] {
  const details = view.details;
  const rows: PartnerCatalogueSelection[] = [];
  const add = (field: PartnerCatalogueSelection["field"], category: PartnerCatalogueSelection["category"], value: string,
    options: readonly PartnerCatalogChoice[], scope: Pick<PartnerCatalogueSelection, "key" | "level" | "programme" | "programmeId" | "suppliedName"> = {}) => {
    if (value) rows.push({ field, category, value, ...scope, options: options.map(({ id, label, value }) => ({ id, label, value })) });
  };
  const withId = (options: readonly PartnerCatalogChoice[], id?: number) => options.filter(option => option.id === id);
  const display = (...values: (string | undefined)[]) => values.filter(Boolean).join(" · ");
  const addDocument = (row: PartnerRequiredDocument, level: PartnerCatalogueSelection["level"], key?: string) =>
    add("requiredDocuments", "documents", row.name, withId(catalogue.documents, matchedDocument(row, catalogue).optionId), { level, key });

  for (const level of partnerDocumentLevels) details?.checklist?.[level]?.documents.forEach((document, index) =>
    addDocument(document, level, `document:${level}:${index}`));
  (view.suggestedDocuments ?? []).forEach((document, index) => {
    if (document.stage && document.stage !== "application") return;
    const scoped = document.scope !== "all" && document.scope !== "unspecified";
    const checklist = scoped ? details?.checklist?.[document.scope as keyof NonNullable<PartnerIntakeDetails["checklist"]>] : undefined;
    if (scoped ? !checklist?.notOffered && !checklist?.documents.length : !details?.checklist) {
      addDocument(document, document.scope, scoped ? `suggested-document:${index}` : undefined);
    }
  });
  for (const [field, category, stored, suggestions] of [
    ["academicExams", "academicExams", details?.academicExams?.exams, view.suggestedExams],
    ["languageScores", "exams", details?.languageExams?.exams, view.suggestedLanguageExams],
  ] as const) {
    (stored ?? suggestions ?? []).forEach((row, index) => {
      const { option } = catalogueExam(row, catalogue[category]);
      const title = row.name || row.original || option?.label || row.exam;
      add(field, category, display(title, row.minimum), option ? [option] : [],
        { key: stored ? `${category}:${index}` : `suggested-${category}:${index}`, suppliedName: title });
    });
  }

  const addGrade = (row: PartnerGradeRule, scope: Pick<PartnerCatalogueSelection, "key" | "level" | "programme">) => {
    const { option, score } = catalogueGrade(row, catalogue.grades);
    add("minimumGrade", "grades", display(row.qualification, [row.minimum, row.scale].filter(Boolean).join(" / ")),
      option && (score !== undefined || !row.minimum) ? [option] : [], scope);
  };
  if (details?.grades) {
    for (const level of partnerDocumentLevels) {
      const row = level === "language_course" ? undefined : details.grades[level];
      if (row) addGrade(row, { level, key: `grade:${level}` });
    }
  }
  (view.suggestedGrades ?? []).forEach((row, index) => {
    if (!details?.grades?.[row.level]) addGrade(row, { level: row.level, key: `suggested-grade:${index}` });
  });

  if (details?.gradeExceptions?.length) {
    const programmeNames = new Map(view.programs?.map(row => [row.id, row.values.name]));
    const catalogueProgrammeNames = new Map(catalogue.programs.map(row => [row.id, row.name]));
    details.gradeExceptions.forEach((row, index) => {
      const names = [...new Set([row.programName, ...row.programIds.map(id => programmeNames.get(id)),
        ...(row.catalogProgramIds ?? []).map(id => catalogueProgrammeNames.get(id))].filter(Boolean))];
      addGrade(row, { programme: names.join(", "), key: `exception:${index}` });
    });
  }

  for (const field of partnerFeeFields) {
    const stored = details?.fees?.[field];
    const fees = stored?.rows.map((row, index) => ({ row, key: `fee:${field}:${index}` })) ??
      (view.suggestedFees ?? []).flatMap((row, index) => row.field === field ? [{ row, key: `suggested-fee:${index}` }] : []);
    for (const { row, key } of fees) {
      if (!row.currency && !row.amount) continue;
      const option = row.currencyOptionId ? catalogue.currency.find(choice => choice.id === row.currencyOptionId) :
        matchCatalogueChoice(catalogue.currency, row.currency);
      add(field, "currency", display(row.title, [row.amount, row.currency].filter(Boolean).join(" ")), option ? [option] : [],
        { key });
    }
  }
  (details?.calendar ?? view.suggestedCalendar ?? []).forEach((row, index) => {
    const key = details?.calendar ? `calendar:${index}` : `suggested-calendar:${index}`;
    const period = catalogue.periods.find(item => item.id === row.periodId);
    if (period) {
      add("calendar", "periods", display(row.term, row.deadline, row.timeZone),
        [{ id: period.id, value: period.term, label: display(period.term, period.campus ?? undefined) }], { key });
    } else {
      const option = row.intakeOptionId ? catalogue.intake.find(choice => choice.id === row.intakeOptionId) : matchCatalogueChoice(catalogue.intake, row.term);
      add("calendar", row.periodId ? "periods" : "intake", display(row.term, row.deadline, row.timeZone),
        !row.periodId && option ? [option] : [], { key });
    }
  });

  const confirmedProgrammes = details?.approvedProgramIds && new Set(details.approvedProgramIds);
  for (const row of view.programs ?? []) {
    if (confirmedProgrammes && !confirmedProgrammes.has(row.id)) continue;
    const { mapped } = catalogueProgrammeFields(row.values, catalogue);
    for (const field of Object.keys(partnerProgramCatalogue) as (keyof typeof partnerProgramCatalogue)[]) {
      const value = row.catalogueInput?.[field] ?? row.values[field];
      if (value) add("programme", partnerProgramCatalogue[field], value, mapped[field] ?? [],
        { programme: row.values.name, programmeId: row.id, key: `programme:${field}:${row.id}` });
    }
  }
  return rows;
}

export function linkPartnerCatalogueOption(details: PartnerIntakeDetails, catalogue: PartnerCatalogue, key: string, optionId: number) {
  const candidate = partnerCatalogueReview(details, catalogue).rows.find(row => row.key === key);
  if (!candidate) return null;
  const index = Number(key.split(":").at(-1));
  const linked = structuredClone(details);
  if (candidate.kind === "document" && candidate.scope) {
    const option = catalogue.documents.find(row => row.id === optionId);
    const item = linked.checklist?.[candidate.scope]?.documents[index];
    if (!option || !item) return null;
    item.code = option.value;
    item.optionId = option.id;
    return linked;
  }
  const isAcademic = candidate.kind === "academic";
  const choices = isAcademic ? catalogue.academicExams : catalogue.exams;
  const option = choices.find(row => row.id === optionId);
  const item = (isAcademic ? linked.academicExams : linked.languageExams)?.exams[index];
  if (!option || !item) return null;
  const result = catalogueExam({ ...item, optionId }, choices);
  if (!result.option) return null;
  item.exam = option.value;
  item.optionId = option.id;
  item.original = result.original || undefined;
  item.minimum = result.score;
  return linked;
}

export type PartnerCatalogueImportRow = {
  field: string; scope: string; name: string; score: string; code: string; source: string; state: string; optionId?: number;
};

export function partnerCatalogueMappingRows(view: PartnerIntakeView, catalogue: PartnerCatalogue): PartnerCatalogueImportRow[] {
  const nameOf = new Map(view.documents.map(doc => [doc.id, doc.name]));
  const rows: PartnerCatalogueImportRow[] = [];
  const add = (field: string, scope: string, name: string, score: string, code: string, source: string, optionId?: number) => {
    if (name) rows.push({ field, scope, name, score, code, source, state: code ? "matched" : "review", optionId });
  };
  for (const row of view.suggestedDocuments ?? []) {
    if (row.stage && row.stage !== "application") continue;
    add("requiredDocuments", row.scope, row.name, "", row.optionId ? row.code ?? "" : "", nameOf.get(row.documentId) ?? "", row.optionId);
  }
  for (const [field, list] of [["languageScores", view.suggestedLanguageExams], ["academicExams", view.suggestedExams]] as const) {
    for (const row of list ?? []) add(field, "", row.name || row.original || row.exam, row.minimum,
      row.optionId ? row.exam : "", nameOf.get(row.documentId) ?? "", row.optionId);
  }
  for (const [level, item] of Object.entries(view.details?.checklist ?? {})) {
    for (const raw of item.documents) {
      const row = matchedDocument(raw, catalogue);
      add("requiredDocuments", level, row.name, "", row.optionId ? row.code ?? "" : "", "", row.optionId);
    }
  }
  for (const [field, exams, choices] of [
    ["languageScores", view.details?.languageExams?.exams, catalogue.exams],
    ["academicExams", view.details?.academicExams?.exams, catalogue.academicExams],
  ] as const) for (const raw of exams ?? []) {
    const row = matchedExam(raw, choices);
    add(field, "", row.name || row.original || row.exam, row.minimum, row.optionId ? row.exam : "", "", row.optionId);
  }
  for (const row of view.suggestedGrades ?? []) {
    add("minimumGrade", row.level, row.qualification, row.minimum, row.scaleOptionId ? row.scale : "",
      nameOf.get(row.documentId) ?? "", row.scaleOptionId);
  }
  for (const [level, raw] of Object.entries(view.details?.grades ?? {})) {
    const row = matchedGrade(raw, catalogue);
    add("minimumGrade", level, row.qualification, row.minimum, row.scaleOptionId ? row.scale : "", "", row.scaleOptionId);
  }
  for (const program of view.programs ?? []) {
    for (const [field, options] of Object.entries(catalogueProgrammeFields(program.values, catalogue).mapped)) {
      for (const option of options) add("programme." + field, program.values.name ?? "", option.label, "", option.value,
        nameOf.get(program.id.split(":")[0]) ?? "", option.id);
    }
  }
  const unique = new Map(rows.map(row => [JSON.stringify(row), row]));
  return [...unique.values()];
}
