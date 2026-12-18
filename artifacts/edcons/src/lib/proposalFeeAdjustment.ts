import { normalizeCourseFinderCurrency } from "./courseFinderCurrency";

export type ProposalFeeAdjustmentProgram = {
  currency?: string | null;
  serviceFeeAmount?: number | null;
  fullProgramServiceFee?: number | null;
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

// Built-in PDF fonts cannot reliably render every currency symbol. Keep the
// ISO code for those currencies and reuse formatters for long proposal lists.
const moneyFormats = new Map<string, Intl.NumberFormat>();
export function formatProposalMoney(amount: number | null | undefined, value: unknown): string {
  const code = normalizeCourseFinderCurrency(value);
  if (!code || amount == null || !Number.isFinite(amount)) return "—";
  let format = moneyFormats.get(code);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      style: "currency", currency: code, minimumFractionDigits: 0, maximumFractionDigits: 2,
    });
    moneyFormats.set(code, format);
  }
  const display = format.format(amount);
  if (/^[\x20-\x7e]+$/.test(display)) return display;
  return `${code} ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export const MAX_PROPOSAL_ADJUSTMENT = 100_000;
export type ProposalAdjustments = Readonly<Record<string, number>>;

export function parseProposalAdjustment(input: string, allowNegative: boolean): number | null {
  const text = input.trim()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/^−/, "-");
  if (!text) return 0;
  if (!/^[+-]?\d+$/.test(text)) return null;
  const value = Number(text);
  if (Math.abs(value) > MAX_PROPOSAL_ADJUSTMENT || (!allowNegative && value < 0)) return null;
  return value || 0;
}

export function getProposalServiceFee(
  program: ProposalFeeAdjustmentProgram,
  adjustment = 0,
  hidden = false,
): number | null {
  if (hidden) return null;
  const total = (program.serviceFeeAmount ?? 0) + adjustment;
  return Number.isFinite(total) && total > 0 ? total : null;
}

// Flat amounts never cross a currency boundary. Apply them to PDF copies only.
// Do not retain the original fee on a hidden row, even for derived summaries.
export function prepareProposalFees<T extends ProposalFeeAdjustmentProgram>(
  programs: readonly T[],
  adjustments: ProposalAdjustments,
  options: { hidden: boolean; canAdjust: boolean; allowNegative: boolean },
): T[] | null {
  if (options.hidden) return programs.map(program => ({ ...program, serviceFeeAmount: null, fullProgramServiceFee: null }));
  const currencies = new Set(programs.map(program => normalizeCourseFinderCurrency(program.currency)));
  for (const [currency, amount] of Object.entries(adjustments)) {
    if (!options.canAdjust || !currencies.has(currency) || !Number.isSafeInteger(amount) ||
        parseProposalAdjustment(String(amount), options.allowNegative) === null) return null;
  }
  return programs.map(program => {
    const currency = normalizeCourseFinderCurrency(program.currency);
    const delta = currency ? adjustments[currency] ?? 0 : 0;
    return { ...program, serviceFeeAmount: getProposalServiceFee(program, delta) };
  });
}
