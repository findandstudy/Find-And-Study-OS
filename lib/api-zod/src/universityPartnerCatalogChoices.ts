import { scoreValid, type ExamRule } from "./exams";
import { gradeScale, splitGpa, validGpa, type GradeRule } from "./grades";
import type { PartnerAcademicExam, PartnerDocumentLevel, PartnerGradeRule, PartnerIntakeField, PartnerProgramKey } from "./universityPartnerIntake";

export type PartnerCatalogChoice = {
  id: number; value: string; label: string; aliases?: string[];
  sortOrder?: number; updatedAt?: string;
  document?: { accept: string; icon: string };
};
export type PartnerExamChoice = PartnerCatalogChoice & { rule: ExamRule };
export type PartnerGradeChoice = PartnerCatalogChoice & { rule: GradeRule };
export type PartnerProgramSetting = {
  id: number; name: string; degree: string | null; language: string | null; field: string | null;
  duration: string | null; intakes: string | null; currency: string | null; feeType: string | null;
  documents: { code: string; mandatory: boolean }[];
  grade: { qualification: string | null; minimum: number | null; scale: string | null };
};
export type PartnerCatalogue = {
  documents: PartnerCatalogChoice[];
  exams: PartnerExamChoice[];
  academicExams: PartnerExamChoice[];
  grades: PartnerGradeChoice[];
  degree: PartnerCatalogChoice[];
  language: PartnerCatalogChoice[];
  field: PartnerCatalogChoice[];
  duration: PartnerCatalogChoice[];
  currency: PartnerCatalogChoice[];
  fee_type: PartnerCatalogChoice[];
  intake: PartnerCatalogChoice[];
  programs: PartnerProgramSetting[];
  periods: { id: number; term: string; campus: string | null; opensOn: string | null; deadline: string | null; timeZone: string }[];
  levelDocuments: Partial<Record<PartnerDocumentLevel, { code: string; mandatory: boolean }[]>>;
  current: {
    grade: PartnerProgramSetting["grade"];
    language: { test: string; overall: number }[];
    conditionalLanguage: boolean;
    nationalityPolicy: string;
    acceptedNationalities: string[];
    excludedNationalities: string[];
  };
};
export type PartnerCatalogueReview = {
  rows: { key: string; kind: "document" | "academic" | "language"; name: string; scope?: PartnerDocumentLevel; minimum?: string }[];
  documents: PartnerCatalogChoice[];
  academic: PartnerExamChoice[];
  language: PartnerExamChoice[];
};
export type PartnerCatalogueSelection = {
  field: PartnerIntakeField | "programme";
  category: keyof Omit<PartnerCatalogue, "programs" | "levelDocuments" | "current">;
  value: string;
  level?: PartnerDocumentLevel | "all" | "unspecified";
  programme?: string;
  key?: string;
  programmeId?: string;
  periodId?: number;
  suppliedName?: string;
  options: Pick<PartnerCatalogChoice, "id" | "value" | "label">[];
};

