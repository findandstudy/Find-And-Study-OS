import { normalizeCourseFinderCurrency } from "./courseFinderCurrency";

export type ProposalFeeAdjustmentProgram = {
  currency?: string | null;
  serviceFeeAmount?: number | null;
};

export type ProposalFeeAdjustmentContext = {
  currency: string;
  currencies: string[];
  hasMultipleCurrencies: boolean;
  hasUnknownCurrency: boolean;
  sampleFee: number;
};

/**
 * A flat monetary adjustment is only meaningful when every selected program
 * uses the same currency. Keep this decision outside the modal so both the
 * opening preview and the final PDF generation can use the same contract.
 */
export function getProposalFeeAdjustmentContext(
  programs: ProposalFeeAdjustmentProgram[],
): ProposalFeeAdjustmentContext {
  const normalized = programs.map((program) => normalizeCourseFinderCurrency(program.currency));
  const currencies = [...new Set(normalized.filter((code): code is string => code !== null))];
  const sampleFee = programs
    .map((program) => program.serviceFeeAmount)
    .find((amount): amount is number => amount != null && Number.isFinite(amount) && amount > 0) ?? 0;

  return {
    currency: currencies.length === 1 ? currencies[0] : "USD",
    currencies,
    hasMultipleCurrencies: currencies.length > 1,
    hasUnknownCurrency: normalized.some(code => code === null),
    sampleFee,
  };
}
