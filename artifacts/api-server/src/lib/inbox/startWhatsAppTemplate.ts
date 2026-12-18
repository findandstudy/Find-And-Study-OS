import {
  applicationsTable,
  channelAccountsTable,
  conversationsTable,
  db,
  externalContactsTable,
  leadsTable,
  messagesTable,
  messageTemplatesTable,
  studentsTable,
} from "@workspace/db";
import { ADMIN_ROLES, isAgentRole } from "@workspace/roles";
import { and, desc, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import type { AuthUser } from "../auth";
import { logAudit } from "../auth";
import { getAgentVisibleIds } from "../agentVisibility";
import { isInBranchScope } from "../branchScope";
import { isAgentSourcedAndBlockedForStaff } from "../rbac/agentSourceScope";
import { inboxBus } from "./eventBus";
import { toE164 } from "./phone";
import { resolveApplicationMessageTarget } from "./quickContactTarget";
import { directLine, proveDirect, dispatchDirect } from "./directLine";
import { sendZernioTemplate } from "./zernioSend";
import {
  resolveApprovedZernioTemplate,
  resolveZernioWhatsAppAccount,
} from "./zernioTemplates";
import {
  loadEntityTemplateVariableContext,
  type MessageTemplateEntityType,
} from "./templateVariableContext";
import {
  canonicalMessageTemplateVariable,
  extractNamedMessageTemplateVariables,
  resolveNamedMessageTemplateVariables,
  type MessageTemplateVariableContext,
} from "./templateVariables";
import { syncConversationOwner } from "./assignmentSync";
import type { NoticeContact } from "../notifications/pipelineNoticeContext";
import { blockedCampaignPhones, CrmCampaignError, loadCrmCampaignAudience, type CrmCampaignEntityType } from "./crmCampaignAudience";

export class WhatsAppTemplateSendError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly detail?: string,
    public readonly conversationId?: number,
    public readonly messageId?: number,
  ) {
    super(detail || code);
    this.name = "WhatsAppTemplateSendError";
  }
}

export interface WhatsAppTemplateSendResult {
  conversationId: number;
  alreadyExists: boolean;
  messageId: number;
  channelAccountId: number;
  renderedContent: string;
  externalMessageId: string | null;
  providerBroadcastId: string | null;
  variables: Record<string, string>;
}

interface EntityTarget {
  entityType: MessageTemplateEntityType;
  entityId: number;
  agentId: number | null | undefined;
  phoneE164: string;
  displayName: string;
  resolvedStudentId: number | null;
  contactCondition: SQL;
}

export interface WhatsAppEntitySnapshot {
  entityType: MessageTemplateEntityType;
  entityId: number;
  agentId: number | null | undefined;
  phoneE164: string;
  displayName: string;
  resolvedStudentId: number | null;
}