export function catalogueText(value: string) {
  return value.normalize("NFKC").toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const degrees: Record<PartnerDocumentLevel, readonly string[]> = {
  associate: ["associate", "associate degree", "ön lisans", "önlisans"],
  bachelor: ["bachelor", "bachelor s", "bachelor s degree", "bachelor degree", "undergraduate", "bsc", "b sc", "ba", "b a", "lisans"],
  master: ["master", "master s", "master s degree", "master degree", "msc", "m sc", "ma", "m a", "mba", "master of business administration", "yüksek lisans"],
  doctorate: ["doctorate", "doctoral", "doctoral degree", "ph d", "phd", "doktora"],
  language_course: ["language course", "dil kursu"],
};
export function partnerCatalogueLevel(value: string | undefined | null) {
  if (!value) return undefined;
  return (Object.entries(degrees) as [PartnerDocumentLevel, readonly string[]][])
    .find(([, names]) => names.includes(catalogueText(value)))?.[0];
}

const qualifications = {
  high_school: ["high school", "high school diploma", "general secondary education", "secondary education", "secondary school",
    "secondary school diploma", "upper secondary diploma", "upper secondary education", "lise", "lise diploması"],
  bachelor: degrees.bachelor.concat("bachelor diploma"),
  master: degrees.master.concat("master diploma"),
} as const;
export const partnerPriorQualifications = Object.keys(qualifications) as (keyof typeof qualifications)[];
export function partnerCatalogueQualification(input: string) {
  const name = catalogueText(input);
  return partnerPriorQualifications.find(code => code === input || qualifications[code].some(alias => alias === name));
}

export function matchingCatalogueChoices<T extends PartnerCatalogChoice>(options: readonly T[], raw: string): T[] {
  const query = catalogueText(raw);
  if (!query) return [];
  const byCode = options.filter(option => catalogueText(option.value) === query);
  if (byCode.length) return byCode;
  return options.filter(option => [option.label, ...(option.aliases ?? [])].some(name => catalogueText(name) === query));
}

export function matchCatalogueChoice<T extends PartnerCatalogChoice>(options: readonly T[], raw: string): T | undefined {
  const matches = matchingCatalogueChoices(options, raw);
  return matches.length === 1 ? matches[0] : undefined;
}

export function catalogueGrade(rule: PartnerGradeRule, options: readonly PartnerGradeChoice[]) {
  const raw = rule.scale.trim().replace(/^%$/, "100")
    .replace(/^(?:0\s*[-–]\s*)?(\d+)(?:\s*[- ]?point|\s*%)?$/i, "$1");
  const parsed = splitGpa(rule.minimum.replace(",", "."), gradeScale(raw) ?? undefined);
  const byId = options.find(option => option.id === rule.scaleOptionId);
  const scale = byId?.rule.scale ?? gradeScale(raw) ?? matchCatalogueChoice(options, raw)?.rule.scale ?? parsed?.scale;
  const matches = options.filter(option => option.rule.scale === scale);
  const option = byId ?? (matches.length === 1 ? matches[0] : undefined);
  const score = option && splitGpa(rule.minimum.replace(",", "."), option.rule.scale);
  return { option, score: score && validGpa(score.score, [{ id: option!.id, value: option!.value, metadata: option!.rule, isActive: true }], score.scale)
    ? score.score : undefined, qualification: partnerCatalogueQualification(rule.qualification) };
}

export function catalogueExam(raw: PartnerAcademicExam, choices: readonly PartnerExamChoice[]) {
  const original = raw.original || (raw.exam && raw.exam !== "other" ? raw.exam : raw.name);
  const rawScore = raw.minimum.trim().replace(",", ".");
  const inputScore = /^(?:≥\s*|>=\s*)?(\d+(?:\.\d+)?)\s*\+?$/.exec(rawScore)?.[1] ?? rawScore;
  const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+)$/.exec(inputScore);
  const score = fraction?.[1] ?? inputScore;
  const choicesForName = matchingCatalogueChoices(choices, original);
  const matches = choicesForName.length || !raw.name ? choicesForName : matchingCatalogueChoices(choices, raw.name);
  const options = raw.optionId ? choices.filter(option => option.id === raw.optionId) : matches;
  const valid = options.filter(candidate => (!fraction || candidate.rule.max === Number(fraction[2])) &&
    (!score || scoreValid(candidate.rule, score)));
  const option = valid.length === 1 ? valid[0] : undefined;
  return { option, score, original };
}

export const partnerProgramCatalogue = {
  degree: "degree", language: "language", field: "field", duration: "duration", currency: "currency", feeType: "fee_type", intakes: "intake",
} as const;
type ProgrammeChoiceField = keyof typeof partnerProgramCatalogue;

export function catalogueProgrammeFields(values: Partial<Record<PartnerProgramKey, string>>, catalogue: PartnerCatalogue) {
  const mapped: Partial<Record<ProgrammeChoiceField, PartnerCatalogChoice[]>> = {};
  const unmatched: ProgrammeChoiceField[] = [];
  for (const [field, key] of Object.entries(partnerProgramCatalogue) as [ProgrammeChoiceField, typeof partnerProgramCatalogue[ProgrammeChoiceField]][]) {
    const raw = values[field];
    if (!raw) continue;
    const options = catalogue[key];
    const items = field === "intakes" ? raw.split(/[,;\n]+/).map(value => value.trim()).filter(Boolean) : [raw];
    const found = items.flatMap(value => {
      const choice = matchCatalogueChoice(options, value);
      if (choice) return [choice];
      if (field !== "degree" || matchingCatalogueChoices(options, value).length) return [];
      const level = partnerCatalogueLevel(value);
      const alternatives = level ? options.filter(option => partnerCatalogueLevel(option.value) === level) : [];
      return alternatives.length === 1 ? alternatives : [];
    });
    if (found.length === items.length && items.length) mapped[field] = [...new Map(found.map(choice => [choice.id, choice])).values()];
    else unmatched.push(field);
  }
  return { mapped, unmatched };
}
