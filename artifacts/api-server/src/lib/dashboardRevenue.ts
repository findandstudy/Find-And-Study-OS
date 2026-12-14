import { singleCurrencyAmount, type CurrencyAmounts } from "@workspace/api-zod";
import { commissionsTable as commission, db } from "@workspace/db";
import { ledgerScope, resolvedLedgerBranch, type FinanceActor } from "./financeBranchScope";
import { and, eq, inArray, sql } from "drizzle-orm";
import { businessDate, BUSINESS_TIME_ZONE as zone } from "@workspace/i18n";

type RevenueScope = { kind: "company"; viewer: FinanceActor } | { kind: "agent" | "subAgent"; agentIds: number[] };

export async function readDashboardRevenue(scope: RevenueScope, season: string | null, now = new Date()) {
  // One reference instant for the period label and both local-midnight bounds.
  const revenueMonth = businessDate(now).slice(0, 7);
  const start = sql`${revenueMonth + "-01"}::date::timestamp`;
  const inMonth = sql`${commission.confirmedAt} >= (${start} AT TIME ZONE ${zone})
    AND ${commission.confirmedAt} < ((${start} + interval '1 month') AT TIME ZONE ${zone})`;
  const agent = sql`coalesce(${commission.agentCommissionAmount}, 0)`;
  const subAgent = sql`coalesce(${commission.subAgentCommissionAmount}, 0)`;
  // Match commissionNetByCurrency. Staff costs may have their own denomination.
  // Do all subtraction and aggregation in PostgreSQL numeric, before conversion to JSON.
  const entries = scope.kind === "company"
    ? sql`(${commission.currency}, coalesce(${commission.universityCommissionAmount}, 0) - ${agent} - ${subAgent}),
          (coalesce(nullif(${commission.staffCommissionCurrency}, ''), ${commission.currency}),
           -nullif(${commission.staffCommissionAmount}, 0))`
    : sql`(${commission.currency}, ${scope.kind === "subAgent" ? subAgent : sql`${agent} - ${subAgent}`})`;

  const filter = and(
    inArray(commission.status, ["confirmed", "collected_partial", "collected_full", "settled"]),
    season ? eq(commission.season, season) : inMonth,
    scope.kind === "company" ? ledgerScope(scope.viewer, commission) : and(
      inArray(scope.kind === "subAgent" ? commission.subAgentId : commission.agentId, scope.agentIds),
      // The matched payee's own link must cover this row, even for multi-agency scopes.
      // Both payee columns (when present) are verified inside resolvedLedgerBranch.
      resolvedLedgerBranch(commission, sql`exists (select 1 from branches b
        where b.id = fs.branch_id and b.archived_at is null)`),
    ),
  );
  const { rows } = await db.execute<{ code: string; monthly: string | null; total: string }>(sql`
    SELECT upper(btrim(entry.code) COLLATE "C") AS code,
           (sum(entry.amount) FILTER (WHERE ${inMonth}))::text AS monthly,
           sum(entry.amount)::text AS total
    FROM ${commission}
    CROSS JOIN LATERAL (VALUES ${entries}) AS entry(code, amount)
    WHERE ${filter} AND entry.amount IS NOT NULL
    GROUP BY 1 ORDER BY 1
  `);

  const monthlyRevenueByCurrency: CurrencyAmounts = {};
  const seasonRevenueByCurrency: CurrencyAmounts = {};
  let monthlyRevenueNeedsReview = false;
  let seasonRevenueNeedsReview = false;
  for (const { code, monthly, total } of rows) {
    // Preserve custom catalog codes. Never reclassify malformed historical data as USD.
    const validCode = /^[A-Z]{2,5}$/.test(code);
    if (monthly !== null) {
      const value = Number(monthly);
      if (validCode && Number.isFinite(value)) monthlyRevenueByCurrency[code] = value;
      else monthlyRevenueNeedsReview = true;
    }
    if (season) {
      const value = Number(total);
      if (validCode && Number.isFinite(value)) seasonRevenueByCurrency[code] = value;
      else seasonRevenueNeedsReview = true;
    }
  }
  return {
    revenueMonth,
    monthlyRevenue: monthlyRevenueNeedsReview ? null : singleCurrencyAmount(monthlyRevenueByCurrency),
    monthlyRevenueByCurrency,
    monthlyRevenueNeedsReview,
    ...(season ? { seasonRevenueByCurrency, seasonRevenueNeedsReview } : {}),
  };
}
