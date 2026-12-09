import { z } from "zod/v4";
import {
  catalogueText, partnerCatalogueLevel, partnerDocumentLevels,
  type PartnerIntakeDetails, type PartnerProgramRow,
} from "@workspace/api-zod/university-partner-intake";

const studyLevel = z.enum(partnerDocumentLevels);
type StudyLevel = z.infer<typeof studyLevel>;
const tuition = {
  amount: z.union([z.string(), z.number().transform(String)])
    .pipe(z.string().trim().regex(/^\d{1,9}(?:\.\d{1,3})?$/)).transform(value => String(Number(value))).optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  period: z.enum(["per year", "per semester", "per term", "per month", "total"]).optional(),
  location: z.string().trim().min(1).max(100),
};
export const partnerTuitionRule = z.discriminatedUnion("scope", [
  z.strictObject({ ...tuition, scope: z.literal("programme"), name: z.string().trim().min(1).max(220), level: studyLevel.optional() }),
  z.strictObject({ ...tuition, scope: z.literal("level"), levels: z.array(studyLevel).min(1).max(partnerDocumentLevels.length) }),
  z.strictObject({ ...tuition, scope: z.literal("all") }),
]);
type TuitionRule = z.infer<typeof partnerTuitionRule>;

export const partnerTuitionInstructions = [
  "Read the tuition table even if it is separate from the programme list or this file contains only prices. Keep tuition separate from application, entry, registration, enrolment, deposits, and optional charges.",
  `Return tuitionRules with one row per explicit tuition rate. A row has amount (plain decimal with no thousands separator), currency (ISO code), period if stated (per year, per semester, per term, per month, or total), and location. Levels are ${partnerDocumentLevels.join(", ")}.`,
  'For a named programme use scope "programme", name (the corresponding exact printed programme name), and level if explicitly identified. For a shared study-level price use scope "level" and levels (array). Use scope "all" only for an explicitly university-wide tuition rate. Return both the shared rate and any named exceptions as separate rows, even when they are in the same table.',
  "Keep each rate attached to its actual table row or column heading. A shared period header applies to the rates under it. Do not infer missing amounts or currencies, treat entry fees as tuition, or generalize rates restricted by applicant category, campus, or intake.",
  "If a programme or study level explicitly has a separate tuition rate but that rate is variable or unavailable, include its scope and location and omit the uncertain amount or currency. That exception still overrides any more general rate.",
].join("\n");

const programmeName = (name?: string) => name?.normalize("NFKC").trim().toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ") ?? "";

export function fillMissingPartnerProgrammeDegrees(rows: PartnerProgramRow[], extracted: Pick<PartnerProgramRow["values"], "name" | "degree">[]) {
  const degreesByName = new Map<string, Map<StudyLevel, string>>();
  for (const item of extracted) {
    const name = programmeName(item.name);
    const level = partnerCatalogueLevel(item.degree);
    if (!name || !level || !item.degree) continue;
    const degrees = degreesByName.get(name) ?? new Map();
    degrees.set(level, item.degree);
    degreesByName.set(name, degrees);
  }
  return rows.map(row => {
    const degrees = degreesByName.get(programmeName(row.values.name));
    if (row.values.degree || degrees?.size !== 1) return row;
    const [degree] = degrees.values();
    return { ...row, values: { ...row.values, degree } };
  });
}

export function applyPartnerProgrammeTuition(rows: PartnerProgramRow[], rules: TuitionRule[], edits: PartnerIntakeDetails["programEdits"]) {
  if (!rules.length) return rows;
  const named = new Map<string, Extract<TuitionRule, { scope: "programme" }>[]>();
  const byLevel = new Map<StudyLevel, TuitionRule[]>();
  const general: TuitionRule[] = [];
  for (const rule of rules) {
    if (rule.scope === "programme") {
      const name = programmeName(rule.name);
      const matches = named.get(name) ?? [];
      matches.push(rule);
      named.set(name, matches);
    } else if (rule.scope === "level") {
      for (const level of new Set(rule.levels)) {
        const matches = byLevel.get(level) ?? [];
        matches.push(rule);
        byLevel.set(level, matches);
      }
    } else general.push(rule);
  }

  const levelsByName = new Map<string, Set<StudyLevel | undefined>>();
  for (const { values } of rows) {
    const name = programmeName(values.name);
    const levels = levelsByName.get(name) ?? new Set();
    levels.add(partnerCatalogueLevel(values.degree));
    levelsByName.set(name, levels);
  }

  return rows.map(row => {
    const { values } = row;
    const name = programmeName(values.name);
    if (!name || values.tuitionFee || edits?.[row.id]?.tuitionFee !== undefined || row.issues.includes("amount")) return row;
    const level = partnerCatalogueLevel(values.degree);
    const programmeRules = named.get(name) ?? [];
    const scoped = programmeRules.filter(rule => rule.level !== undefined && rule.level === level);
    const unscoped = programmeRules.filter(rule => rule.level === undefined);
    const ambiguousName = unscoped.length > 0 && (levelsByName.get(name)?.size ?? 0) > 1;
    const unknownLevel = !level && programmeRules.length > 0 && !unscoped.length;
    if (!scoped.length && (ambiguousName || unknownLevel)) return row;

    const levelRules = level ? byLevel.get(level) : undefined;
    const applicable = scoped.length ? scoped : unscoped.length ? unscoped : levelRules ?? general;
    const rate = applicable[0];
    if (rate?.amount === undefined || !rate.currency ||
        applicable.some(rule => rule.amount !== rate.amount || rule.currency !== rate.currency)) return row;
    const periods = new Set(applicable.flatMap(rule => rule.period ? [rule.period] : []));
    if (periods.size > 1) return row;
    const [period] = periods;

    // A programme row has one currency shared by all its amounts.
    const otherFees = values.discountedFee || values.applicationFee || values.enrollmentFee || values.depositFee;
    if (values.currency ? values.currency.toUpperCase() !== rate.currency : otherFees || row.issues.includes("currency")) return row;
    if (period && values.feeType && catalogueText(values.feeType) !== catalogueText(period)) return row;
    return { ...row, values: { ...values, tuitionFee: rate.amount, currency: rate.currency,
      ...(period && !values.feeType ? { feeType: period } : {}) } };
  });
}
