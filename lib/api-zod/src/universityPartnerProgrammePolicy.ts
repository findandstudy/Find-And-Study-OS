import { normalizeCatalogCurrency } from "./currencies";
import { catalogueText, partnerCatalogueLevel } from "./universityPartnerCatalogChoices";
import {
  type PartnerDocumentLevel, type PartnerFeeField, type PartnerIntakeDetails, type PartnerIntakeField,
  type PartnerIntakeView, type PartnerProgrammePolicyValues, type PartnerProgramRow,
} from "./universityPartnerIntake";
import type { PartnerCatalogue } from "./universityPartnerCatalogChoices";

export const programmeFeeColumns = { applicationFee: "applicationFee", enrollmentFee: "enrollmentFee", deposit: "depositFee" } as const;
export const publishableProgrammeFeeFields = ["applicationFee", "deposit"] as const;

export function programmeCatalogueFee(
  fee: NonNullable<PartnerProgrammePolicyValues["applicationFee"]>, currency: string | null, currencies: PartnerCatalogue["currency"],
) {
  if (fee.none && !fee.rows.length) return { amount: 0 } as const;
  const [row] = fee.rows;
  if (fee.none || fee.rows.length !== 1 || !row || !["all applicants", "tüm başvuranlar", "tüm adaylar"].includes(catalogueText(row.title))) {
    return { reason: "feeVariants" } as const;
  }
  if (row.due || !row.amount) return { reason: "policyScope" } as const;
  const code = normalizeCatalogCurrency(currency);
  if (!code || row.currency !== code || !currencies.some(option => option.value === code &&
    (row.currencyOptionId === undefined || option.id === row.currencyOptionId))) return { reason: "feeCurrency" } as const;
  const amount = Number(row.amount.replace(",", "."));
  // The catalogue stores real values. Preserve the precision entered in the fee form.
  return Number(Math.fround(amount).toFixed(3)) === amount && amount >= 0 ? { amount } : { reason: "policyScope" } as const;
}

const join = (...values: (string | undefined | null)[]) => values.filter(value => value?.trim()).join(" · ");
const studyLevel = (level: PartnerDocumentLevel) => level === "language_course" ? "bachelor" : level;

/** Adapt the scoped policy to the existing level-aware field editors. */
export function programmePolicyDetails(values: PartnerProgrammePolicyValues, field: PartnerIntakeField, level: PartnerDocumentLevel): PartnerIntakeDetails {
  switch (field) {
    case "requiredDocuments": {
      const rule = values.requiredDocuments;
      if (!rule) return {};
      const guard = { documents: [], notes: "", notOffered: true };
      return { checklist: { bachelor: guard, master: guard,
        [level]: { documents: rule.documents, notes: rule.notes, notOffered: rule.none } } };
    }
    case "minimumGrade": return values.minimumGrade ? { grades: { [studyLevel(level)]: values.minimumGrade } } : {};
    case "ageLimit": return values.ageLimit ? { ages: { [studyLevel(level)]: values.ageLimit } } : {};
    case "calendar": return { calendar: values.calendar };
    case "academicExams": return { academicExams: values.academicExams };
    case "languageScores": return { languageExams: values.languageScores };
    case "excludedNationalities": return { nationalities: values.excludedNationalities };
    case "applicationFee": case "enrollmentFee": case "deposit": {
      const fee = values[field];
      return fee ? { fees: { [field]: fee } } : {};
    }
    default: return {};
  }
}

export function programmePolicyFromDetails(details: PartnerIntakeDetails, field: PartnerIntakeField, level: PartnerDocumentLevel): PartnerProgrammePolicyValues {
  switch (field) {
    case "requiredDocuments": {
      const document = details.checklist?.[level];
      return document ? { requiredDocuments: { documents: document.documents, notes: document.notes, none: document.notOffered } } : {};
    }
    case "minimumGrade": return { minimumGrade: details.grades?.[studyLevel(level)] };
    case "ageLimit": return { ageLimit: details.ages?.[studyLevel(level)] };
    case "calendar": return { calendar: details.calendar };
    case "academicExams": return { academicExams: details.academicExams };
    case "languageScores": return { languageScores: details.languageExams };
    case "excludedNationalities": return { excludedNationalities: details.nationalities };
    case "applicationFee": case "enrollmentFee": case "deposit": return { [field]: details.fees?.[field] };
    default: return {};
  }
}

