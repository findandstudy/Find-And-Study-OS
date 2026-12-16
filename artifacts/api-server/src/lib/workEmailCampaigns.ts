import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  workTx,
  readWorkBoard,
  WorkError,
  WP_UUID,
  type WorkActor,
  type WorkCard,
} from "./workPipelines";
import { actorCurrent, audience } from "./workMessageCampaigns";
import { emailDeliveryAllowed, isEmailMailbox } from "./emailDeliveryPolicy";
import { backgroundJobsEnabled } from "./backgroundJobs";
import {
  emailSenderMetadata,
  resolveEmailSenderAccount,
} from "./notifications/emailSenderAccounts";
import {
  extractEmailVariables,
  renderEmailVersionFields,
} from "./notifications/emailTemplateLibrary";
import { sanitizeContractTemplateHtml } from "./contractHtmlSanitizer";
import {
  CRM_UAT_EMAIL_ACCOUNT,
  CRM_UAT_EMAIL_FROM,
  CRM_UAT_EMAIL_TEMPLATE,
  crmCampaignUatEnabled,
  isWorkCampaignUatRecipient,
} from "./inbox/crmCampaignUat";

/** The static branded shell is sanitized once per batch. Each recipient body is
 * still sanitized AFTER escaped variable substitution, including URL checks.
 * Random text sentinels occur only in text/HTML-body positions, never attributes. */
export async function prepareWorkEmailRenderer(v: {subject:string;content:string}) {
  const { buildNotificationEmail } = await import("./email");
  const subjectToken="FAS_SUBJECT_"+randomUUID().replaceAll("-","");
  const bodyToken="FAS_BODY_"+randomUUID().replaceAll("-","");
  const shell=sanitizeContractTemplateHtml((await buildNotificationEmail({subject:subjectToken,bodyHtml:bodyToken})).html);
  if(shell.split(subjectToken).length!==2||shell.split(bodyToken).length!==2)throw new WorkError(503,"Email rendering unavailable");
  const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
  return (values:Record<string,string>)=>{
    const fields=renderEmailVersionFields(v,values);
    return {subject:fields.subject,html:shell.replace(subjectToken,()=>escape(fields.subject)).replace(bodyToken,()=>fields.bodyHtml),
      text:fields.bodyHtml.replace(/<[^>]+>/g,"").replace(/\n{3,}/g,"\n\n").trim()};
  };
}

