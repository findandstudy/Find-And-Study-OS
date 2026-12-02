import { emailDeliveryAllowed, isEmailMailbox } from "./emailDeliveryPolicy";
export type SignedContractRolloutRow = { id: number; signerEmail: string; signedAt: Date; deliveryRequestedAt?: Date | null };
/** Unset retains existing behavior; explicit rollout configuration fails closed. */
export function signedContractRollout(row: SignedContractRolloutRow, env: NodeJS.ProcessEnv = process.env): "off" | "prepare" | "send" {
  const mode = env.SIGNED_CONTRACT_DELIVERY_MODE;
  if (mode === undefined) return "send";
  if (mode === "off" || !["prepare", "send"].includes(mode)) return "off";
  if (mode === "prepare") return "prepare";
  if (env.NODE_ENV !== "production" || !emailDeliveryAllowed(env) || env.SIGNED_CONTRACT_SMTP_ENABLED !== "true" || !isEmailMailbox(row.signerEmail)) return "off";
  if (env.SIGNED_CONTRACT_SMTP_SCOPE === "canary") {
    const id = env.SIGNED_CONTRACT_SMTP_CANARY_CONTRACT_ID ?? "", recipient = env.SIGNED_CONTRACT_SMTP_CANARY_RECIPIENT ?? "";
    return /^[1-9]\d{0,9}$/.test(id) && Number(id) <= 2147483647 && row.id === Number(id)
      && isEmailMailbox(recipient) && recipient.toLowerCase() === row.signerEmail.trim().toLowerCase() ? "send" : "off";
  }
  if (env.SIGNED_CONTRACT_SMTP_SCOPE === "future") {
    const value = env.SIGNED_CONTRACT_SMTP_FUTURE_FROM ?? "";
    const cutoff = /^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? Date.parse(value) : NaN;
    return Number.isFinite(cutoff) && new Date(cutoff).toISOString() === value
      && row.signedAt instanceof Date && Number.isFinite(row.signedAt.getTime()) && row.signedAt.getTime() >= cutoff
      && row.deliveryRequestedAt instanceof Date && Number.isFinite(row.deliveryRequestedAt.getTime()) && row.deliveryRequestedAt.getTime() >= cutoff ? "send" : "off";
  }
  return "off";
}
export function contractIdFromQueueKey(key: string | null | undefined): number | null {
  const match = /^signed-contract:([1-9]\d*):signer:v1$/.exec(key ?? "");
  return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : null;
}
