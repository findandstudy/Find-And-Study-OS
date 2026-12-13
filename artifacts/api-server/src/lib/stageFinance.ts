import { db, pipelineStagesTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";

type FinanceStatus = "potential" | "confirmed" | "excluded";

function status(explicit: string | null | undefined, variant: string | null | undefined): FinanceStatus {
  if (explicit === "potential" || explicit === "confirmed" || explicit === "excluded") return explicit;
  if (variant === "won") return "confirmed";
  if (variant === "lost" || variant === "none_finance") return "excluded";
  return "potential";
}

// One snapshot per command or batch. Never reuse another request's flags
// or make cancellation decisions from stale configuration after a failed read.
export async function loadStageFinance(executor: Pick<typeof db, "select"> = db, key?: string) {
  const rows = await executor.select({
    key: pipelineStagesTable.key,
    variant: pipelineStagesTable.variant,
    commission: pipelineStagesTable.commissionFinanceStatus,
    serviceFee: pipelineStagesTable.serviceFeeFinanceStatus,
    cancelSiblings: pipelineStagesTable.autoCancelSiblingsOnWon,
  }).from(pipelineStagesTable).where(and(
    eq(pipelineStagesTable.entityType, "application"),
    key === undefined ? undefined : eq(pipelineStagesTable.key, key),
  ));
  const byKey = new Map(rows.map(row => [row.key, row]));
  return (stage: string) => {
    const row = byKey.get(stage);
    return {
      commission: status(row?.commission, row?.variant),
      serviceFee: status(row?.serviceFee, row?.variant),
      cancelSiblings: row?.cancelSiblings === true,
    };
  };
}

export async function getCommissionFinanceStatus(stage: string) {
  return (await loadStageFinance(db, stage))(stage).commission;
}

export async function getServiceFeeFinanceStatus(stage: string) {
  return (await loadStageFinance(db, stage))(stage).serviceFee;
}

export async function shouldAutoCancelSiblings(stage: string) {
  return (await loadStageFinance(db, stage))(stage).cancelSiblings;
}

export async function shouldHaveCommission(stage: string): Promise<boolean> {
  const status = await getCommissionFinanceStatus(stage);
  return status !== "excluded";
}

export async function shouldHaveServiceFee(stage: string): Promise<boolean> {
  const status = await getServiceFeeFinanceStatus(stage);
  return status !== "excluded";
}
