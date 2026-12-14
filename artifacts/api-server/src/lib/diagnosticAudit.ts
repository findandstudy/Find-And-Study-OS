import { isIP } from "node:net";

// Legacy trace events are projections. They are not business receipts and
// must never serialize a form, arbitrary nested values or provider responses.
const numeric = [
  "from", "to", "branchId", "applicationBranchId", "tenantAgentId", "assignedToId",
  "assignedStaffId", "studentAssignedToId", "leadAssignedToId", "applicationAssignedToId",
  "agentId", "studentId", "leadId", "applicationId", "templateId", "conversationId",
  "channelAccountId", "externalContactId", "createdStudentId", "createdApplicationId",
  "docId", "documentId", "universityId", "workerJobId", "sourceId", "messageId",
  "revision", "version", "count", "total", "rows", "recipientCount", "inserted", "created",
  "updated", "skipped", "failed", "processed", "errors", "queued", "applied", "applications",
  "universities", "attempts", "succeeded", "rejected",
];
const flags = [
  "blocked", "confirmed", "dispatched", "invitationDispatched", "emailSent", "resent",
  "resentPublic", "initial", "isActive", "enabled", "replay", "success", "ok", "sent",
  "ready", "supported", "dryRun", "force", "allowed", "verified",
];
const codes = [
  "reason", "targetRole", "attemptedAction", "channel", "delivery", "mode", "via", "status",
  "decision", "finalPhase", "provider", "type", "locale", "adapterKey",
];
const idLists = ["targets", "requested", "canceled", "retried", "ids"];
const fieldName = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const auditEvent = /^[a-zA-Z][a-zA-Z0-9._:-]{0,119}$/;
function valueOf(source: unknown, name: string): unknown {
  return source && typeof source === "object" ? Object.getOwnPropertyDescriptor(source, name)?.value : undefined;
}

export function diagnosticAuditFields(action: string, resource: string, changes?: object | null, ip?: string | null) {
  const identity = {
    action: auditEvent.test(action) ? action : "invalid_event",
    resource: auditEvent.test(resource) ? resource : "unknown",
    ipAddress: ip && isIP(ip) ? ip : null,
  };
  if (!changes) return { ...identity, changes: null };
  const safe: Record<string, unknown> = {};
  try {
    for (const key of numeric) {
      const v = valueOf(changes, key);
      if (v === null || Number.isSafeInteger(v)) safe[key] = v;
    }
    for (const key of flags) {
      const v = valueOf(changes, key);
      if (typeof v === "boolean") safe[key] = v;
    }
    for (const key of codes) {
      const v = valueOf(changes, key);
      if (typeof v === "string" && fieldName.test(v)) safe[key] = v;
    }
    for (const key of idLists) {
      const list = valueOf(changes, key);
      if (!Array.isArray(list)) continue;
      const ids: number[] = [];
      for (let i = 0; i < Math.min(list.length, 200); i++) {
        const id = valueOf(list, String(i));
        if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) ids.push(id);
      }
      safe[key] = ids;
      if (list.length > 200) safe[key + "Count"] = list.length;
    }
    if (action === "portal_application_preflight" || action === "portal_draft_preflight") {
      // The missing-documents view consumes these codes. Omit entered values,
      // OCR text, free-form incompatibility reasons and integration warnings.
      for (const key of ["missingFields", "autoFilledFields", "missingDocuments", "incompatibleFields"]) {
        const list = valueOf(changes, key);
        if (!Array.isArray(list)) continue;
        const fields: Array<string | {field: string}> = [];
        for (let i = 0; i < Math.min(list.length, 128); i++) {
          const entry = valueOf(list, String(i));
          const name = key === "incompatibleFields" ? valueOf(entry, "field") : entry;
          if (typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9_ .-]{0,79}$/.test(name)) continue;
          fields.push(key === "incompatibleFields" ? {field:name} : name);
        }
        safe[key] = fields;
      }
    }
    if (action === "agent_profile_field_changed" && valueOf(changes,"phone") !== undefined)
      safe.phoneChanged = true;
    if (action === "profile_immutable_field_change_denied") {
      const attempted = valueOf(changes, "attempted");
      if (Array.isArray(attempted)) safe.attempted = ["email", "firstName", "lastName"].filter(field =>
        [0,1,2].some(i => valueOf(attempted,String(i)) === field));
    }
    return { ...identity, changes: JSON.stringify(safe) };
  } catch {
    // Diagnostic data must not run a custom toJSON or prevent the event itself.
    return { ...identity, changes: null };
  }
}
