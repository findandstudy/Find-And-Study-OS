import { normalizeCatalogCurrency } from "@workspace/api-zod/currencies";
import {
  catalogueExam, catalogueGrade, catalogueText, partnerCatalogueLevel, partnerDetailsComplete, partnerDocumentLevel, partnerFeeField,
  partnerIntakeDetails, partnerIntakeValue, partnerProgramCatalogue, partnerProgramEdit, partnerProgrammePolicies,
  partnerReviewFields, partnerStudyLevel, programmeAdmissionField, programmePolicyDetails, programmePolicyFromDetails,
  type PartnerCatalogue, type PartnerCatalogueDefinition, type PartnerCatalogueSelection,
  type PartnerIntakeDetails, type PartnerIntakeField, type PartnerIntakeView, type PartnerProgramEdit, type PartnerProgrammePolicies,
  type PartnerProgrammePolicyChange,
} from "@workspace/api-zod/university-partner-intake";
import { isSafeDocKey } from "./docCatalog";
import type { CatalogOptionCategory } from "./catalogOptionWrites";
import { normalizePartnerCatalogueDetails, validPartnerCatalogueDetails } from "./universityPartnerCatalogue";

export const sharedPartnerCategories = {
  academicExams: "academic_exams", exams: "exams", grades: "grading_systems",
  documents: "documents", currency: "currency", degree: "degree", language: "language",
  field: "field", duration: "duration", fee_type: "fee_type", intake: "intake",
} as const satisfies Record<Exclude<PartnerCatalogueSelection["category"], "periods">, CatalogOptionCategory>;

export function catalogueReviewDefinition(category: keyof typeof sharedPartnerCategories, input: PartnerCatalogueDefinition,
  current?: PartnerCatalogueSelection["options"][number]) {
  const { name, code, scale, sortOrder, aliases } = input;
  const base = { metadata: { aliases: [...new Set(aliases)] }, sortOrder };
  if (input.document && category !== "documents") return null;
  if (category === "exams" || category === "academicExams") {
    if (!code || !scale || scale.kind === "grade" || current && current.value !== code) return null;
    return { ...base, value: name, metadata: { ...base.metadata, ...scale, code, schemaVersion: 1,
      inputMode: scale.kind === "levels" ? "select" : scale.inputMode } };
  }
  if (category === "grades") return scale?.kind === "grade" && (!current || Number(current.value) === scale.max) ?
    { ...base, value: name, metadata: { ...base.metadata, schemaVersion: 1, scale: scale.max, min: scale.min, max: scale.max, step: scale.step } } : null;
  if (scale) return null;
  if (category === "documents") return isSafeDocKey(code) && (!current || current.value === code) ?
    { ...base, value: code, metadata: { ...base.metadata, label: name, ...input.document } } : null;
  if (category === "currency") {
    const value = normalizeCatalogCurrency(code ?? name);
    return value && (!current || current.value === value) ? { ...base, value,
      metadata: { ...base.metadata, label: name } } : null;
  }
  const limit = category === "intake" ? 70 : category === "degree" || category === "language" ? 80 : 100;
  return name.length <= limit && (category !== "intake" || !/[,;\n]/.test(name)) ? { ...base, value: name } : null;
}

export function programmeReviewValue(view: PartnerIntakeView, id: string, values: PartnerProgramEdit) {
  const programme = view.programs?.find(row => row.id === id);
  if (!programme || !values.name ||
    values.currency && !normalizeCatalogCurrency(values.currency)) return null;
  const tuition = values.tuitionFee ?? programme.values.tuitionFee;
  const discount = values.discountedFee ?? programme.values.discountedFee;
  if ((values.tuitionFee !== undefined || values.discountedFee !== undefined) && tuition && discount &&
    Number(discount.replace(",", ".")) > Number(tuition.replace(",", "."))) return null;
  const { programEdits } = view.details ?? {};
  return partnerIntakeDetails.safeParse({ ...view.details, programEdits: { ...programEdits, [id]: values } });
}

