import { preferenceAllows, stageEvent } from "./notifications/pipelineNoticePolicy";
import { db, pool, notificationRulesTable, notificationsTable, usersTable, integrationsTable, settingsTable, studentsTable, agentsTable, agentIntegrationsTable } from "@workspace/db";
import { eq, and, inArray, isNull, sql } from "drizzle-orm";
import { sendEmail, sendTenantEmail, buildNotificationEmail, type TenantSmtpConfig } from "./email";
import { notificationBus } from "./notificationBus";
import { decryptConfig } from "./encryption";
import { sendWhatsAppText, type WhatsAppConfig } from "./inbox/channels/whatsapp";
import { invalidateNotificationCounts } from "./notificationCountCache";
import { notificationPriority } from "./notificationPriority";
import { resolveAgentFeatures } from "./agentFeatures";
import { hasStageEmailForRecipient } from "./notifications/stageEmailAutomation";
import { renderApprovedEmailVersion } from "./notifications/emailTemplateLibrary";
import { notificationActionUrl, notificationPreferenceAllows, notificationResource } from "@workspace/api-zod";
import { expiryNoticeKey, expiryRecipientCurrent } from "./contractNoticeDelivery";
import { scopedNotificationRecipients } from "./notifications/notificationScope";
import { notificationDeliveryReceipt, newNotificationDeliveryId, type DeliveryStatus } from "./notifications/notificationDelivery";
import { emailDeliveryAllowed } from "./emailDeliveryPolicy";

// ---------------------------------------------------------------------------
// Cached settings helper — suppress_automation_app_notifications
// ---------------------------------------------------------------------------
let _suppressCache: { value: boolean; expiresAt: number } | null = null;
const SUPPRESS_CACHE_TTL_MS = 60_000;

async function getSuppressAutomationAppNotifications(): Promise<boolean> {
  if (_suppressCache && Date.now() < _suppressCache.expiresAt) return _suppressCache.value;
  const [row] = await db.select({ v: settingsTable.suppressAutomationAppNotifications }).from(settingsTable).limit(1);
  const value = row?.v ?? true;
  _suppressCache = { value, expiresAt: Date.now() + SUPPRESS_CACHE_TTL_MS };
  return value;
}

export function invalidateSuppressAutomationCache(): void {
  _suppressCache = null;
}

export interface DispatchContext {
  event: string;
  title: string;
  body: string;
  actionUrl?: string;
  icon?: string;
  recipientUserIds?: number[];
  actorUserId?: number;
  data?: Record<string, unknown>;
  emailOverride?: {
    subject: string;
    html: string;
    text: string;
  };
  templateVars?: Record<string, string>;
  createdSource?: string | null;
  /**
   * When set, the notification system also delivers an email to this external
   * (non-user) address — provided the rule is active AND "email" is in channels.
   * Used for transactional emails to signers who are not internal users.
   */
  externalEmail?: string;
  /**
   * Fallback email builder used when no custom template body is configured for
   * the rule. Only called when externalEmail is set and the rule/channels allow it.
   */
  externalEmailFallback?: () => Promise<{ subject: string; html: string; text: string }>;
}

interface LangTemplate {
  subject?: string;
  body?: string;
}

interface NotificationTemplate extends LangTemplate {
  translations?: Record<string, LangTemplate>;
  emailTemplateVersionId?: number | null;
  emailSenderAccountId?: number | null;
  emailSenderRevision?: number | null;
}

/**
 * Resolve a notification template into the best subject/body for a recipient's
 * language. Fallback chain: requested language → legacy top-level (default) →
 * English → Turkish. Returns null when no usable template content exists, so
 * the caller can fall back to the generic title/body.
 */
