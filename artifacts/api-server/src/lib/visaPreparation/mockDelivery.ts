import { visaStageBindingKey } from "@workspace/api-zod";
import type {
  VisaCatalog,
  VisaMockInvitation,
  VisaWorkflowState,
} from "@workspace/api-zod";
import { currentVisaRules } from "./workflow";

/** Test transport only. No address, phone number, raw document, provider SDK or
 * real queue is accepted. A receipt is never authority to access the portal. */
export function visaInvitationDecision(
  state: VisaWorkflowState,
  catalog: VisaCatalog,
  invitation: VisaMockInvitation,
  now: string,
): "ready" | "wait" | string {
  if (invitation.status !== "recorded") return "already_processed";
  const item = state.cases[invitation.applicationCode];
  if (!item?.active) return "access_revoked";
  const rule = state.rules.find(
    (row) =>
      row.enabled &&
      visaStageBindingKey(row) === visaStageBindingKey(invitation),
  );
  if (
    !rule ||
    invitation.configRevision !== state.configRevision ||
    !rule.channels.some(
      (row) =>
        row.channel === invitation.channel &&
        row.senderId === invitation.senderId &&
        row.templateId === invitation.templateId,
    )
  )
    return "config_changed";
  if (
    visaStageBindingKey({
      ...item.application.trigger,
      stageKey: item.application.stageKey,
    }) !== visaStageBindingKey(invitation)
  )
    return "stage_changed";
  if (
    invitation.recipient !==
    (item.application.agentActorId === null ? "student" : "agent")
  )
    return "recipient_changed";
  try {
    currentVisaRules(catalog, item, now.slice(0, 10));
  } catch {
    return "source_changed";
  }
  const contact =
    item.application.contacts[invitation.recipient][invitation.channel];
  if (!contact.verified || !contact.permission || contact.suppressed)
    return "recipient_not_permitted";
  if (contact.quietUntil) {
    const quiet = Date.parse(contact.quietUntil);
    if (!Number.isFinite(quiet)) return "invalid_contact_policy";
    if (quiet > Date.parse(now)) return "wait";
  }
  return "ready";
}
export function recordVisaMockDelivery(
  invitation: VisaMockInvitation,
  decision: string,
  now: string,
) {
  if (invitation.status !== "recorded") return false;
  if (decision === "wait") return false;
  if (decision !== "ready") {
    invitation.status = "cancelled";
    invitation.reason = decision;
    return true;
  }
  invitation.status = "delivered_mock";
  invitation.deliveredAt = now;
  invitation.portalPath =
    invitation.recipient === "agent"
      ? "/agent/visa-preparation"
      : "/student/visa-preparation";
  return true;
}