export function programmePolicyLines(values: PartnerProgrammePolicyValues, field: PartnerIntakeField, catalogue?: PartnerCatalogue, tr = false): string[] {
  switch (field) {
    case "process": case "refunds": return values[field] ? [values[field]] : [];
    case "applicationFee": case "enrollmentFee": case "deposit": {
      const fee = values[field];
      return fee?.none ? [tr ? "Ücret yok" : "No fee"] :
        fee?.rows.map(row => join(row.title, [row.amount, row.currency].filter(Boolean).join(" "), row.due)) ?? [];
    }
    case "minimumGrade": {
      const grade = values.minimumGrade;
      const qualification = grade?.qualification === "high_school" ? (tr ? "Lise diploması" : "High school diploma") :
        grade?.qualification === "bachelor" ? (tr ? "Lisans diploması" : "Bachelor’s degree") :
          grade?.qualification === "master" ? (tr ? "Yüksek lisans diploması" : "Master’s degree") : grade?.qualification;
      return grade ? [join(qualification, [grade.minimum, grade.scale].filter(Boolean).join(" / "))] : [];
    }
    case "languageScores": case "academicExams": {
      const exams = values[field];
      const choices = field === "academicExams" ? catalogue?.academicExams : catalogue?.exams;
      const rows = exams?.notRequired ? [tr ? "Sınav zorunlu değil" : "No exam required"] :
        exams?.exams.map(row => join(choices?.find(option => option.id === row.optionId)?.label || row.name || row.exam, row.minimum,
          "sectionScores" in row && typeof row.sectionScores === "string" ? row.sectionScores : undefined)) ?? [];
      if (field === "languageScores" && values.languageScores?.conditional) rows.push(values.languageScores.conditional);
      return rows;
    }
    case "requiredDocuments": {
      const rule = values.requiredDocuments;
      return rule?.none ? [tr ? "Evrak istenmiyor" : "No documents required"] :
        [...(rule?.documents.map(row => join(catalogue?.documents.find(option => option.id === row.optionId)?.label || row.name, row.condition)) ?? []),
          ...(rule?.notes ? [rule.notes] : [])];
    }
    case "ageLimit": {
      const age = values.ageLimit;
      if (!age) return [];
      if (age.unrestricted) return [tr ? "Yaş veya eğitim arası sınırı yok" : "No age or study gap limit"];
      return [
        age.minimum && join(tr ? "Alt yaş" : "Minimum age", age.minimum),
        age.maximum && join(tr ? "Üst yaş" : "Maximum age", age.maximum),
        age.gap && join(tr ? "En fazla eğitim arası (yıl)" : "Maximum study gap (years)", age.gap),
      ].filter(Boolean);
    }
    case "calendar": return values.calendar?.map(row => join(row.term, row.campus, row.opensOn && (tr ? "Açılış " : "Opens ") + row.opensOn,
      row.deadline && (tr ? "Son tarih " : "Deadline ") + row.deadline, row.deadlineTime, row.timeZone, row.notes)) ?? [];
    case "excludedNationalities": {
      const rule = values.excludedNationalities;
      return rule?.none ? [tr ? "Uyruk kısıtı yok" : "No nationality exclusions"] :
        [rule?.codes.join(", "), rule?.notes].filter((line): line is string => !!line);
    }
  }
}

