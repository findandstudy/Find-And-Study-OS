import { discardAfterRollback } from "../rollbackConnection";
import { createHash } from "node:crypto";
import { pool } from "@workspace/db";
import { z } from "zod";
import {
  approvedCampaignEmailBinding, campaignEmailMailbox,
  prepareWorkEmailRenderer, workEmailDeliveryEnabled,
} from "../workEmailCampaigns";
import { EmailLibraryError, extractEmailVariables } from "../notifications/emailTemplateLibrary";
import { WorkError } from "../workPipelines";
import { crmCampaignUatEnabled, isCrmCampaignUatRecipient } from "./crmCampaignUat";
import {
  campaignRecordId, CrmCampaignError, crmCampaignEntityType, loadCrmCampaignAudience,
  type CrmCampaignRecipient,
} from "./crmCampaignAudience";

const inputSchema = z.object({
  requestId: z.string().uuid().transform(value => value.toLowerCase()),
  name: z.string().trim().min(1).max(180).optional(),
  entityType: crmCampaignEntityType,
  entityIds: z.array(campaignRecordId).min(1).max(200),
  templateVersionId: campaignRecordId,
  senderAccountId: campaignRecordId,
  senderRevision: campaignRecordId,
}).strict();

function recipientVariables(keys: string[], recipient: CrmCampaignRecipient) {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(recipient.variables, key))
    .map(key => [key, recipient.variables[key]]));
}