interface EntityWhatsAppTarget {
  id: number;
  externalAccountId: string;
  displayName: string;
  isDefault: boolean;
  conversationId: number | null;
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function assertEntityAccess(actor: AuthUser, agentId: number | null | undefined): Promise<void> {
  if ((ADMIN_ROLES as readonly string[]).includes(actor.role)) return;
  if (isAgentRole(actor.role)) {
    const visibleAgentIds = await getAgentVisibleIds(actor.id, actor.role);
    if (agentId == null || !visibleAgentIds.includes(agentId)) {
      throw new WhatsAppTemplateSendError(404, "entity_not_found");
    }
    return;
  }
  if (isAgentSourcedAndBlockedForStaff(actor, agentId)) {
    throw new WhatsAppTemplateSendError(404, "entity_not_found");
  }
}

async function loadEntityTarget(
  actor: AuthUser,
  entityType: MessageTemplateEntityType,
  entityId: number,
  requireBranchScope = false,
): Promise<EntityTarget> {
  const checkBranch = async (branchId: number | null) => {
    if (requireBranchScope && !await isInBranchScope(actor.id, actor.role, branchId)) {
      throw new WhatsAppTemplateSendError(404, "entity_not_found");
    }
  };
  if (entityType === "lead") {
    const [row] = await db
      .select({
        agentId: leadsTable.agentId,
        branchId: leadsTable.branchId,
        phoneE164: leadsTable.phoneE164,
        phone: leadsTable.phone,
        firstName: leadsTable.firstName,
        lastName: leadsTable.lastName,
      })
      .from(leadsTable)
      .where(and(eq(leadsTable.id, entityId), isNull(leadsTable.deletedAt)))
      .limit(1);
    if (!row) throw new WhatsAppTemplateSendError(404, "entity_not_found");
    await assertEntityAccess(actor, row.agentId);
    await checkBranch(row.branchId);
    const phoneE164 = toE164(cleanText(row.phoneE164) || cleanText(row.phone));
    if (!phoneE164) {
      throw new WhatsAppTemplateSendError(422, "no_phone", "Entity has no valid E.164 phone number");
    }
    return {
      entityType,
      entityId,
      agentId: row.agentId,
      phoneE164,
      displayName: `${row.firstName || ""} ${row.lastName || ""}`.trim(),
      resolvedStudentId: null,
      contactCondition: eq(externalContactsTable.leadId, entityId),
    };
  }

  if (entityType === "student") {
    const [row] = await db
      .select({
        agentId: studentsTable.agentId,
        branchId: studentsTable.branchId,
        phoneE164: studentsTable.phoneE164,
        phone: studentsTable.phone,
        firstName: studentsTable.firstName,
        lastName: studentsTable.lastName,
      })
      .from(studentsTable)
      .where(and(eq(studentsTable.id, entityId), isNull(studentsTable.deletedAt)))
      .limit(1);
    if (!row) throw new WhatsAppTemplateSendError(404, "entity_not_found");
    await assertEntityAccess(actor, row.agentId);
    await checkBranch(row.branchId);
    const phoneE164 = toE164(cleanText(row.phoneE164) || cleanText(row.phone));
    if (!phoneE164) {
      throw new WhatsAppTemplateSendError(422, "no_phone", "Entity has no valid E.164 phone number");
    }
    return {
      entityType,
      entityId,
      agentId: row.agentId,
      phoneE164,
      displayName: `${row.firstName || ""} ${row.lastName || ""}`.trim(),
      resolvedStudentId: entityId,
      contactCondition: eq(externalContactsTable.studentId, entityId),
    };
  }

  const [application] = await db
    .select({ studentId: applicationsTable.studentId, agentId: applicationsTable.agentId, branchId: applicationsTable.branchId })
    .from(applicationsTable)
    .where(and(eq(applicationsTable.id, entityId), isNull(applicationsTable.deletedAt)))
    .limit(1);
  if (!application?.studentId) throw new WhatsAppTemplateSendError(404, "entity_not_found");

  const [student] = await db
    .select({
      agentId: studentsTable.agentId,
      branchId: studentsTable.branchId,
      phoneE164: studentsTable.phoneE164,
      phone: studentsTable.phone,
      firstName: studentsTable.firstName,
      lastName: studentsTable.lastName,
    })
    .from(studentsTable)
    .where(and(eq(studentsTable.id, application.studentId), isNull(studentsTable.deletedAt)))
    .limit(1);
  const target = resolveApplicationMessageTarget(application, student);
  if (!target) throw new WhatsAppTemplateSendError(404, "entity_not_found");
  await assertEntityAccess(actor, target.agentId);
  if (requireBranchScope && !student) throw new WhatsAppTemplateSendError(404, "entity_not_found");
  await checkBranch(application.branchId);
  if (student) await checkBranch(student.branchId);
  if (!target.phoneE164 || !toE164(target.phoneE164)) {
    throw new WhatsAppTemplateSendError(422, "no_phone", "Entity has no valid E.164 phone number");
  }
  return {
    entityType,
    entityId,
    agentId: target.agentId,
    phoneE164: toE164(target.phoneE164)!,
    displayName: target.displayName,
    resolvedStudentId: target.studentId,
    contactCondition: eq(externalContactsTable.studentId, target.studentId),
  };
}

/**
 * Resolve and authorize a CRM recipient without selecting a provider account
 * or sending anything. Campaign creation uses this to freeze the intended
 * audience before a background worker begins delivery.
 */
export async function loadWhatsAppEntitySnapshot(
  actor: AuthUser,
  entityType: MessageTemplateEntityType,
  entityId: number,
  requireBranchScope = false,
): Promise<WhatsAppEntitySnapshot> {
  const target = await loadEntityTarget(actor, entityType, entityId, requireBranchScope);
  return {
    entityType: target.entityType,
    entityId: target.entityId,
    agentId: target.agentId,
    phoneE164: target.phoneE164,
    displayName: target.displayName,
    resolvedStudentId: target.resolvedStudentId,
  };
}

async function resolveEntityWhatsAppTarget(contactCondition: SQL, channelAccountId?: number): Promise<EntityWhatsAppTarget | null> {
  if (channelAccountId) {
    const [selected] = await db
      .select({
        id: channelAccountsTable.id,
        externalAccountId: channelAccountsTable.externalAccountId,
        displayName: channelAccountsTable.displayName,
        isDefault: channelAccountsTable.isDefault,
      })
      .from(channelAccountsTable)
      .where(and(
        eq(channelAccountsTable.id, channelAccountId),
        eq(channelAccountsTable.channel, "whatsapp"),
        eq(channelAccountsTable.provider, "zernio"),
        eq(channelAccountsTable.isActive, true),
      ))
      .limit(1);
    if (!selected?.externalAccountId) return null;

    const contacts = await db
      .select({ id: externalContactsTable.id })
      .from(externalContactsTable)
      .where(and(eq(externalContactsTable.channel, "whatsapp"), contactCondition));
    const contactIds = contacts.map((contact) => contact.id);
    const [conversation] = contactIds.length > 0
      ? await db.select({ id: conversationsTable.id })
          .from(conversationsTable)
          .where(and(
            inArray(conversationsTable.externalContactId, contactIds),
            eq(conversationsTable.channel, "whatsapp"),
            eq(conversationsTable.channelAccountId, selected.id),
            isNotNull(conversationsTable.externalThreadId),
          ))
          .orderBy(desc(conversationsTable.lastMessageAt))
          .limit(1)
      : [];
    return { ...selected, externalAccountId: selected.externalAccountId, conversationId: conversation?.id ?? null };
  }
  const contacts = await db
    .select({ id: externalContactsTable.id })
    .from(externalContactsTable)
    .where(and(eq(externalContactsTable.channel, "whatsapp"), contactCondition));
  const contactIds = contacts.map((contact) => contact.id);

  if (contactIds.length > 0) {
    const [existing] = await db
      .select({
        conversationId: conversationsTable.id,
        id: channelAccountsTable.id,
        externalAccountId: channelAccountsTable.externalAccountId,
        displayName: channelAccountsTable.displayName,
        isDefault: channelAccountsTable.isDefault,
      })
      .from(conversationsTable)
      .innerJoin(channelAccountsTable, eq(conversationsTable.channelAccountId, channelAccountsTable.id))
      .where(and(
        inArray(conversationsTable.externalContactId, contactIds),
        eq(conversationsTable.channel, "whatsapp"),
        eq(channelAccountsTable.provider, "zernio"),
        eq(channelAccountsTable.isActive, true),
        isNotNull(conversationsTable.externalThreadId),
      ))
      .orderBy(desc(conversationsTable.lastMessageAt))
      .limit(1);
    if (existing?.externalAccountId) {
      return {
        ...existing,
        externalAccountId: existing.externalAccountId,
      };
    }
  }

  const account = await resolveZernioWhatsAppAccount();
  return account ? { ...account, conversationId: null } : null;
}

function orderedTemplateVariableNames(template: {
  content: string;
  variables: unknown;
}): string[] {
  const configured = Array.isArray(template.variables)
    ? template.variables.map(cleanText).filter(Boolean)
    : [];
  return configured.length > 0
    ? configured
    : extractNamedMessageTemplateVariables(template.content || "");
}

function resolveTemplateParameters(params: {
  template: { content: string; variables: unknown };
  context: MessageTemplateVariableContext;
  providerVariableCount: number;
  providedParameters?: string[];
}): { parameters: string[]; renderedContent: string; variables: Record<string, string> } {
  const namedResolution = resolveNamedMessageTemplateVariables(
    params.template.content || "",
    params.context,
  );
  if (namedResolution.missingVariables.length > 0) {
    throw new WhatsAppTemplateSendError(
      422,
      "template_variables_missing",
      `Missing template data: ${namedResolution.missingVariables.join(", ")}`,
    );
  }

  const variableNames = orderedTemplateVariableNames(params.template);
  const variables: Record<string, string> = {};
  let parameters = (params.providedParameters || []).map(cleanText);

  if (params.providedParameters == null) {
    if (variableNames.length !== params.providerVariableCount) {
      throw new WhatsAppTemplateSendError(
        422,
        "template_variables_unmapped",
        `Approved template expects ${params.providerVariableCount} variables but ${variableNames.length} mappings are configured.`,
      );
    }
    parameters = variableNames.map((rawName) => {
      const canonical = canonicalMessageTemplateVariable(rawName);
      const value = canonical ? cleanText(params.context[canonical]) : "";
      if (!canonical || !value) {
        throw new WhatsAppTemplateSendError(
          422,
          "template_variables_missing",
          `Missing template data: ${canonical || rawName}`,
        );
      }
      variables[canonical] = value;
      return value;
    });
  } else {
    variableNames.forEach((rawName, index) => {
      const canonical = canonicalMessageTemplateVariable(rawName);
      if (canonical && parameters[index]) variables[canonical] = parameters[index];
    });
  }

  if (parameters.length !== params.providerVariableCount || parameters.some((value) => !value)) {
    throw new WhatsAppTemplateSendError(
      422,
      "template_variable_count_mismatch",
      `Approved template expects ${params.providerVariableCount} non-empty variables; ${parameters.length} were resolved.`,
    );
  }

  const renderedContent = parameters.reduce(
    (content, value, index) => content.replace(
      new RegExp(`\\{\\{\\s*${index + 1}\\s*\\}\\}`, "g"),
      value,
    ),
    namedResolution.content,
  );
  return { parameters, renderedContent, variables };
}

async function recordOutboundMessage(params: {
  conversationId: number;
  senderId: number;
  renderedContent: string;
  templateName: string;
  ok: boolean;
  externalMessageId?: string | null;
  broadcastId?: string | null;
  error?: string | null;
}): Promise<number> {
  const [message] = await db
    .insert(messagesTable)
    .values({
      conversationId: params.conversationId,
      senderId: params.senderId,
      content: params.renderedContent,
      channel: "whatsapp",
      direction: "outbound",
      status: params.ok ? "sent" : "failed",
      externalMessageId: params.externalMessageId || null,
      failedReason: params.ok ? null : params.error || "send_failed",
      sentAt: params.ok ? new Date() : null,
      metadata: {
        template: params.templateName,
        ...(params.error==="delivery_unconfirmed"?{deliveryUnconfirmed:true}:{}),
        ...(params.broadcastId ? { broadcastId: params.broadcastId } : {}),
      },
    })
    .returning({ id: messagesTable.id });
  return message.id;
}

export async function sendWhatsAppTemplateToEntity(params: {
  actor: AuthUser;
  entityType: MessageTemplateEntityType;
  entityId: number;
  templateId: number;
  /**
   * Campaigns freeze the intended recipient at creation time. Refuse to send
   * when that record now resolves to another phone instead of silently
   * redirecting an already-approved campaign to a different person.
   */
  expectedPhoneE164?: string;
  direct?: boolean;
  /** Force this exact active WhatsApp line for the send. */
  channelAccountId?: number;
  parameters?: string[];
  requestIp?: string;
  beforeSend?: () => Promise<void>;
}): Promise<WhatsAppTemplateSendResult> {
  const target = await loadEntityTarget(params.actor, params.entityType, params.entityId, params.direct);
  const context = await loadEntityTemplateVariableContext(params.entityType, params.entityId);
  return sendResolvedWhatsAppTemplate(params,target,context);
}

/** Manual campaign delivery rechecks the source, phone and approval at the provider boundary. */
export async function sendCrmWhatsAppCampaignRecipient(params: {
  actor: AuthUser;
  entityType: CrmCampaignEntityType;
  entityId: number;
  studentId: number | null;
  expectedPhoneE164: string;
  templateId: number;
  channelAccountId: number;
  direct?: boolean;
  directBinding?: string;
  assertCampaignActive: () => Promise<void>;
}) {
  if (!params.expectedPhoneE164 || !params.channelAccountId) {
    throw new WhatsAppTemplateSendError(409, "campaign_binding_missing");
  }
  const resolve = async () => {
    const [recipient] = await loadCrmCampaignAudience(params.actor, params.entityType, [params.entityId]);
    if (recipient.studentId !== params.studentId || recipient.phone !== params.expectedPhoneE164) {
      throw new WhatsAppTemplateSendError(409, "recipient_phone_changed");
    }
    if ((await blockedCampaignPhones([recipient.phone])).has(recipient.phone)) {
      throw new WhatsAppTemplateSendError(409, "contact_blocked");
    }
    return recipient;
  };

  try {
    const recipient = await resolve();
    const phone = params.expectedPhoneE164;
    const link = params.entityType === "agent"
      ? eq(externalContactsTable.agentId, params.entityId)
      : params.entityType === "lead"
        ? eq(externalContactsTable.leadId, params.entityId)
        : eq(externalContactsTable.studentId, recipient.studentId!);
    const contactCondition = and(link, eq(externalContactsTable.phoneE164, phone))!;
    return await sendResolvedWhatsAppTemplate({
      ...params,
      beforeSend: async () => {
        const current = await resolve();
        if (JSON.stringify(current.variables) !== JSON.stringify(recipient.variables)) {
          throw new WhatsAppTemplateSendError(409, "campaign_recipient_context_changed");
        }
        await params.assertCampaignActive();
      },
    }, {
      entityType: params.entityType,
      entityId: params.entityId,
      agentId: params.entityType === "agent" ? params.entityId : null,
      phoneE164: phone,
      displayName: recipient.displayName,
      resolvedStudentId: recipient.studentId,
      contactCondition,
      contactExternalId: params.entityType === "agent" ? `wa_agent:${params.entityId}:${phone}` : undefined,
    }, recipient.variables);
  } catch (error) {
    if (error instanceof CrmCampaignError) throw new WhatsAppTemplateSendError(error.status, error.code);
    throw error;
  }
}

/** Internal notification adapter. No HTTP route accepts these resolved targets. */
export async function sendPipelineWhatsAppSnapshot(params: {
 actor:AuthUser; noticeId:number; sourceKind?:"work_campaign"; recipientKey:string; phone:string; name:string; templateId:number; channelAccountId:number;
 directBinding?:string; directNotice?:boolean; firstContact?:boolean;
 contact?: NoticeContact | null;
 context:Record<string,string>; beforeSend:()=>Promise<void>;
}) {
 const sourceKind = params.sourceKind ?? "stage_notice";
 const fallbackId = sourceKind + ":" + params.recipientKey;
 const contact = params.contact;
 const phoneMatches = eq(externalContactsTable.phoneE164, params.phone);
 let condition = eq(externalContactsTable.externalId, fallbackId);
 if (contact?.kind === "lead") condition = and(phoneMatches, eq(externalContactsTable.leadId, contact.id))!;
 if (contact?.kind === "student") condition = and(phoneMatches, eq(externalContactsTable.studentId, contact.id))!;
 if (contact?.kind === "agent") condition = and(phoneMatches, eq(externalContactsTable.agentId, contact.id))!;
 if (contact?.kind === "workConversation") {
   const [source] = await db.select({ contactId: conversationsTable.externalContactId })
     .from(conversationsTable)
     .where(and(eq(conversationsTable.id, contact.id), eq(conversationsTable.channelAccountId, params.channelAccountId),
       eq(conversationsTable.channel, "whatsapp"))).limit(1);
   if (!source?.contactId) throw new WhatsAppTemplateSendError(409, "pipeline_contact_scope_changed");
   condition = and(phoneMatches, eq(externalContactsTable.id, source.contactId))!;
 }
 const [linked] = await db.select({ externalId: externalContactsTable.externalId, blocked: externalContactsTable.isBlocked })
   .from(externalContactsTable).where(and(eq(externalContactsTable.channel, "whatsapp"), condition))
   .limit(1);
 if (linked?.blocked) throw new WhatsAppTemplateSendError(409, "contact_blocked");
 if (contact?.kind === "workConversation" && !linked) throw new WhatsAppTemplateSendError(409, "pipeline_contact_scope_changed");
 const first=params.firstContact===true;
 if((params.directNotice && (sourceKind!=="stage_notice" || !contact)) ||
    (first && (!params.directBinding || contact!=null)) ||
    (params.directBinding && (sourceKind!=="work_campaign" || (!first && (contact?.kind!=="workConversation" || !linked)))))
   throw new WhatsAppTemplateSendError(409,"pipeline_contact_scope_changed");
 const externalId = linked?.externalId ?? fallbackId;
 return sendResolvedWhatsAppTemplate({actor:params.actor,entityType:sourceKind,entityId:params.noticeId,templateId:params.templateId,
  direct:!!params.directBinding||!!params.directNotice,directBinding:params.directBinding,
  firstContact:first,
  directConversation:(params.directBinding||params.directNotice) && contact?.kind==="workConversation"?contact.id:undefined,
  channelAccountId:params.channelAccountId,expectedPhoneE164:params.phone,beforeSend:params.beforeSend},
  {entityType:params.directNotice && contact && contact.kind!=="workConversation"?contact.kind:sourceKind,
   entityId:params.directNotice && contact ? contact.id : params.noticeId,agentId:null,phoneE164:params.phone,displayName:params.name,
   resolvedStudentId:contact?.kind === "student" ? contact.id : null,contactExternalId:externalId,
   contactCondition:first?and(phoneMatches,eq(externalContactsTable.externalId,params.phone))!:
     (linked || params.directNotice)?condition:eq(externalContactsTable.externalId,externalId)},params.context);
}
async function sendResolvedWhatsAppTemplate(params:{actor:AuthUser;entityType:string;entityId:number;templateId:number;expectedPhoneE164?:string;
 direct?:boolean;firstContact?:boolean;directBinding?:string;directConversation?:number;channelAccountId?:number;parameters?:string[];requestIp?:string;beforeSend?:()=>Promise<void>},
 target:Omit<EntityTarget,'entityType'>&{entityType:CrmCampaignEntityType|'stage_notice'|'work_campaign';contactExternalId?:string},
 context:Awaited<ReturnType<typeof loadEntityTemplateVariableContext>>):Promise<WhatsAppTemplateSendResult> {
  if (params.expectedPhoneE164 && target.phoneE164 !== params.expectedPhoneE164) {
    throw new WhatsAppTemplateSendError(
      409,
      "recipient_phone_changed",
      "The recipient phone changed after the campaign audience was frozen. Nothing was sent.",
    );
  }
  const [template] = await db
    .select()
    .from(messageTemplatesTable)
    .where(and(
      eq(messageTemplatesTable.id, params.templateId),
      eq(messageTemplatesTable.isActive, true),
    ))
    .limit(1);
  if (!template?.externalTemplateName || !["whatsapp", "all"].includes(template.channel)) {
    throw new WhatsAppTemplateSendError(400, "template_not_available");
  }

  const direct=params.direct===true;
  const line=direct ? await directLine(params.channelAccountId??0) : null;
  if(direct && (!line || isAgentRole(params.actor.role) || (await blockedCampaignPhones([target.phoneE164])).has(target.phoneE164)))
    throw new WhatsAppTemplateSendError(409,"direct_line_or_recipient_unavailable");
  const account = direct ? {...line!.account,conversationId:params.directConversation??null} : await resolveEntityWhatsAppTarget(target.contactCondition, params.channelAccountId);
  if (!account) {
    throw new WhatsAppTemplateSendError(
      409,
      "no_zernio_account",
      "No active WhatsApp line is available for this recipient.",
    );
  }

  const proof=direct ? await proveDirect(account.id,template) : null;
  if(params.directBinding && proof?.ok && proof.binding!==params.directBinding)
    throw new WhatsAppTemplateSendError(409,"campaign_binding_changed");
  const availability = proof ?? await resolveApprovedZernioTemplate({
    externalAccountId: account.externalAccountId,
    templateName: template.externalTemplateName,
    preferredLanguage: template.language,
  });
  if (!availability.ok) {
    if (availability.reason === "provider_unavailable") {
      throw new WhatsAppTemplateSendError(
        502,
        "template_availability_check_failed",
        `Approved templates for WhatsApp line “${account.displayName}” could not be verified. Nothing was sent.`,
      );
    }
    throw new WhatsAppTemplateSendError(
      409,
      "template_not_approved_for_whatsapp_account",
      `Template “${template.externalTemplateName}” is not approved for WhatsApp line “${account.displayName}”.`,
    );
  }

  const resolved = resolveTemplateParameters({
    template: { content: template.content || "", variables: template.variables },
    context,
    providerVariableCount: availability.template.variableCount,
    providedParameters: params.parameters,
  });

  let conversationId = account.conversationId;
  let alreadyExists = Boolean(conversationId);
  if (!conversationId) {
    const outboundExternalId = direct ? target.phoneE164 : target.contactExternalId ?? `wa_out:${target.phoneE164.replace(/^\+/, "")}`;
    let [contact] = await db
      .select({ id: externalContactsTable.id })
      .from(externalContactsTable)
      .where(and(
        eq(externalContactsTable.channel, "whatsapp"),
        eq(externalContactsTable.externalId, outboundExternalId),
      ))
      .limit(1);

    if(params.firstContact && contact)throw new WhatsAppTemplateSendError(409,"existing_contact_requires_link");
    if (!contact) {
      [contact] = await db
        .insert(externalContactsTable)
        .values({
          channel: "whatsapp",
          externalId: outboundExternalId,
          phoneE164: target.phoneE164,
          displayName: target.displayName || target.phoneE164,
          leadId: target.entityType === "lead" ? target.entityId : null,
          studentId: target.resolvedStudentId,
          agentId: target.entityType === "agent" ? target.entityId : null,
        })
        .onConflictDoNothing({ target: [externalContactsTable.channel, externalContactsTable.externalId] })
        .returning({ id: externalContactsTable.id });
      if (!contact) {
        if(params.firstContact)throw new WhatsAppTemplateSendError(409,"existing_contact_requires_link");
        [contact] = await db
          .select({ id: externalContactsTable.id })
          .from(externalContactsTable)
          .where(and(
            eq(externalContactsTable.channel, "whatsapp"),
            eq(externalContactsTable.externalId, outboundExternalId),
          ))
          .limit(1);
      }
    }
    if (!contact) throw new WhatsAppTemplateSendError(500, "external_contact_create_failed");

    const linkUpdates: { leadId?: number; studentId?: number; agentId?: number } = {};
    if (target.entityType === "lead") linkUpdates.leadId = target.entityId;
    if (target.resolvedStudentId != null) linkUpdates.studentId = target.resolvedStudentId;
    if (target.entityType === "agent") linkUpdates.agentId = target.entityId;
    if(direct){
      const [peer]=await db.select().from(externalContactsTable).where(eq(externalContactsTable.id,contact.id));
      if(!peer || peer.isBlocked || peer.phoneE164!==target.phoneE164 ||
        (peer.leadId??null)!==(linkUpdates.leadId??null) || (peer.studentId??null)!==(linkUpdates.studentId??null) ||
        (peer.agentId??null)!==(linkUpdates.agentId??null))throw new WhatsAppTemplateSendError(409,"contact_binding_changed");
    } else if (Object.keys(linkUpdates).length > 0) {
      await db.update(externalContactsTable).set(linkUpdates).where(eq(externalContactsTable.id, contact.id));
    }

    const [existingConversation] = await db
      .select({ id: conversationsTable.id })
      .from(conversationsTable)
      .where(and(
        eq(conversationsTable.externalContactId, contact.id),
        eq(conversationsTable.channel, "whatsapp"),
        eq(conversationsTable.channelAccountId, account.id),
      ))
      .orderBy(desc(conversationsTable.lastMessageAt))
      .limit(1);
    if (existingConversation) {
      if(params.firstContact)throw new WhatsAppTemplateSendError(409,"existing_contact_requires_link");
      conversationId = existingConversation.id;
      alreadyExists = true;
    } else {
      const [conversation] = await db
        .insert(conversationsTable)
        .values({
          type: "external",
          title: target.displayName || target.phoneE164,
          channel: "whatsapp",
          channelAccountId: account.id,
          externalContactId: contact.id,
          externalThreadId: direct ? target.phoneE164 : null,
          unmatched: false,
          status: "open",
          createdById: params.actor.id,
          lastMessageAt: new Date(),
          lastMessagePreview: "",
          metadata: { source: "outbound_start" },
        })
        .returning({ id: conversationsTable.id });
      conversationId = conversation.id;
      alreadyExists = false;
    }
  }

  const guard=async()=>{
    if(direct){
      const [thread]=await db.select().from(conversationsTable).where(eq(conversationsTable.id,conversationId!));
      const [peer]=thread?.externalContactId ? await db.select().from(externalContactsTable).where(and(
        eq(externalContactsTable.id,thread.externalContactId),target.contactCondition)) : [];
      if(!peer || peer.isBlocked || peer.phoneE164!==target.phoneE164 || thread.channelAccountId!==account.id ||
         thread.externalThreadId!==target.phoneE164 || thread.channel!=="whatsapp" || thread.isArchived ||
         thread.communicationPipelineId!==pipeline || (await blockedCampaignPhones([target.phoneE164])).has(target.phoneE164))
        throw new WhatsAppTemplateSendError(409,"contact_binding_changed");
      if(!params.beforeSend){
        const current=await loadEntityTarget(params.actor,params.entityType as MessageTemplateEntityType,params.entityId,true);
        if(current.phoneE164!==target.phoneE164 || current.resolvedStudentId!==target.resolvedStudentId)
          throw new WhatsAppTemplateSendError(409,"recipient_phone_changed");
      }
    }
    await params.beforeSend?.();
  };
  const pipeline=direct ? (await db.select().from(conversationsTable).where(eq(conversationsTable.id,conversationId)))[0]?.communicationPipelineId??null : null;
  if(!direct)await guard();
  const providerResult = proof?.ok ? await dispatchDirect(proof,target.phoneE164,resolved.parameters,pipeline,guard) : await sendZernioTemplate({
    externalAccountId: account.externalAccountId,
    templateName: template.externalTemplateName,
    language: availability.template.language,
    toPhoneE164: target.phoneE164,
    parameters: resolved.parameters,
    recipientLabel: target.displayName || target.phoneE164,
  });
  const messageId = await recordOutboundMessage({
    conversationId,
    senderId: params.actor.id,
    renderedContent: resolved.renderedContent,
    templateName: template.externalTemplateName,
    ok: providerResult.ok,
    externalMessageId: providerResult.externalMessageId,
    broadcastId: providerResult.broadcastId,
    error: providerResult.error,
  });
  if (!providerResult.ok) {
    throw new WhatsAppTemplateSendError(
      502,
      "template_send_failed",
      providerResult.error || undefined,
      conversationId,
      messageId,
    );
  }

  await db
    .update(conversationsTable)
    .set({ lastMessageAt: new Date(), lastMessagePreview: resolved.renderedContent.slice(0, 200) })
    .where(eq(conversationsTable.id, conversationId));
  await syncConversationOwner(conversationId, params.actor.id, params.requestIp);
  inboxBus.publish({
    type: "message",
    conversationId,
    channel: "whatsapp",
    assignedToId: null,
    unmatched: false,
    direction: "outbound",
  });
  logAudit(
    params.actor.id,
    "inbox.start_conversation",
    params.entityType,
    params.entityId,
    { channel: "whatsapp", templateName: template.externalTemplateName, conversationId },
    params.requestIp,
  );

  return {
    conversationId,
    alreadyExists,
    messageId,
    channelAccountId: account.id,
    renderedContent: resolved.renderedContent,
    externalMessageId: providerResult.externalMessageId || null,
    providerBroadcastId: providerResult.broadcastId || null,
    variables: resolved.variables,
  };
}