export function programmeUniversityLines(view: PartnerIntakeView, row: PartnerProgramRow, field: PartnerIntakeField, catalogue?: PartnerCatalogue, tr = false) {
  const level = partnerCatalogueLevel(row.values.degree);
  const details = view.details ?? {};
  const hasLevelScope = field === "minimumGrade" || field === "ageLimit" || field === "requiredDocuments";
  const hasGeneralLevel = level && (level !== "language_course" || field === "requiredDocuments");
  const saved = hasGeneralLevel || !hasLevelScope ? programmePolicyFromDetails(details, field, level ?? "bachelor") : {};
  const values = saved[field] === undefined ? suggestedUniversityPolicy(view, field, level) : saved;
  if (values.requiredDocuments?.none) return [tr ? "Üniversite paketinde bu seviye sunulmuyor." : "This level is marked as not offered in the university package."];
  const lines = programmePolicyLines(values, field, catalogue, tr);
  if (lines.length) return lines;
  const answer = view.answers[field];
  return answer ? [answer] : [...new Set(view.findings[field]?.map(row => row.value) ?? [])];
}

function suggestedUniversityPolicy(view: PartnerIntakeView, field: PartnerIntakeField, level?: PartnerDocumentLevel): PartnerProgrammePolicyValues {
  switch (field) {
    case "requiredDocuments": {
      const documents = view.suggestedDocuments?.filter(row => (row.scope === level || row.scope === "all") && (!row.stage || row.stage === "application")) ?? [];
      const notes = view.suggestedDocumentNotes?.filter(row => (row.scope === level || row.scope === "all") && (!row.stage || row.stage === "application"))
        .map(row => row.value).join("\n") ?? "";
      return { requiredDocuments: { documents, notes, none: false } };
    }
    case "minimumGrade": return { minimumGrade: view.suggestedGrades?.find(row => row.level === level) };
    case "ageLimit": return { ageLimit: view.suggestedAges?.find(row => row.level === level) };
    case "calendar": return { calendar: view.suggestedCalendar };
    case "academicExams": return { academicExams: { exams: view.suggestedExams ?? [], notRequired: false } };
    case "languageScores": return { languageScores: { exams: view.suggestedLanguageExams ?? [], notRequired: false,
      conditional: view.suggestedLanguageConditions?.map(row => row.value).join("\n") ?? "" } };
    case "applicationFee": case "enrollmentFee": case "deposit":
      return { [field]: { rows: view.suggestedFees?.filter(row => row.field === field) ?? [], none: false } };
    default: return {};
  }
}

export function programmeSourceLines(view: PartnerIntakeView, row: PartnerProgramRow, field: PartnerIntakeField, catalogueId?: number) {
  const existing = (view.progress?.exceptions ?? []).filter(exception => exception.field === field && exception.programIds.includes(row.id))
    .map(exception => exception.value);
  if (field === "minimumGrade") {
    existing.push(...(view.details?.gradeExceptions ?? []).filter(exception =>
      exception.programIds.includes(row.id) || catalogueId !== undefined && exception.catalogProgramIds?.includes(catalogueId))
      .map(exception => join(exception.qualification, [exception.minimum, exception.scale].filter(Boolean).join(" / "))));
  }
  const values = row.values;
  const feeColumn = Object.hasOwn(programmeFeeColumns, field) ? programmeFeeColumns[field as PartnerFeeField] : undefined;
  const amount = feeColumn ? values[feeColumn] : undefined;
  const sourceValue = amount ? [amount, values.currency].filter(Boolean).join(" ") : field === "minimumGrade" ? values.minGpa :
    field === "languageScores" ? values.minLanguageScore : field === "process" ? values.requirements : undefined;
  return [...new Set([...existing, ...(sourceValue ? [sourceValue] : [])])].filter(Boolean);
}

export function programmePolicyMode(view: PartnerIntakeView, row: PartnerProgramRow, field: PartnerIntakeField, catalogueId?: number) {
  const policy = view.programmePolicies?.[row.id];
  if (policy?.overrides[field] !== undefined) return "override";
  if (policy?.inherit.includes(field)) return "inherit";
  return programmeSourceLines(view, row, field, catalogueId).length ? "source" : "inherit";
}