export const workEmailInput = z
  .object({
    requestId: WP_UUID.transform((v) => v.toLowerCase()),
    name: z.string().trim().min(1).max(180).optional(),
    cards: z
      .array(
        z
          .object({
            id: WP_UUID.transform((v) => v.toLowerCase()),
            revision: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
    templateVersionId: z.number().int().positive(),
    senderAccountId: z.number().int().positive(),
    senderRevision: z.number().int().positive(),
  })
  .strict()
  .refine(
    (v) => new Set(v.cards.map((c) => c.id)).size === v.cards.length,
    "Duplicate records",
  );
const refSchema = z
  .object({
    schemaVersion: z.literal(1),
    tenantId: WP_UUID,
    boardId: WP_UUID,
    cardId: WP_UUID,
    revision: z.number().int().positive(),
  })
  .strict();
export const campaignEmailMailbox = (v: string | null | undefined) =>
  v && isEmailMailbox(v.trim()) ? v.trim().toLowerCase() : null;
export const workEmailDeliveryEnabled = () =>
  emailDeliveryAllowed() && backgroundJobsEnabled();

export async function approvedCampaignEmailBinding(
  c: PoolClient,
  versionId: number,
  senderId: number,
  revision: number,
  allowUat = false,
) {
  const {
    rows: [v],
  } = await c.query(
    `SELECT v.*,t.name,t.external_template_name FROM message_template_email_versions v JOIN message_templates t ON t.id=v.template_id
    WHERE v.id=$1 AND v.status='approved' AND v.approved_by_id IS NOT NULL AND v.approved_by_id<>v.created_by_id AND v.approved_at IS NOT NULL
      AND t.is_active=true AND t.channel IN ('email','all') FOR SHARE OF v,t`,
    [versionId],
  );
  const {
    rows: [s],
  } = await c.query(
    "SELECT id,metadata,external_account_id FROM channel_accounts WHERE id=$1 AND channel='email' AND provider='smtp' AND is_active=true AND status='active' FOR SHARE",
    [senderId],
  );
  const meta = emailSenderMetadata(s?.metadata);
  const uatSender = s?.external_account_id === CRM_UAT_EMAIL_ACCOUNT;
  const uatTemplate = v?.external_template_name === CRM_UAT_EMAIL_TEMPLATE;
  const isUat = uatSender && uatTemplate && allowUat && meta?.fromEmail === CRM_UAT_EMAIL_FROM;
  if (
    !v ||
    !meta?.verified ||
    meta.revision !== revision ||
    ((uatSender || uatTemplate) ? !isUat : !(await resolveEmailSenderAccount(senderId, revision)))
  )
    throw new WorkError(
      409,
      "Approved email template and verified sender revision required",
    );
  return { ...v, isUat };
}
function variables(card: WorkCard, board: any) {
  const name = card.contactName || card.title;
  return {
    recipientName: name,
    studentName: name,
    firstName: name.split(/\s+/)[0],
    lastName: name.split(/\s+/).slice(1).join(" "),
    recordName: card.title,
    recordId: card.id,
    email: card.email,
    phone: card.phone,
    pipelineName: board.name,
    stageName: board.stages.find((s: any) => s.id === card.stageId)?.name ?? "",
  };
}
async function rendered(v: any, card: WorkCard, board: any, prepared?:Awaited<ReturnType<typeof prepareWorkEmailRenderer>>) {
  const values: Record<string, string> = variables(card, board);
  const keys = extractEmailVariables(v.subject, v.content);
  return (prepared??await prepareWorkEmailRenderer(v))(
    Object.fromEntries(
      keys.filter((k) => Object.hasOwn(values, k)).map((k) => [k, values[k]]),
    ),
  );
}

/** Return only approved versions and credential-free sender projections. */
export async function approvedCampaignEmailOptions(c: Pick<PoolClient, "query">, allowUat = false) {
  const versions =
    await c.query(`SELECT v.id,v.template_id AS "templateId",t.name,v.version,v.subject,v.language FROM message_template_email_versions v
    JOIN message_templates t ON t.id=v.template_id WHERE v.status='approved' AND v.approved_by_id<>v.created_by_id AND v.approved_at IS NOT NULL
    AND t.is_active=true AND t.channel IN ('email','all')
    AND ($1 OR t.external_template_name IS DISTINCT FROM $2)
    ORDER BY t.name,v.version DESC LIMIT 500`, [allowUat, CRM_UAT_EMAIL_TEMPLATE]);
  const senders = await c.query(
    "SELECT id,display_name,metadata,external_account_id FROM channel_accounts WHERE channel='email' AND provider='smtp' AND is_active=true AND status='active' ORDER BY id LIMIT 100",
  );
  const accounts = [];
  for (const s of senders.rows) {
    const m = emailSenderMetadata(s.metadata);
    const available = m?.verified && (s.external_account_id === CRM_UAT_EMAIL_ACCOUNT
      ? allowUat && m.fromEmail === CRM_UAT_EMAIL_FROM
      : await resolveEmailSenderAccount(s.id, m.revision));
    if (available)
      accounts.push({
        id: s.id,
        displayName: s.display_name,
        revision: m.revision,
        fromEmail: m.fromEmail,
      });
  }
  return {
    templates: versions.rows,
    accounts,
    deliveryEnabled: workEmailDeliveryEnabled(),
  };
}

export async function workEmailOptions(actor: WorkActor, boardId: string) {
  return workTx(async (c, t) => {
    await actorCurrent(c, actor);
    const board = await readWorkBoard(c, t, WP_UUID.parse(boardId), actor);
    if (board.document.archived)
      throw new WorkError(409, "Pipeline is archived");
    return approvedCampaignEmailOptions(c, crmCampaignUatEnabled());
  });
}

/** Campaign, typed audience, email queue and audit either all commit or all roll back. No SMTP here. */
export async function createWorkEmailCampaign(
  actor: WorkActor,
  boardId: string,
  raw: unknown,
) {
  boardId = WP_UUID.parse(boardId).toLowerCase();
  const input = workEmailInput.parse(raw);
  const key = `work-email-manual:${actor.id}:${input.requestId}`;
  const hash = createHash("sha256")
    .update(JSON.stringify({ boardId, ...input }))
    .digest("hex");
  return workTx(async (c, t) => {
    const rows = await audience(c, t, actor, boardId, input.cards, true);
    const board = await readWorkBoard(c, t, boardId, actor, true);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      key,
    ]);
    const {
      rows: [old],
    } = await c.query(
      "SELECT id,name,metadata,total_count,queued_count,skipped_count FROM message_campaigns WHERE automation_key=$1",
      [key],
    );
    if (old) {
      if (old.metadata.requestHash !== hash)
        throw new WorkError(409, "Campaign request changed");
      return {
        data: { id: old.id, name: old.name },
        summary: {
          total: old.total_count,
          queued: old.queued_count,
          skipped: old.skipped_count,
        },
        deliveryEnabled: workEmailDeliveryEnabled(),
      };
    }
    const v = await approvedCampaignEmailBinding(
      c,
      input.templateVersionId,
      input.senderAccountId,
      input.senderRevision,
      crmCampaignUatEnabled(),
    );
    if (v.isUat && !rows.every(({ document }) => isWorkCampaignUatRecipient(document))) {
      throw new WorkError(409, "Staging test recipients are required");
    }
    const render=await prepareWorkEmailRenderer(v);
    const blocked = await c.query(
      "SELECT lower(email) AS email FROM external_contacts WHERE channel='email' AND is_blocked=true AND lower(email)=ANY($1::text[])",
      [rows.map((r) => campaignEmailMailbox(r.document.email)).filter(Boolean)],
    );
    const blockedSet = new Set(blocked.rows.map((r) => r.email));
    const seen = new Set<string>();
    const recipients = [];
    for (const row of rows) {
      const email = campaignEmailMailbox(row.document.email);
      let reason = !email
        ? "no_email"
        : blockedSet.has(email)
          ? "contact_blocked"
          : seen.has(email)
            ? "duplicate_recipient"
            : null;
      if (email) seen.add(email);
      let content: Awaited<ReturnType<typeof rendered>> | null = null;
      if (!reason) {
        try {
          content = await rendered(v, row.document, board.document,render);
        } catch (e) {
          if (
            (e as any)?.code?.startsWith("EMAIL_TEMPLATE") ||
            (e as any)?.code === "EMAIL_SUBJECT_INVALID"
          )
            reason = "template_variables_missing";
          else throw e;
        }
      }
      recipients.push({ row, email, reason, content });
    }
    const queued = recipients.filter((r) => !r.reason).length;
    const {
      rows: [campaign],
    } = await c.query(
      `INSERT INTO message_campaigns(name,channel,source_entity_type,automation_key,template_id,status,created_by_id,total_count,queued_count,skipped_count,metadata)
      VALUES($1,'email','work',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,name`,
      [
        input.name ?? `${v.name} · ${rows.length}`,
        key,
        v.template_id,
        queued ? "queued" : "completed",
        actor.id,
        rows.length,
        queued,
        rows.length - queued,
        JSON.stringify({
          requestHash: hash,
          tenantId: t,
          boardId,
          templateVersionId: input.templateVersionId,
          senderAccountId: input.senderAccountId,
          senderRevision: input.senderRevision,
        }),
      ],
    );
    for (const [i, r] of recipients.entries()) {
      const ref = {
        schemaVersion: 1,
        tenantId: t,
        boardId,
        cardId: r.row.document.id,
        revision: r.row.revision,
      };
      const {
        rows: [recipient],
      } = await c.query(
        `INSERT INTO message_campaign_recipients(campaign_id,entity_type,entity_id,recipient_key,display_name,email_address,status,error_code,channel_account_id,source_snapshot)
        VALUES($1,'work',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [
          campaign.id,
          i + 1,
          `work:${t}:${boardId}:${r.row.document.id}`,
          r.row.document.contactName || r.row.document.title,
          r.email,
          r.reason ? "skipped" : "queued",
          r.reason,
          input.senderAccountId,
          JSON.stringify(ref),
        ],
      );
      if (r.content) {
        const {
          rows: [q],
        } = await c.query(
          `INSERT INTO email_queue(to_email,subject,html_body,text_body,status,sender_account_id,sender_revision,template_version_id,idempotency_key)
          VALUES($1,$2,$3,$4,'pending',$5,$6,$7,$8) RETURNING id`,
          [
            r.email,
            r.content.subject,
            r.content.html,
            r.content.text,
            input.senderAccountId,
            input.senderRevision,
            input.templateVersionId,
            `work-email:${recipient.id}`,
          ],
        );
        await c.query(
          "UPDATE message_campaign_recipients SET email_queue_id=$2 WHERE id=$1",
          [recipient.id, q.id],
        );
      }
    }
    await c.query(
      "INSERT INTO audit_logs(user_id,action,resource,resource_id,changes) VALUES($1,'message_campaign.create','message_campaign',$2,$3)",
      [
        actor.id,
        campaign.id,
        JSON.stringify({
          channel: "email",
          entityType: "work",
          totalCount: rows.length,
          queuedCount: queued,
          skippedCount: rows.length - queued,
        }),
      ],
    );
    return {
      data: campaign,
      summary: { total: rows.length, queued, skipped: rows.length - queued },
      deliveryEnabled: workEmailDeliveryEnabled(),
    };
  });
}

/** Invoked at the existing SMTP boundary, after DNS/sender checks and before DATA. */
export async function validateWorkEmailQueueItem(
  queueId: number,
): Promise<boolean> {
  try {
    return await workTx(async (c, t) => {
      const {
        rows: [q],
      } = await c.query(
        `SELECT q.*,r.email_address,r.source_snapshot,r.channel_account_id,c.created_at AS campaign_created_at,c.metadata,c.template_id AS campaign_template_id,c.created_by_id,c.status AS campaign_status
      FROM email_queue q JOIN message_campaign_recipients r ON r.email_queue_id=q.id AND q.idempotency_key='work-email:'||r.id::text
      JOIN message_campaigns c ON c.id=r.campaign_id WHERE q.id=$1 AND c.channel='email' AND c.source_entity_type='work' AND r.entity_type='work'`,
        [queueId],
      );
      if (
        !q ||
        !["queued", "running"].includes(q.campaign_status) ||
        q.attachments !== null
      )
        return false;
      const age = Date.now() - new Date(q.campaign_created_at).getTime();
      if (!Number.isFinite(age) || age < -60_000 || age > 86400_000)
        return false;
      const ref = refSchema.parse(q.source_snapshot);
      if (
        ref.tenantId !== t ||
        q.metadata.tenantId !== t ||
        q.metadata.boardId !== ref.boardId
      )
        return false;
      const {
        rows: [user],
      } = await c.query(`SELECT id,role,branch_id AS "branchId" FROM users WHERE id=$1`, [
        q.created_by_id,
      ]);
      if (!user) return false;
      const [row] = await audience(c, t, user, ref.boardId, [
        { id: ref.cardId, revision: ref.revision },
      ]);
      const board = await readWorkBoard(c, t, ref.boardId, user);
      if (
        campaignEmailMailbox(row.document.email) !== q.to_email ||
        q.to_email !== q.email_address ||
        q.metadata.senderAccountId !== q.sender_account_id ||
        q.channel_account_id !== q.sender_account_id ||
        q.metadata.senderRevision !== q.sender_revision ||
        q.metadata.templateVersionId !== q.template_version_id
      )
        return false;
      const blocked = await c.query(
        "SELECT 1 FROM external_contacts WHERE channel='email' AND is_blocked=true AND lower(email)=$1 LIMIT 1",
        [q.to_email],
      );
      if (blocked.rowCount) return false;
      const v = await approvedCampaignEmailBinding(
        c,
        q.template_version_id,
        q.sender_account_id,
        q.sender_revision,
      );
      if (v.template_id !== q.campaign_template_id) return false;
      const current = await rendered(v, row.document, board.document);
      return (
        current.subject === q.subject &&
        current.html === q.html_body &&
        current.text === q.text_body
      );
    });
  } catch {
    return false;
  }
}
