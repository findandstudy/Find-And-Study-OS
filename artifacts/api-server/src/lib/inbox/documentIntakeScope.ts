import { createHash } from "node:crypto";
import type { Request } from "express";
import { and, eq, isNull } from "drizzle-orm";
import {
  channelAccountsTable, conversationsTable, db, externalContactsTable, integrationsTable, leadsTable,
  messagesTable, studentsTable, usersTable,
} from "@workspace/db";
import { lockDocumentSubjects } from "../documentWriteScope";
import { isAdminRole, isStaffRole } from "../roles";
import { isAgentSourcedAndBlockedForStaff } from "../rbac/agentSourceScope";
import { lockWriteActor, WriteAuthorityChanged } from "../writeAuthority";
import { workConversationState } from "../workPipelineInbox";
import { WorkError } from "../workPipelines";
import { currentAgencyBranches, visibleMatch } from "./matchScope";
import { canManageZernioSandbox, sandboxInboxSetupId } from "./zernioSandboxInbox";
import { parseStoredZernioSandboxConfig, ZERNIO_SANDBOX_KEY, ZERNIO_SANDBOX_STAGING_ORIGIN } from "./zernioWhatsAppSandbox";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Destination = { conversationId: number; ownerType: "lead" | "student"; ownerId: number };
type Message = typeof messagesTable.$inferSelect;

function sourceIdentity(message: Message) {
  return JSON.stringify([message.id, message.conversationId, message.channel, message.externalMessageId,
    message.direction, message.metadata]);
}

async function lockThread(tx: Tx, req: Request, conversationId: number, save: boolean, message?: Message) {
  const actor = req.user!;
  if (!actor || !isStaffRole(actor.role)) throw new WriteAuthorityChanged();
  const grants = await lockWriteActor(tx, req, save ? ["documents.upload"] : []);
  const [thread] = await tx.select().from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId)).for("share");
  if (!thread?.externalContactId || thread.channel === "internal" || (save && thread.isArchived))
    throw new WriteAuthorityChanged();
  const [contact] = await tx.select().from(externalContactsTable)
    .where(eq(externalContactsTable.id, thread.externalContactId)).for("share");
  if (!contact || (save && (contact.isBlocked || contact.agentId)) || contact.channel !== thread.channel)
    throw new WriteAuthorityChanged();

  const setupId = sandboxInboxSetupId(thread.metadata);
  if ((thread.metadata as {sandboxSetupId?:unknown} | null)?.sandboxSetupId != null || contact.externalId.startsWith("zernio-sandbox:") || sandboxInboxSetupId(contact.metadata)) {
    if (!setupId || !canManageZernioSandbox(req) || (save && req.get("origin") !== ZERNIO_SANDBOX_STAGING_ORIGIN) ||
        thread.channel !== "whatsapp" || thread.externalThreadId !== "zernio-sandbox:" + setupId ||
        contact.externalId !== thread.externalThreadId || sandboxInboxSetupId(contact.metadata) !== setupId)
      throw new WriteAuthorityChanged();
    const [row] = await tx.select({ config: integrationsTable.config }).from(integrationsTable)
      .where(eq(integrationsTable.key, ZERNIO_SANDBOX_KEY)).for("share");
    if (parseStoredZernioSandboxConfig(row?.config)?.setupId !== setupId) throw new WriteAuthorityChanged();
  }
  if (thread.channelAccountId) {
    const [account] = await tx.select({ id: channelAccountsTable.id }).from(channelAccountsTable)
      .where(and(eq(channelAccountsTable.id, thread.channelAccountId), eq(channelAccountsTable.channel, thread.channel),
        eq(channelAccountsTable.isActive, true), eq(channelAccountsTable.status, "active"))).for("share");
    if (!account) throw new WriteAuthorityChanged();
  }
  const [lead] = contact.leadId ? await tx.select({ id: leadsTable.id, branchId: leadsTable.branchId,
    assignedToId: leadsTable.assignedToId, agentId: leadsTable.agentId, firstName: leadsTable.firstName,
    lastName: leadsTable.lastName, converted: leadsTable.convertedStudentId,
  }).from(leadsTable).where(and(eq(leadsTable.id, contact.leadId), isNull(leadsTable.deletedAt))).for("share") : [];
  const studentId = contact.studentId ?? lead?.converted;
  const [student] = studentId ? await tx.select({ id: studentsTable.id, branchId: studentsTable.branchId,
    assignedToId: studentsTable.assignedToId, agentId: studentsTable.agentId, firstName: studentsTable.firstName,
    lastName: studentsTable.lastName, origin: studentsTable.originLeadId,
  }).from(studentsTable).where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt))).for(save ? "update" : "share") : [];
  if ((contact.leadId && !lead) || (studentId && !student) || (lead && student && (
      lead.branchId !== student.branchId || lead.agentId !== student.agentId ||
      (lead.converted != null && lead.converted !== student.id) ||
      (student.origin != null && student.origin !== lead.id) ||
      (lead.converted !== student.id && student.origin !== lead.id)))) throw new WriteAuthorityChanged();
  const assigned = student?.assignedToId ?? lead?.assignedToId ?? thread.assignedToId;
  if (!isAdminRole(actor.role) && assigned !== actor.id) throw new WriteAuthorityChanged();
  await workConversationState(actor, conversationId).catch(error => {
    if (error instanceof WorkError && [403, 404].includes(error.status)) throw new WriteAuthorityChanged();
    throw error;
  });
  if (message) {
    const [live] = await tx.select().from(messagesTable).where(and(eq(messagesTable.id, message.id),
      eq(messagesTable.channel, thread.channel), eq(messagesTable.conversationId, conversationId))).for("share");
    if (!live || !["inbound", "outbound"].includes(live.direction) || ["failed", "draft", "pending"].includes(live.status)
        || sourceIdentity(live) !== sourceIdentity(message)) throw new WriteAuthorityChanged();
  }
  return { thread, contact, assigned, student, lead, grants, setupId };
}

