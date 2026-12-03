export class EmbedAutomationSelectionError extends Error {}

export function normalizeOptionalPositiveId(value: unknown, field: string): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "boolean" || (typeof value !== "string" && typeof value !== "number")) {
    throw new EmbedAutomationSelectionError(`Invalid ${field}`);
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new EmbedAutomationSelectionError(`Invalid ${field}`);
  return id;
}

export function resolveWidgetActive(value: unknown, fallback = true): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new EmbedAutomationSelectionError("isActive must be a boolean");
  return value;
}

export interface EmbedAutomationRepository {
  bot(id: number): Promise<{ id: number; isActive: boolean } | undefined>;
  pipeline(id: number): Promise<{ id: number; aiBotId: number | null; isActive: boolean } | undefined>;
}

/** Inactive widgets may retain inactive definitions; publication always revalidates availability. */
export async function resolveEmbedAutomationSelection(
  rawAiBotId: unknown,
  rawPipelineId: unknown,
  fallback: { aiBotId: number | null; communicationPipelineId: number | null },
  isActive: boolean,
  repository: EmbedAutomationRepository,
): Promise<{ aiBotId: number | null; communicationPipelineId: number | null }> {
  let aiBotId = rawAiBotId === undefined ? fallback.aiBotId : normalizeOptionalPositiveId(rawAiBotId, "AI bot");
  const communicationPipelineId = rawPipelineId === undefined
    ? fallback.communicationPipelineId : normalizeOptionalPositiveId(rawPipelineId, "communication pipeline");
  const pipeline = communicationPipelineId == null ? undefined : await repository.pipeline(communicationPipelineId);
  if (communicationPipelineId != null && (!pipeline || (isActive && !pipeline.isActive))) {
    throw new EmbedAutomationSelectionError("Active communication pipeline not found");
  }
  if (pipeline) {
    if (pipeline.aiBotId == null) throw new EmbedAutomationSelectionError("Communication pipeline has no AI bot");
    if (aiBotId == null) aiBotId = pipeline.aiBotId;
  }
  if (aiBotId != null) {
    const bot = await repository.bot(aiBotId);
    if (!bot || (isActive && !bot.isActive)) throw new EmbedAutomationSelectionError("Active AI bot not found");
  }
  if (pipeline && pipeline.aiBotId !== aiBotId) {
    throw new EmbedAutomationSelectionError("Communication pipeline belongs to a different AI bot");
  }
  return { aiBotId, communicationPipelineId };
}