function resolveTemplate(
  template: NotificationTemplate | undefined,
  lang: string | null | undefined
): LangTemplate | null {
  if (!template) return null;
  const translations = template.translations || {};
  const topLevel: LangTemplate | undefined =
    template.subject || template.body
      ? { subject: template.subject, body: template.body }
      : undefined;
  // Resolve subject and body INDEPENDENTLY through the chain so that a
  // language entry with only one field (e.g. body) still falls back to the
  // chain for the missing field instead of dropping to the generic title/body.
  const chain: (LangTemplate | undefined)[] = [
    lang ? translations[lang] : undefined,
    topLevel,
    translations["en"],
    translations["tr"],
  ];
  let subject: string | undefined;
  let body: string | undefined;
  for (const c of chain) {
    if (!c) continue;
    if (subject === undefined && c.subject) subject = c.subject;
    if (body === undefined && c.body) body = c.body;
    if (subject !== undefined && body !== undefined) break;
  }
  if (subject === undefined && body === undefined) return null;
  return { subject, body };
}

function replaceVars(template: string, vars: Record<string, string>): string {
  let result = template;
  for (const [key, value] of Object.entries(vars)) {
    result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), value || "");
  }
  return result;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Convert an admin-authored notification body to HTML for email. If the body
 * already contains HTML tags it is treated as trusted rich markup and rendered
 * as-is; otherwise plain text is escaped and newlines become <br>.
 */
function bodyToHtml(body: string): string {
  const hasTags = /<[a-z][\s\S]*>/i.test(body);
  if (hasTags) return body;
  return escapeHtml(body).replace(/\n/g, "<br>");
}

/**
 * Render an admin-authored template body to HTML with variable substitution.
 * When the body is rich HTML the author's markup is trusted, but interpolated
 * variable values (e.g. a user-controlled senderName) are HTML-escaped to
 * prevent markup/HTML injection into outgoing emails. Plain-text bodies are
 * substituted first, then fully escaped with newlines converted to <br>.
 */
function renderBodyHtml(body: string, vars: Record<string, string>): string {
  const hasTags = /<[a-z][\s\S]*>/i.test(body);
  if (hasTags) {
    const safeVars: Record<string, string> = {};
    for (const [k, v] of Object.entries(vars)) safeVars[k] = escapeHtml(v || "");
    return replaceVars(body, safeVars);
  }
  return escapeHtml(replaceVars(body, vars)).replace(/\n/g, "<br>");
}