export async function createCrmEmailCampaign(actor: { id: number; role: string }, raw: unknown) {
  const input = inputSchema.parse(raw);
  const { entityType, senderAccountId, senderRevision, templateVersionId } = input;
  const entityIds = [...new Set(input.entityIds)].sort((a, b) => a - b);
  const audience = await loadCrmCampaignAudience(actor, entityType, entityIds);
  const key = `crm-email-manual:${actor.id}:${input.requestId}`;
  const requestHash = createHash("sha256").update(JSON.stringify({ ...input, entityIds })).digest("hex");
  let discardConnection = false;
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
    const { rows: [existing] } = await c.query(
      "SELECT id,name,metadata FROM message_campaigns WHERE automation_key=$1", [key],
    );
    if (existing) {
      if (existing.metadata.requestHash !== requestHash) {
        throw new CrmCampaignError(409, "campaign_request_changed");
      }
      await c.query("COMMIT");
      return {
        data: { id: existing.id, name: existing.name },
        summary: existing.metadata.initialSummary,
        deliveryEnabled: workEmailDeliveryEnabled(),
      };
    }

    const version = await approvedCampaignEmailBinding(c, templateVersionId, senderAccountId, senderRevision, crmCampaignUatEnabled());
    if (version.isUat && !audience.every(isCrmCampaignUatRecipient)) {
      throw new CrmCampaignError(409, "campaign_uat_requires_test_recipients");
    }
    const render = await prepareWorkEmailRenderer(version);
    const keys = extractEmailVariables(version.subject, version.content);
    const emails = audience.map(recipient => campaignEmailMailbox(recipient.email));
    const { rows: blocked } = await c.query<{ email: string }>(
      "SELECT lower(email) AS email FROM external_contacts WHERE channel='email' AND is_blocked=true AND lower(email)=ANY($1::text[])",
      [emails.filter(Boolean)],
    );
    const blockedEmails = new Set(blocked.map(contact => contact.email));
    const queuedEmails = new Set<string>();
    const recipients = audience.map((recipient, index) => {
      const email = emails[index];
      if (!email) return { recipient, email, reason: "no_email" };
      if (blockedEmails.has(email)) return { recipient, email, reason: "contact_blocked" };
      if (queuedEmails.has(email)) return { recipient, email, reason: "duplicate_recipient" };
      try {
        const content = render(recipientVariables(keys, recipient));
        queuedEmails.add(email);
        return { recipient, email, content };
      } catch (error) {
        if (error instanceof EmailLibraryError) return { recipient, email, reason: "template_variables_missing" };
        throw error;
      }
    });
    const queued = queuedEmails.size;
    const summary = { total: audience.length, queued, skipped: audience.length - queued };
    const { rows: [campaign] } = await c.query<{ id: number; name: string }>(
      `INSERT INTO message_campaigns(name,channel,source_entity_type,automation_key,template_id,status,created_by_id,total_count,queued_count,skipped_count,metadata,completed_at)
       VALUES($1,'email',$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $8::integer=0 THEN now() END) RETURNING id,name`,
      [input.name ?? `${version.name} · ${summary.total}`, entityType, key, version.template_id,
        queued ? "queued" : "completed", actor.id, summary.total, queued, summary.skipped,
        { requestHash, initialSummary: summary, templateVersionId, senderAccountId, senderRevision }],
    );
    for (const { recipient, email, reason, content } of recipients) {
      const { id, studentId, displayName } = recipient;
      const { rows: [record] } = await c.query<{ id: number }>(
        `INSERT INTO message_campaign_recipients(campaign_id,entity_type,entity_id,recipient_key,lead_id,student_id,application_id,display_name,email_address,status,error_code,channel_account_id,source_snapshot)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [campaign.id, entityType, id, `${entityType}:${id}`, entityType === "lead" ? id : null,
          studentId, entityType === "application" ? id : null, displayName, email,
          content ? "queued" : "skipped", reason ?? null, senderAccountId,
          { schemaVersion: 1, entityType, entityId: id, studentId }],
      );
      if (!content) continue;
      const { rows: [queue] } = await c.query<{ id: number }>(
        `INSERT INTO email_queue(to_email,subject,html_body,text_body,status,sender_account_id,sender_revision,template_version_id,idempotency_key)
         VALUES($1,$2,$3,$4,'pending',$5,$6,$7,$8) RETURNING id`,
        [email, content.subject, content.html, content.text, senderAccountId, senderRevision, templateVersionId, `crm-email:${record.id}`],
      );
      await c.query("UPDATE message_campaign_recipients SET email_queue_id=$2 WHERE id=$1", [record.id, queue.id]);
    }
    await c.query(
      "INSERT INTO audit_logs(user_id,action,resource,resource_id,changes) VALUES($1,'message_campaign.create','message_campaign',$2,$3)",
      [actor.id, campaign.id, JSON.stringify({ channel: "email", entityType, ...summary })],
    );
    await c.query("COMMIT");
    return { data: campaign, summary, deliveryEnabled: workEmailDeliveryEnabled() };
  } catch (error) {
    discardConnection = await discardAfterRollback(c);
    throw error;
  } finally {
    c.release(discardConnection);
  }
}

export async function validateCrmEmailQueueItem(queueId: number): Promise<boolean> {
  try {
    return await checkCrmEmailQueueItem(queueId);
  } catch (error) {
    if (error instanceof CrmCampaignError || error instanceof WorkError ||
        error instanceof EmailLibraryError || error instanceof z.ZodError) return false;
    throw error;
  }
}

async function checkCrmEmailQueueItem(queueId: number): Promise<boolean> {
  const { rows: [q] } = await pool.query(
    `SELECT q.*,r.entity_id,r.entity_type,r.student_id,r.email_address,r.source_snapshot,r.channel_account_id,
      c.id AS campaign_id,c.created_at AS campaign_created_at,c.metadata,c.template_id AS campaign_template_id,u.id AS actor_id,u.role AS actor_role
     FROM email_queue q JOIN message_campaign_recipients r ON r.email_queue_id=q.id AND q.idempotency_key='crm-email:'||r.id::text
     JOIN message_campaigns c ON c.id=r.campaign_id AND c.source_entity_type=r.entity_type
     JOIN users u ON u.id=c.created_by_id WHERE q.id=$1 AND q.status='processing'
       AND r.status='processing' AND c.channel='email' AND c.status IN ('queued','running')`,
    [queueId],
  );
  if (!q || q.attachments !== null) return false;
  const kind = crmCampaignEntityType.parse(q.entity_type);
  const age = Date.now() - new Date(q.campaign_created_at).getTime();
  if (!Number.isFinite(age) || age < -60_000 || age > 86_400_000) return false;
  if (q.metadata.senderAccountId !== q.sender_account_id || q.channel_account_id !== q.sender_account_id ||
      q.metadata.senderRevision !== q.sender_revision || q.metadata.templateVersionId !== q.template_version_id ||
      q.source_snapshot?.schemaVersion !== 1 || q.source_snapshot.entityType !== kind || q.source_snapshot.entityId !== q.entity_id) {
    return false;
  }
  const [recipient] = await loadCrmCampaignAudience({ id: q.actor_id, role: q.actor_role }, kind, [q.entity_id]);
  if (campaignEmailMailbox(recipient.email) !== q.to_email || q.to_email !== q.email_address ||
      recipient.studentId !== q.student_id || q.student_id !== q.source_snapshot.studentId) return false;

  const c = await pool.connect();
  try {
    const version = await approvedCampaignEmailBinding(c, q.template_version_id, q.sender_account_id, q.sender_revision);
    if (version.template_id !== q.campaign_template_id) return false;
    const render = await prepareWorkEmailRenderer(version);
    const current = render(recipientVariables(extractEmailVariables(version.subject, version.content), recipient));
    if (current.subject !== q.subject || current.html !== q.html_body || current.text !== q.text_body) return false;
    const final = await c.query(
      `SELECT 1 FROM message_campaigns WHERE id=$1 AND status IN ('queued','running')
       AND NOT EXISTS (SELECT 1 FROM external_contacts WHERE channel='email' AND is_blocked=true AND lower(email)=$2)`,
      [q.campaign_id, q.to_email],
    );
    return final.rows.length === 1;
  } finally {
    c.release();
  }
}
