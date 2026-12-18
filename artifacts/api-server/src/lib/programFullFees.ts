import { programsTable } from "@workspace/db/schema";
import { sql } from "drizzle-orm";

export const fullProgramFeeColumns = {
  fullProgramTuitionFee: programsTable.fullProgramTuitionFee,
  fullProgramDiscountedFee: programsTable.fullProgramDiscountedFee,
  fullProgramLanguageFee: programsTable.fullProgramLanguageFee,
  fullProgramApplicationFee: programsTable.fullProgramApplicationFee,
  fullProgramEnrollmentFee: programsTable.fullProgramEnrollmentFee,
  fullProgramAdaptationFee: programsTable.fullProgramAdaptationFee,
  fullProgramAdvancedFee: programsTable.fullProgramAdvancedFee,
  fullProgramServiceFee: programsTable.fullProgramServiceFee,
};

export const fullProgramFeeKeys = Object.keys(fullProgramFeeColumns) as Array<keyof typeof fullProgramFeeColumns>;

export function isBlankProgramFee(value: unknown): boolean {
  return value == null || (typeof value === "string" && value.trim() === "");
}

export function isValidFullProgramFee(value: unknown): boolean {
  if (isBlankProgramFee(value)) return true;
  if (typeof value !== "string" && typeof value !== "number") return false;
  const amount = Number(value);
  return amount >= 0 && Number.isFinite(Math.fround(amount));
}

export function readFullProgramFees(input: Record<string, unknown>) {
  const fees: Partial<Record<keyof typeof fullProgramFeeColumns, number | null>> = {};
  for (const key of fullProgramFeeKeys) {
    const value = input[key];
    if (value === undefined) continue;
    if (!isValidFullProgramFee(value)) throw new Error(`${key} must be a non-negative amount`);
    fees[key] = isBlankProgramFee(value) ? null : Number(value);
  }
  return fees;
}

/** Retain the existing filter for callers that have not chosen full programme prices. */
export function courseFinderTuitionForPeriod(period: string | undefined) {
  const existing = sql`COALESCE(${programsTable.discountedFee}, ${programsTable.tuitionFee})`;
  if (period !== "full-program") return existing;
  return sql`CASE WHEN
    (${programsTable.priceValidFrom} IS NULL OR ${programsTable.priceValidFrom} <= CURRENT_DATE)
    AND (${programsTable.priceValidUntil} IS NULL OR ${programsTable.priceValidUntil} >= CURRENT_DATE)
    THEN COALESCE(${programsTable.fullProgramDiscountedFee}, ${programsTable.fullProgramTuitionFee},
      CASE WHEN lower(trim(${programsTable.feeType})) IN ('full program', 'per program', 'full programme', 'per programme') THEN ${existing} END)
    END`;
}
