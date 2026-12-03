/** Keep a migrated pipeline binding when editing other settings of the same bot. */
export function preserveEmbedPipeline(
  current: { aiBotId?: number | null; communicationPipelineId?: number | null } | null | undefined,
  selectedBotId: number | null,
): number | null {
  return selectedBotId != null && current?.aiBotId === selectedBotId
    ? current.communicationPipelineId ?? null : null;
}