async function checkSubject(tx: Tx, req: Request, grants: Set<string>,
  owner: { branchId: number | null; assignedToId: number | null; agentId: number | null }) {
  if (!owner.branchId || isAgentSourcedAndBlockedForStaff(req.user!, owner.agentId)) throw new WriteAuthorityChanged();
  if (owner.agentId && !(await currentAgencyBranches(tx, owner.agentId)).includes(owner.branchId))
    throw new WriteAuthorityChanged();
  await lockDocumentSubjects(tx, req, grants, [{ ...owner, userId: null }], true);
}

// The inbox and the document destination each need their own authorization.
// Run before a private read and again in the transaction that stores the file.
// An upload grant does not imply access to a student's entire profile.
export async function lockInboxDocument(tx: Tx, req: Request, destination: Destination,
  expected?: string, message?: Message) {
  const { conversationId, ownerType, ownerId } = destination;
  const { thread, contact, assigned, student, lead, grants, setupId } =
    await lockThread(tx, req, conversationId, true, message);
  const owner = ownerType === "lead" ? lead : student;
  if (!owner?.branchId || owner.id !== ownerId) throw new WriteAuthorityChanged();
  await checkSubject(tx, req, grants, owner);
  const key = JSON.stringify([conversationId, thread.channel, thread.channelAccountId, thread.externalThreadId,
    thread.communicationPipelineId, contact.id, contact.leadId, contact.studentId, lead?.converted, student?.origin,
    ownerType, ownerId, owner.agentId, owner.branchId, assigned, setupId]);
  if (expected !== undefined && key !== expected) throw new WriteAuthorityChanged();
  return { key, owner, setupId, canView: grants.has("documents.view"),
    canDownload: grants.has("documents.view") && grants.has("documents.download") };
}

// The provider media and PDF preview endpoints use message IDs, including
// when a thumbnail is already cached. Check the live thread before any read.
export async function inboxMediaSnapshot(req: Request, messageId: number, forExtraction = false) {
  return db.transaction(async tx => {
    const [message] = await tx.select().from(messagesTable).where(eq(messagesTable.id, messageId));
    if (!message) return null;
    const actor = req.user!;
    const { thread, contact, grants, assigned, student, lead, setupId } =
      await lockThread(tx, req, message.conversationId, false, message);
    if (forExtraction && (thread.isArchived || contact.isBlocked || !grants.has("documents.upload") ||
        (setupId && req.get("origin") !== ZERNIO_SANDBOX_STAGING_ORIGIN))) throw new WriteAuthorityChanged();
    if (contact.agentId && !await visibleMatch(tx, actor, grants, { type: "agent", id: contact.agentId }))
      throw new WriteAuthorityChanged();
    const subject = student ?? lead;
    if (subject) await checkSubject(tx, req, grants, subject);
    else if (assigned && assigned !== actor.id && actor.role !== "super_admin") {
      const [staff] = await tx.select({ branchId: usersTable.branchId }).from(usersTable)
        .where(and(eq(usersTable.id, assigned), isNull(usersTable.deletedAt), eq(usersTable.isActive, true))).for("share");
      if (!staff?.branchId || staff.branchId !== actor.branchId)
        throw new WriteAuthorityChanged();
    }
    const revision = createHash("sha256").update(JSON.stringify([sourceIdentity(message), thread.id,
      thread.externalThreadId, thread.channelAccountId, thread.communicationPipelineId, assigned, contact.id, lead?.id, student?.id, contact.agentId, setupId])).digest("hex");
    return { metadata: message.metadata, conversationMetadata: thread.metadata, revision,
      savedCopyStudentId: !setupId && grants.has("documents.view") && grants.has("documents.download") ? student?.id ?? null : null,
      conversationId: thread.id, channel: thread.channel, channelAccountId: thread.channelAccountId,
      communicationPipelineId: thread.communicationPipelineId };
  }).catch(error => {
    if (error instanceof WriteAuthorityChanged) return null;
    throw error;
  });
}