export function editPartnerProgrammePolicy(
  view: PartnerIntakeView, catalogue: PartnerCatalogue, id: string, field: PartnerIntakeField, change: PartnerProgrammePolicyChange,
  periodId?: number,
): PartnerProgrammePolicies | null {
  const programme = view.programs?.find(row => row.id === id);
  if (!programme) return null;
  const policies = { ...view.programmePolicies };
  const general = policies[id] ?? { overrides: {}, inherit: [] };
  const periods = { ...general.periods };
  if (periodId !== undefined && (!programmeAdmissionField.safeParse(field).success || change.mode === "source" ||
    (!catalogue.periods.some(period => period.id === periodId) && !(change.mode === "inherit" && periods[String(periodId)])))) return null;
  const previous = periodId === undefined ? general : periods[String(periodId)];
  const overrides = { ...previous?.overrides };
  const inherit = new Set(previous?.inherit);
  inherit.delete(field);
  delete overrides[field];
  if (change.mode === "inherit" && periodId === undefined) inherit.add(field);
  if (change.mode === "override") {
    if (Object.keys(change.values).some(key => key !== field) || change.values[field] === undefined ||
      change.values.requiredDocuments?.none && change.values.requiredDocuments.documents.length) return null;
    const level = partnerCatalogueLevel(programme.values.degree) ?? "bachelor";
    const details = normalizePartnerCatalogueDetails(programmePolicyDetails(change.values, field, level), catalogue);
    const prior = programmePolicyDetails(previous?.overrides ?? {}, field, level);
    if (!partnerDetailsComplete(details, field) || !validPartnerCatalogueDetails(details, catalogue, prior, true)) return null;
    Object.assign(overrides, field === "process" || field === "refunds" ? change.values : programmePolicyFromDetails(details, field, level));
  }
  const scope = { overrides, inherit: [...inherit] };
  if (periodId !== undefined) {
    if (Object.keys(overrides).length) periods[String(periodId)] = scope;
    else delete periods[String(periodId)];
  }
  const next = periodId === undefined ? scope : general;
  if (next.inherit.length || Object.keys(next.overrides).length || Object.keys(periods).length) {
    policies[id] = { ...next, periods: Object.keys(periods).length ? periods : undefined };
  } else delete policies[id];
  const parsed = partnerProgrammePolicies.safeParse(policies);
  return parsed.success ? parsed.data : null;
}

export function editPartnerCatalogueAnswer(previous: PartnerIntakeDetails, field: PartnerIntakeField, patch: PartnerIntakeDetails) {
  const keys: readonly (keyof PartnerIntakeDetails)[] = partnerReviewFields[field];
  if (Object.keys(patch).some(key => !keys.includes(key as keyof PartnerIntakeDetails)) ||
    keys.length && !Object.keys(patch).length) return null;
  if (field === "applicationFee" || field === "enrollmentFee" || field === "deposit") {
    const fee = patch.fees?.[field];
    if (!fee || Object.keys(patch.fees ?? {}).length !== 1) return null;
    return { ...previous, fees: { ...previous.fees, [field]: fee } };
  }
  return { ...previous, ...patch };
}

export function linkProgrammePolicyCatalogueRow(view: PartnerIntakeView, catalogue: PartnerCatalogue,
  row: PartnerCatalogueSelection, optionIds: number[]) {
  const { field, programmeId, key, periodId } = row;
  const programme = view.programs?.find(item => item.id === programmeId);
  if (!programme || field === "programme" || !key) return null;
  const prefix = `programme-policy:${programme.id}:${periodId === undefined ? "" : `${periodId}:`}`;
  const general = view.programmePolicies?.[programme.id];
  const policy = periodId === undefined ? general : general?.periods?.[String(periodId)];
  if (!key.startsWith(prefix) || policy?.overrides[field] === undefined) return null;
  const level = partnerCatalogueLevel(programme.values.degree) ?? "bachelor";
  const scoped = programmePolicyDetails(policy.overrides, field, level);
  const updated = linkCatalogueReviewRow({ answers: {}, findings: {}, documents: [], submittedAt: view.submittedAt, details: scoped },
    catalogue, { ...row, key: key.slice(prefix.length) }, optionIds);
  return updated ? editPartnerProgrammePolicy(view, catalogue, programme.id, field, {
    mode: "override", values: programmePolicyFromDetails(updated, field, level),
  }, periodId) : null;
}

