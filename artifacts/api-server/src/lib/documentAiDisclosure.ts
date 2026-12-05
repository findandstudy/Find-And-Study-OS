import { createHash } from "node:crypto";
import type { documentAiPlan } from "./documentAiPolicy";

type Plan = ReturnType<typeof documentAiPlan>;
/** Public metadata contains no connection IDs, prompts, credentials or approval actors. */
export function documentAiDisclosure(plan: Plan, context: string) {
  if (!context || context.length > 4096) throw new Error("AI_PROVIDER_CONSENT_REQUIRED");
  return {
    hash: createHash("sha256").update(JSON.stringify(["document-disclosure-v1", plan.hash, context])).digest("hex"),
    providers: plan.targets.map(({ provider, model }) => ({ provider, model })),
  };
}

/** Legacy requests remain primary-only. A disclosed plan requires explicit, context-bound consent. */
export function documentAiDisclosureConsent(plan: Plan, context: string, body: { providerPolicyHash?: unknown; providerConsent?: unknown }): string | undefined {
  if (body.providerPolicyHash === undefined && body.providerConsent === undefined) return undefined;
  if (body.providerConsent !== true || typeof body.providerPolicyHash !== "string" || !/^[a-f0-9]{64}$/.test(body.providerPolicyHash)) {
    throw new Error("AI_PROVIDER_CONSENT_REQUIRED");
  }
  if (body.providerPolicyHash !== documentAiDisclosure(plan, context).hash) throw new Error("AI_PROVIDER_POLICY_REFRESH_REQUIRED");
  return plan.hash;
}

export function documentAiConsentError(error: unknown): string | undefined {
  return error instanceof Error && ["AI_PROVIDER_CONSENT_REQUIRED", "AI_PROVIDER_POLICY_REFRESH_REQUIRED"].includes(error.message) ? error.message : undefined;
}
