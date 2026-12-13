import Anthropic from "@anthropic-ai/sdk";
import { db, integrationsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { decryptConfig, isEncrypted } from "./encryption";

export type DocumentAiConnection = {
  client: Anthropic;
  model?: string;
  resolvedConnectionKey: string;
  usedFallback: boolean;
};

export function isAnthropicConnectionKey(value: string): boolean {
  return value === "claude" || /^(?:claude|anthropic):[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
}

function normalizeConnectionKey(value: string): string {
  const key = value.trim().toLowerCase();
  if (!isAnthropicConnectionKey(key)) throw new Error("Invalid Anthropic connection key");
  return key;
}

async function loadExactConnection(connectionKey: string): Promise<Omit<DocumentAiConnection, "usedFallback">> {
  const key = normalizeConnectionKey(connectionKey);
  // Resolve the current credential on every job. An integration can be
  // disabled or rotated on a different API or worker process.
  const [integration] = await db
    .select({ category: integrationsTable.category, isEnabled: integrationsTable.isEnabled, config: integrationsTable.config })
    .from(integrationsTable)
    .where(eq(integrationsTable.key, key));

  let apiKey: string | undefined;
  let model: string | undefined;
  if (integration?.isEnabled && integration.category === "ai") {
    const config = decryptConfig((integration.config as Record<string, unknown>) || {});
    apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : undefined;
    model = typeof config.model === "string" ? config.model.trim() || undefined : undefined;
  } else if (!integration && key === "claude") {
    apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  }

  if (!integration && key !== "claude") throw new MissingConnection();
  if (!apiKey || isEncrypted(apiKey)) throw new Error(`Anthropic connection '${key}' is unavailable or disabled`);

  return {
    client: new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 }),
    model,
    resolvedConnectionKey: key,
  };
}

class MissingConnection extends Error {
  constructor() { super("The requested AI connection is not configured"); }
}

export async function getDocumentAiConnection(
  requestedConnectionKey: string,
  options: { fallbackToDefault?: boolean } = {},
): Promise<DocumentAiConnection> {
  const requestedKey = normalizeConnectionKey(requestedConnectionKey || "claude");
  try {
    return { ...(await loadExactConnection(requestedKey)), usedFallback: false };
  } catch (error) {
    // An explicit opt-in only covers an absent named configuration.
    // Never switch credentials after a disable, decryption error or DB error.
    if (!(error instanceof MissingConnection) || options.fallbackToDefault !== true) throw error;
    return { ...(await loadExactConnection("claude")), usedFallback: true };
  }
}