export function linkCatalogueReviewRow(
  view: PartnerIntakeView, catalogue: PartnerCatalogue, row: PartnerCatalogueSelection, optionIds: number[],
): PartnerIntakeDetails | null {
  const key = row.key;
  if (!key || new Set(optionIds).size !== optionIds.length) return null;
  const [kind, part, ...rest] = key.split(":");
  if (row.field === "programme") {
    const programme = view.programs?.find(item => item.id === row.programmeId);
    if (!programme || !Object.hasOwn(partnerProgramCatalogue, part) || row.category === "periods") return null;
    const group = row.category;
    const options = optionIds.map(id => catalogue[group].find(option => option.id === id));
    if (options.some(option => !option) || optionIds.length !== 1 && part !== "intakes") return null;
    const previous = programme.values;
    const values = partnerProgramEdit.safeParse({
      name: previous.name ?? "", degree: previous.degree ?? "", language: previous.language ?? "", intakes: previous.intakes ?? "",
      ...view.details?.programEdits?.[programme.id],
      [part]: options.map(option => option!.value).join(", "),
    });
    if (!values.success) return null;
    const parsed = programmeReviewValue(view, programme.id, values.data);
    return parsed?.success ? parsed.data : null;
  }
  if (optionIds.length !== 1) return null;
  const id = optionIds[0];
  const details = structuredClone(view.details ?? {});
  if (row.category === "documents") {
    const suggestion = kind === "suggested-document" ? view.suggestedDocuments?.[Number(part)] : undefined;
    const level = partnerDocumentLevel.safeParse(suggestion?.scope ?? part);
    const option = catalogue.documents.find(choice => choice.id === id);
    if (!level.success || !option) return null;
    if (suggestion) {
      const { documentId: _id, scope: _scope, stage: _stage, ...item } = suggestion;
      const empty = () => ({ documents: [], notes: "", notOffered: false });
      const checklist: NonNullable<PartnerIntakeDetails["checklist"]> = details.checklist ?? { bachelor: empty(), master: empty() };
      const selected = checklist[level.data] ?? empty();
      const sources = (view.suggestedDocuments ?? []).filter(row => (row.scope === level.data || row.scope === "all") &&
        (!row.stage || row.stage === "application"));
      const identity = (row: typeof item) => JSON.stringify([catalogueText(row.name), row.condition ?? "", row.mandatory]);
      const documents = new Map(sources.map(({ documentId: _source, scope: _level, stage: _step, ...row }) =>
        [identity(row), row]));
      documents.set(identity(item), { ...item, optionId: id, code: option.value });
      checklist[level.data] = { ...selected, documents: [...documents.values()] };
      details.checklist = checklist;
    } else {
      const item = details.checklist?.[level.data]?.documents[Number(rest[0])];
      if (!item) return null;
      item.optionId = id;
      item.code = option.value;
    }
  } else if (row.category === "academicExams" || row.category === "exams") {
    const academic = row.category === "academicExams";
    const list = academic ? details.academicExams?.exams : details.languageExams?.exams;
    const index = Number(part);
    const suggested = kind.startsWith("suggested-");
    const source = suggested ? (academic ? view.suggestedExams : view.suggestedLanguageExams)?.[index] : list?.[index];
    if (!source) return null;
    const { option, score, original } = catalogueExam({ ...source, optionId: id }, catalogue[row.category]);
    if (!option) return null;
    const exam = { exam: option.value, optionId: id, name: source.name, minimum: score, original };
    if (academic) {
      const exams = details.academicExams?.exams ?? [];
      if (suggested) {
        for (const [i, { documentId: _id, ...row }] of (view.suggestedExams ?? []).entries()) exams.push(i === index ? exam : row);
      } else exams[index] = exam;
      details.academicExams = { exams, notRequired: false, requirement: details.academicExams?.requirement };
    } else {
      const exams = details.languageExams?.exams ?? [];
      const languageExam = { ...exam, sectionScores: "sectionScores" in source && typeof source.sectionScores === "string" ? source.sectionScores : "" };
      if (suggested) {
        for (const [i, { documentId: _id, ...row }] of (view.suggestedLanguageExams ?? []).entries()) exams.push(i === index ? languageExam : row);
      } else exams[index] = languageExam;
      details.languageExams = { exams, notRequired: false, conditional: details.languageExams?.conditional ?? "" };
    }
  } else if (row.category === "grades") {
    const suggestion = kind === "suggested-grade" ? view.suggestedGrades?.[Number(part)] : undefined;
    const level = partnerStudyLevel.safeParse(suggestion?.level ?? part);
    const item = suggestion ?? (kind === "exception" ? details.gradeExceptions?.[Number(part)] : level.success ? details.grades?.[level.data] : undefined);
    const option = catalogue.grades.find(choice => choice.id === id);
    if (!item || !option) return null;
    const { score } = catalogueGrade({ ...item, scaleOptionId: id }, catalogue.grades);
    if (item.minimum && score === undefined) return null;
    const linked = { qualification: item.qualification, minimum: score ?? "", scale: option.value, scaleOptionId: id };
    if (suggestion && level.success) details.grades = { ...details.grades, [level.data]: linked };
    else Object.assign(item, linked);
  } else if (row.category === "currency") {
    const suggestion = kind === "suggested-fee" ? view.suggestedFees?.[Number(part)] : undefined;
    const field = partnerFeeField.safeParse(suggestion?.field ?? part);
    const item = suggestion ?? (field.success ? details.fees?.[field.data]?.rows[Number(rest[0])] : undefined);
    const currency = catalogue.currency.find(choice => choice.id === id);
    if (!item || !currency) return null;
    const linked = { title: item.title, amount: item.amount, due: item.due, currency: currency.value, currencyOptionId: id };
    if (suggestion && field.success) {
      const rows = (view.suggestedFees ?? []).flatMap(({ documentId: _id, field: fee, ...row }, index) =>
        fee === field.data ? [index === Number(part) ? linked : row] : []);
      details.fees = { ...details.fees, [field.data]: { rows, none: false } };
    }
    else Object.assign(item, linked);
  } else if (kind === "calendar" || kind === "suggested-calendar") {
    const source = kind === "suggested-calendar" ? view.suggestedCalendar?.[Number(part)] : undefined;
    const item = source ? { ...source, documentId: undefined } : details.calendar?.[Number(part)];
    if (!item) return null;
    if (row.category === "periods") {
      const period = catalogue.periods.find(choice => choice.id === id);
      if (!period) return null;
      item.periodId = id;
      item.term = period.term;
      item.campus = period.campus ?? undefined;
      delete item.intakeOptionId;
    } else {
      const intake = catalogue.intake.find(choice => choice.id === id);
      if (!intake) return null;
      item.intakeOptionId = id;
      item.term = intake.value;
    }
    if (source) {
      const { documentId: _id, ...calendar } = item as typeof source;
      details.calendar = (view.suggestedCalendar ?? []).map(({ documentId: _doc, ...row }, index) => index === Number(part) ? calendar : row);
    }
  } else return null;
  const parsed = partnerIntakeDetails.safeParse(details);
  return parsed.success ? parsed.data : null;
}