/** Strip HTML tags for channels that only support plain text (e.g. WhatsApp). */
function stripHtml(body: string): string {
  return body
    .replace(/<br\s*\/?>(?=)/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

let waConfigCache: { config: WhatsAppConfig | null; fetchedAt: number } | null = null;
const WA_CONFIG_TTL = 60_000;

async function getWhatsAppConfig(): Promise<WhatsAppConfig | null> {
  if (waConfigCache && Date.now() - waConfigCache.fetchedAt < WA_CONFIG_TTL) {
    return waConfigCache.config;
  }
  try {
    const [row] = await db
      .select()
      .from(integrationsTable)
      .where(eq(integrationsTable.key, "whatsapp"));
    const config = row?.config
      ? (decryptConfig(row.config as Record<string, any>) as WhatsAppConfig)
      : null;
    waConfigCache = { config, fetchedAt: Date.now() };
    return config;
  } catch (err) {
    console.error("[NOTIFY] Failed to load WhatsApp config:", err);
    return null;
  }
}

async function getStudentTenantSmtp(userId: number): Promise<TenantSmtpConfig | null> {
  const [owned] = await db.select({
    agentId: studentsTable.agentId,
    companyName: agentsTable.companyName,
    businessName: agentsTable.businessName,
    planTier: agentsTable.planTier,
    featureOverrides: agentsTable.featureOverrides,
  })
    .from(studentsTable)
    .innerJoin(agentsTable, eq(studentsTable.agentId, agentsTable.id))
    .where(and(
      eq(studentsTable.userId, userId),
      isNull(studentsTable.deletedAt),
      isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"),
    ))
    .limit(1);
  if (!owned?.agentId || !resolveAgentFeatures(owned.planTier, owned.featureOverrides).email_integration) {
    return null;
  }
  const [integration] = await db.select().from(agentIntegrationsTable).where(and(
    eq(agentIntegrationsTable.agentId, owned.agentId),
    eq(agentIntegrationsTable.kind, "email"),
    eq(agentIntegrationsTable.isEnabled, true),
  )).limit(1);
  if (!integration) return null;
  const config = decryptConfig((integration.config as Record<string, any>) || {});
  if (!config.host || !config.username || !config.password) return null;
  return {
    host: String(config.host),
    port: Number(config.port) || 587,
    username: String(config.username),
    password: String(config.password),
    fromEmail: String(config.fromEmail || config.username),
    fromName: String(config.fromName || owned.companyName || owned.businessName || "Agency"),
  };
}

async function getStudentTenantWhatsApp(userId: number): Promise<WhatsAppConfig | null> {
  const [owned] = await db.select({
    agentId: studentsTable.agentId,
    planTier: agentsTable.planTier,
    featureOverrides: agentsTable.featureOverrides,
  })
    .from(studentsTable)
    .innerJoin(agentsTable, eq(studentsTable.agentId, agentsTable.id))
    .where(and(
      eq(studentsTable.userId, userId),
      isNull(studentsTable.deletedAt),
      isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"),
    ))
    .limit(1);
  if (!owned?.agentId || !resolveAgentFeatures(owned.planTier, owned.featureOverrides).whatsapp_integration) {
    return null;
  }
  const [integration] = await db.select().from(agentIntegrationsTable).where(and(
    eq(agentIntegrationsTable.agentId, owned.agentId),
    eq(agentIntegrationsTable.kind, "whatsapp"),
    eq(agentIntegrationsTable.isEnabled, true),
  )).limit(1);
  if (!integration) return null;
  const config = decryptConfig((integration.config as Record<string, any>) || {});
  if (!config.phoneNumberId || !config.accessToken) return null;
  return {
    phoneNumberId: String(config.phoneNumberId),
    accessToken: String(config.accessToken),
    businessAccountId: config.businessAccountId ? String(config.businessAccountId) : undefined,
  };
}

async function emailOutcome(sent:boolean,queueKey:string):Promise<DeliveryStatus>{
  if(sent)return "sent";
  const {rows:[row]}=await pool.query("SELECT status FROM email_queue WHERE idempotency_key=$1",[queueKey]);
  return row?.status==="pending"?"queued":row?.status==="failed"?"failed":row?.status==="sent"?"sent":"unknown";
}

export interface DurableNotificationDelivery {
  operationId: string;
  claimExternal(userId: number, channel: "email" | "whatsapp", destination: string): Promise<boolean>;
  outcome(userId: number, channel: "email" | "whatsapp", status: DeliveryStatus): Promise<void>;
}
export async function dispatchNotification(ctx: DispatchContext, effects?: { sendExternal?: typeof sendEmail; durable?: DurableNotificationDelivery }): Promise<void | { externalEmailAccepted: boolean }> {
  const operationId = effects?.durable?.operationId ?? newNotificationDeliveryId();
  const receipt = async (userId:number,channel:"in_app"|"email"|"whatsapp",status:DeliveryStatus,notificationId?:number,code?:string) => {
    await notificationDeliveryReceipt({operationId,userId,event:ctx.event,channel,status,notificationId,actorId:ctx.actorUserId,code,binding:notificationResource(ctx.actionUrl,ctx.data)});
    if (channel !== "in_app") await effects?.durable?.outcome(userId,channel,status);
  };
  const deliveries: Promise<void>[] = [];

  try {
    if (ctx.event.startsWith("application.") && ctx.createdSource === "automation") {
      if (await getSuppressAutomationAppNotifications()) return;
    }

    const [rule] = await db.select().from(notificationRulesTable)
      .where(and(eq(notificationRulesTable.event, ctx.event), eq(notificationRulesTable.isActive, true)));

    if (!rule) return;

    const channels = (rule.channels as string[]) || ["in_app"];
    const recipientType = rule.recipientType;
    const recipientRoles = (rule.recipientRoles as string[]) || [];
    const template = (rule.template as NotificationTemplate) || undefined;
    const vars = ctx.templateVars || {};

    let userIds: number[] = [];

    // When the caller provides explicit recipients (e.g., the assigned staff
    // for an assigned conversation), honor them exclusively and do NOT expand
    // with role-based fanout. Otherwise apply the rule's recipientType.
    if (ctx.recipientUserIds !== undefined) {
      userIds = [...ctx.recipientUserIds];
    } else if (recipientType === "role" && recipientRoles.length > 0) {
      const users = await db.select({ id: usersTable.id })
        .from(usersTable)
        .where(and(
          inArray(usersTable.role, recipientRoles),
          eq(usersTable.isActive, true)
        ));
      userIds = users.map(u => u.id);
    } else if (recipientType === "all") {
      const users = await db.select({ id: usersTable.id })
        .from(usersTable)
        .where(eq(usersTable.isActive, true));
      userIds = users.map(u => u.id);
    } else if (recipientType === "assigned" || recipientType === "owner" || recipientType === "specific") {
      if (recipientRoles.length > 0) {
        const users = await db.select({ id: usersTable.id })
          .from(usersTable)
          .where(and(
            inArray(usersTable.role, recipientRoles),
            eq(usersTable.isActive, true)
          ));
        userIds = users.map(u => u.id);
      }
    }

    if(ctx.event==="student.document_uploaded"&&!userIds.length&&ctx.recipientUserIds===undefined){
      userIds=(await db.select({id:usersTable.id}).from(usersTable).where(inArray(usersTable.role,["super_admin","admin","manager"]))).map(user=>user.id);
    }
    if (ctx.actorUserId) {
      userIds = userIds.filter(id => id !== ctx.actorUserId);
    }

    const scopedUsers = await scopedNotificationRecipients(ctx,userIds);
    userIds = scopedUsers.filter(user=>preferenceAllows(ctx.event,user.notificationPreferences)).map(user=>user.id);
    if (userIds.length === 0 && !ctx.externalEmail) return;

    const inAppUsers = scopedUsers.filter(user=>userIds.includes(user.id) && notificationPreferenceAllows(ctx.event,user.notificationPreferences,"in_app"));
    if (channels.includes("in_app") && inAppUsers.length) {
      // Batched insert + parallel pg_notify so the notification list and the
      // recipient's badge update without 15 s polling.
      try {
        const inserted = await db.insert(notificationsTable).values(
          inAppUsers.map(user => ({
            userId: user.id,
            type: ctx.event,
            title: ctx.title,
            body: ctx.body,
            icon: ctx.icon,
            actionUrl: notificationActionUrl(ctx.actionUrl,user.role,ctx.event,ctx.data),
            data: effects?.durable ? { ...ctx.data, legacyOutboxId: operationId } : (ctx.data || {}),
            channel: "in_app",
          }))
        ).onConflictDoNothing().returning({ id: notificationsTable.id, userId: notificationsTable.userId });
        invalidateNotificationCounts(inserted.map(row => row.userId));
        const recorded = effects?.durable ? await db.select({ id: notificationsTable.id, userId: notificationsTable.userId }).from(notificationsTable)
          .where(and(sql`${notificationsTable.data}->>'legacyOutboxId'=${operationId}`,inArray(notificationsTable.userId,inAppUsers.map(u=>u.id)))) : inserted;
        for (const row of recorded) {
          await receipt(row.userId,"in_app","recorded",row.id);
          const user = inAppUsers.find(user=>user.id === row.userId)!;
          if (inserted.some(item=>item.id===row.id)) notificationBus.publish({
            userId: row.userId,
            notificationId: row.id,
            type: ctx.event,
            title: ctx.title,
            body: null,
            priority: notificationPriority(ctx.event),
            popup: notificationPreferenceAllows(ctx.event,user.notificationPreferences,"popup"),
          });
        }
      } catch (err) {
        if (effects?.durable) throw err;
        console.error(`[NOTIFY] Failed to create in-app notifications:`, err);
      }
    }

    // Email and WhatsApp deliveries are fire-and-forget: they do NOT block the
    // caller (e.g. webhook handler) so that SMTP rate-limits or slow WA API
    // calls never stall the request path. The in_app DB insert above is
    // always awaited — tests that check notification counts rely on it.
    if (channels.includes("email")) {
      const pending = (async () => {
        try {
          const users = await db.select({ id: usersTable.id, email: usersTable.email, language: usersTable.language, role: usersTable.role,
            emailVerified: usersTable.emailVerified, preferences: usersTable.notificationPreferences })
            .from(usersTable)
            .where(and(
              inArray(usersTable.id, userIds),
              eq(usersTable.isActive, true), isNull(usersTable.deletedAt)
            ));

          for (const user of users) {
            if (!user.email) continue;
            const queueKey = expiryNoticeKey(ctx, user.id) ?? `notification:${operationId}:${user.id}`;
            if (!notificationPreferenceAllows(ctx.event,user.preferences,"email")) {await receipt(user.id,"email","blocked",undefined,"PREFERENCE_DISABLED");continue;}
            try {
              if (!await allowGeneralStageDelivery(ctx, user, "email")) {await receipt(user.id,"email","blocked",undefined,"RECIPIENT_POLICY");continue;}
              if (!emailDeliveryAllowed()) {await receipt(user.id,"email","blocked",undefined,"DELIVERY_DISABLED");continue;}
              if (ctx.event === "application.stage_changed" && typeof ctx.data?.applicationId === "number" &&
                typeof ctx.data.stage === "string" && await hasStageEmailForRecipient(ctx.data.applicationId, ctx.data.stage, user.id)) {await receipt(user.id,"email","blocked",undefined,"STAGE_DELIVERY_OWNED");continue;}
              if (!ctx.emailOverride && template?.emailTemplateVersionId) {
                const approved = await renderApprovedEmailVersion(template.emailTemplateVersionId, vars);
                if (!approved || !template.emailSenderAccountId || !template.emailSenderRevision) {await receipt(user.id,"email","blocked",undefined,"TEMPLATE_UNAVAILABLE");continue;}
                if (effects?.durable && !await effects.durable.claimExternal(user.id,"email",user.email)) continue;
                await receipt(user.id,"email","attempting");
                const sent = await sendEmail(user.email, approved, { senderAccountId: template.emailSenderAccountId,
                  senderRevision: template.emailSenderRevision, templateVersionId: template.emailTemplateVersionId, idempotencyKey:queueKey });
                await receipt(user.id,"email",await emailOutcome(sent,queueKey));
                continue;
              }
              let emailContent = ctx.emailOverride;
              if (!emailContent) {
                const localized = resolveTemplate(template, user.language);
                const subject = localized?.subject
                  ? replaceVars(localized.subject, vars)
                  : ctx.title;
                const bodyHtml = localized?.body
                  ? renderBodyHtml(localized.body, vars)
                  : bodyToHtml(ctx.body);
                emailContent = await buildNotificationEmail({
                  subject,
                  bodyHtml,
                  actionUrl: notificationActionUrl(ctx.actionUrl,user.role,ctx.event,ctx.data) ?? undefined,
                  actionLabel: "View Details",
                  subtitle: "Notification",
                });
              }
              const tenantSmtp = user.role === "student" ? await getStudentTenantSmtp(user.id) : null;
              if (effects?.durable && !await effects.durable.claimExternal(user.id,"email",user.email)) continue;
              await receipt(user.id,"email","attempting");
              const sent = tenantSmtp ? await sendTenantEmail(tenantSmtp, user.email, emailContent) : await sendEmail(user.email, emailContent, {idempotencyKey:queueKey});
              // false may mean queued or ambiguous; never report false as sent.
              await receipt(user.id,"email",await emailOutcome(sent,queueKey));
            } catch (err) {
              await receipt(user.id,"email","unknown",undefined,"DELIVERY_EXCEPTION");
              if (effects?.durable) throw err;
              console.error("[NOTIFY] User email delivery could not be confirmed");
            }
          }
        } catch (err) {
          if (effects?.durable) throw err;
          console.error(`[NOTIFY] Email dispatch error for ${ctx.event}:`, err);
        }
      })();
      if (effects?.durable) deliveries.push(pending);
    }

    // WhatsApp: actually deliver through the configured WA Cloud integration.
    // Free-form text only reaches users inside Meta's 24h customer-care window;
    // outside it, the API call is made but Meta may reject delivery. Approved
    // template (HSM) messaging is a separate concern. In development (without
    // ALLOW_LIVE_INTEGRATIONS) sendWhatsAppText returns a simulated success.
    if (channels.includes("whatsapp")) {
      const pending = (async () => {
        try {
          const waUsers = await db
            .select({ id: usersTable.id, phoneE164: usersTable.phoneE164, language: usersTable.language, role: usersTable.role,
              emailVerified: usersTable.emailVerified, preferences: usersTable.notificationPreferences })
            .from(usersTable)
            .where(and(
              inArray(usersTable.id, userIds),
              eq(usersTable.isActive, true), isNull(usersTable.deletedAt)
            ));
          const recipients = waUsers.filter(u => u.phoneE164);
          if (recipients.length > 0) {
            for (const user of recipients) {
              try {
                if (!notificationPreferenceAllows(ctx.event,user.preferences,"whatsapp")) {await receipt(user.id,"whatsapp","blocked",undefined,"PREFERENCE_DISABLED");continue;}
                if(process.env.ALLOW_LIVE_INTEGRATIONS!=="true"){await receipt(user.id,"whatsapp","blocked",undefined,"DELIVERY_DISABLED");continue;}
                if (!await allowGeneralStageDelivery(ctx, user, "whatsapp")) {await receipt(user.id,"whatsapp","blocked",undefined,"RECIPIENT_POLICY");continue;}
                const tenantConfig = user.role === "student" ? await getStudentTenantWhatsApp(user.id) : null;
                const config = tenantConfig || await getWhatsAppConfig();
                if (!config) {
                  await receipt(user.id,"whatsapp","blocked",undefined,"INTEGRATION_UNAVAILABLE");
                  continue;
                }
                const localized = resolveTemplate(template, user.language);
                const rawBody = localized?.body
                  ? replaceVars(localized.body, vars)
                  : ctx.body;
                const text = stripHtml(rawBody) || ctx.title;
                if (expiryNoticeKey(ctx, user.id) &&
                    !await expiryRecipientCurrent(ctx, user.id, "whatsapp", user.phoneE164!)) {
                  await receipt(user.id,"whatsapp","blocked",undefined,"RECIPIENT_POLICY");
                  continue;
                }
                if (effects?.durable && !await effects.durable.claimExternal(user.id,"whatsapp",user.phoneE164!)) continue;
                await receipt(user.id,"whatsapp","attempting");
                const result = await sendWhatsAppText({
                  config,
                  toPhoneE164: user.phoneE164!,
                  text,
                });
                await receipt(user.id,"whatsapp",result.ok ? (result.simulated ? "simulated" : "sent") : "failed");
                if (!result.ok) {
                  console.error(`[NOTIFY] WhatsApp send failed to user ${user.id}: ${result.error}`);
                }
              } catch (err) {
                await receipt(user.id,"whatsapp","unknown",undefined,"DELIVERY_EXCEPTION");
                if (effects?.durable) throw err;
              }
            }
          }
        } catch (err) {
          if (effects?.durable) throw err;
          console.error(`[NOTIFY] WhatsApp dispatch error for ${ctx.event}:`, err);
        }
      })();
      if (effects?.durable) deliveries.push(pending);
    }

    if (effects?.durable) await Promise.all(deliveries);
    // External email delivery — for transactional emails to non-user recipients
    // (e.g. external signers). Only sent when externalEmail is provided, the rule
    // is active (already guarded above via `if (!rule) return`), and "email" is
    // in the rule's channels. Honors isActive and channels like internal delivery.
    if (ctx.externalEmail && channels.includes("email") && !stageEvent(ctx.event)) {
      const externalEmailAddr = ctx.externalEmail;
      const accepted = await (async (): Promise<boolean> => {
        try {
          if (template?.emailTemplateVersionId) {
            const approved = await renderApprovedEmailVersion(template.emailTemplateVersionId, vars);
            if (!approved || !template.emailSenderAccountId || !template.emailSenderRevision) return false;
            const options = { senderAccountId: template.emailSenderAccountId,
              senderRevision: template.emailSenderRevision, templateVersionId: template.emailTemplateVersionId };
            return await (effects?.sendExternal ? effects.sendExternal(externalEmailAddr, approved, options) : sendEmail(externalEmailAddr, approved, options));
          }
          const localized = resolveTemplate(template, null);
          let emailContent: { subject: string; html: string; text: string };
          if (localized?.subject || localized?.body) {
            const subject = localized.subject
              ? replaceVars(localized.subject, vars)
              : ctx.title;
            const bodyHtml = localized.body
              ? renderBodyHtml(localized.body, vars)
              : bodyToHtml(ctx.body);
            emailContent = await buildNotificationEmail({ subject, bodyHtml });
          } else if (ctx.externalEmailFallback) {
            emailContent = await ctx.externalEmailFallback();
          } else {
            emailContent = await buildNotificationEmail({
              subject: ctx.title,
              bodyHtml: bodyToHtml(ctx.body),
            });
          }
          return await (effects?.sendExternal ? effects.sendExternal(externalEmailAddr, emailContent) : sendEmail(externalEmailAddr, emailContent));
        } catch (err) {
          console.error(`[NOTIFY] External email dispatch error for ${ctx.event}:`, err);
          return false;
        }
      })();
      return { externalEmailAccepted: accepted };
    }
  } catch (err) {
    if (effects?.durable) throw err;
    console.error(`[NOTIFY] Dispatch error for ${ctx.event}:`, err);
  }
}

async function allowGeneralStageDelivery(
  ctx: DispatchContext,
  user: { id: number; role: string; email?: string | null; emailVerified: boolean | null; preferences: unknown },
  channel: "email" | "whatsapp",
): Promise<boolean> {
  const kind = stageEvent(ctx.event);
  if (!kind) return true;
  const id = ctx.data?.[`${kind}Id`];
  const stage = ctx.data?.stage;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || typeof stage !== "string") return false;
  const table = { lead: "leads", student: "students", application: "applications" }[kind];
  const column = kind === "application" ? "stage" : "status";
  const studentProjection = kind === "application"
    ? "LEFT JOIN students s ON s.id=r.student_id AND s.deleted_at IS NULL"
    : kind === "student" ? "LEFT JOIN students s ON s.id=r.id" : "LEFT JOIN students s ON s.id=r.converted_student_id AND s.deleted_at IS NULL";
  const { rows: [row] } = await pool.query(
    `SELECT r.assigned_to_id, s.user_id AS contact_user_id, s.email AS contact_email,
            a.user_id AS agent_user_id, a.email AS agent_email, p.automatic_email, p.automatic_message
     FROM ${table} r ${studentProjection}
     LEFT JOIN agents a ON a.id=COALESCE(r.agent_id,s.agent_id) AND a.status='active' AND a.deleted_at IS NULL
     LEFT JOIN pipeline_stages p ON p.entity_type=$2 AND p.key=r.${column}
     WHERE r.id=$1 AND r.deleted_at IS NULL AND r.${column}=$3`,
    [id, kind, stage],
  );
  if (!row) return false;
  const external = ["student", "agent", "sub_agent", "agent_staff"].includes(user.role);
  if (external) {
    const email = user.email?.trim().toLowerCase();
    const matchingContact = user.role === "student" && row.contact_user_id === user.id && row.agent_user_id == null &&
      email && email === row.contact_email?.trim().toLowerCase();
    const matchingAgent = ["agent", "sub_agent"].includes(user.role) && row.agent_user_id === user.id &&
      email && email === row.agent_email?.trim().toLowerCase();
    const preferences = user.preferences as Record<string, unknown> | null;
    const optedIn = preferences?.[kind === "lead" ? "newLeads" : "applicationUpdates"] === true;
    // General WhatsApp rules do not carry a verified contact/line binding.
    if (channel !== "email" || !user.emailVerified || !optedIn ||
        !ctx.recipientUserIds?.includes(user.id) || (!matchingContact && !matchingAgent)) return false;
  }
  const policy = channel === "email" ? row.automatic_email : row.automatic_message;
  if (policy?.enabled !== true) return true;
  if (policy.recipientType === "assignee") return row.assigned_to_id !== user.id;
  if (policy.recipientType === "agent") return row.agent_user_id !== user.id;
  if (policy.recipientType === "contact") return row.contact_user_id !== user.id;
  if (policy.policyVersion === 2) return (row.agent_user_id ?? row.contact_user_id) !== user.id;
  return !external;
}