export function linkedPartnerCatalogueAnswer(
  field: PartnerIntakeField, details: PartnerIntakeDetails, catalogue: PartnerCatalogue,
) {
  const join = (...values: (string | undefined)[]) => values.filter(Boolean).join(" · ");
  let lines: string[];
  switch (field) {
    case "academicExams": case "languageScores": {
      const language = field === "languageScores";
      const choices = language ? catalogue.exams : catalogue.academicExams;
      const exams = language ? details.languageExams : details.academicExams;
      lines = (exams?.exams ?? []).map(row => join(catalogueExam(row, choices).option?.label || row.name || row.exam, row.minimum,
        "sectionScores" in row ? row.sectionScores as string : undefined));
      if (language && details.languageExams?.conditional) lines.push(details.languageExams.conditional);
      break;
    }
    case "minimumGrade":
      lines = Object.entries(details.grades ?? {}).map(([level, row]) => join(level, row.qualification, [row.minimum, row.scale].filter(Boolean).join(" / ")));
      lines.push(...(details.gradeExceptions ?? []).map(row => join(
        row.programName || row.catalogProgramIds?.map(id => catalogue.programs.find(programme => programme.id === id)?.name).filter(Boolean).join(", "),
        row.qualification, [row.minimum, row.scale].filter(Boolean).join(" / "),
      )));
      break;
    case "calendar":
      lines = (details.calendar ?? []).map(row => join(row.term, row.campus, row.opensOn, row.deadline, row.deadlineTime, row.timeZone, row.notes));
      break;
    case "applicationFee": case "enrollmentFee": case "deposit":
      lines = (details.fees?.[field]?.rows ?? []).map(row => join(row.title, [row.amount, row.currency].filter(Boolean).join(" "), row.due));
      break;
    default: return undefined;
  }
  const result = partnerIntakeValue.safeParse(lines.join("\n"));
  return result.success ? result.data : undefined;
}
