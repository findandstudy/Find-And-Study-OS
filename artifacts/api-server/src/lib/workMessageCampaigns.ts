import { createHash } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { AuthUser } from "./auth";
import {
  workTx,
  readWorkBoard,
  assertWorkRevision,
  WorkError,
  WP_UUID,
  type WorkActor,
  type WorkCard,
  canUseWorkBoard,
  workPipelineTenant,
} from "./workPipelines";
import { STAFF_ROLES } from "./roles";
import { toE164 } from "./inbox/phone";
import {
  CRM_UAT_WHATSAPP_ACCOUNT,
  CRM_UAT_WHATSAPP_TEMPLATE,
  crmCampaignUatEnabled,
  isWorkCampaignUatRecipient,
} from "./inbox/crmCampaignUat";
import { resolveApprovedZernioTemplate } from "./inbox/zernioTemplates";
import {
  sendPipelineWhatsAppSnapshot,
  WhatsAppTemplateSendError,
} from "./inbox/startWhatsAppTemplate";

export const workCampaignInput = z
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
    templateId: z.number().int().positive(),
    channelAccountId: z.number().int().positive(),
  })
  .strict()
  .refine(
    (v) => new Set(v.cards.map((c) => c.id)).size === v.cards.length,
    "Duplicate records",
  );
const snapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    tenantId: WP_UUID,
    boardId: WP_UUID,
    cardId: WP_UUID,
    revision: z.number().int().positive(),
  })
  .strict();

export async function actorCurrent(c: PoolClient, actor: WorkActor) {
  const r = await c.query(
    "SELECT id,role FROM users WHERE id=$1 AND is_active=true AND deleted_at IS NULL",
    [actor.id],
  );
  if (
    !r.rows[0] ||
    r.rows[0].role !== actor.role ||
    !STAFF_ROLES.includes(actor.role)
  )
    throw new WorkError(403, "Internal active team membership required");
}
export async function audience(
  c: PoolClient,
  tenant: string,
  actor: WorkActor,
  boardId: string,
  cards: { id: string; revision: number }[],
  lock = false,
) {
  await actorCurrent(c, actor);
  const board = await readWorkBoard(c, tenant, boardId, actor, lock);
  if (board.document.archived) throw new WorkError(409, "Pipeline is archived");
  const result = await c.query<{ document: WorkCard; revision: number }>(
    `SELECT document,revision FROM local_work_pipelines.cards WHERE tenant_id=$1 AND board_id=$2 AND id=ANY($3::uuid[]) AND document->>'removedAt' IS NULL ORDER BY id ${lock ? "FOR SHARE" : ""}`,
    [tenant, boardId, cards.map((c) => c.id)],
  );
  if (result.rows.length !== cards.length)
    throw new WorkError(404, "Selected records unavailable");
  const byId = new Map(result.rows.map((r) => [r.document.id, r]));
  return cards.map((selected) => {
    const row = byId.get(selected.id)!;
    assertWorkRevision(row.revision, selected.revision);
    return row;
  });
}

/** Durable manual campaign. UUIDs stay in typed scope references, never cast to CRM IDs.
 * The legacy integer entity_id is a campaign-local ordinal for work recipients only. */
export async function createWorkMessageCampaign(
  actor: WorkActor,
  boardId: string,
  raw: unknown,
  verifyApproval = resolveApprovedZernioTemplate,
) {
  boardId = WP_UUID.parse(boardId).toLowerCase();
  const input = workCampaignInput.parse(raw);
  const hash = createHash("sha256")
    .update(JSON.stringify({ boardId, ...input }))
    .digest("hex");
  const key = `work-manual:${actor.id}:${input.requestId}`;
  const preflight = await workTx(async (c, t) => {
    const rows = await audience(c, t, actor, boardId, input.cards);
    const template = (
      await c.query(
        "SELECT name,external_template_name,language FROM message_templates WHERE id=$1 AND is_active=true AND channel IN ('whatsapp','all') AND lower(approval_status)='approved'",
        [input.templateId],
      )
    ).rows[0];
    const account = (
      await c.query(
        "SELECT external_account_id FROM channel_accounts WHERE id=$1 AND channel='whatsapp' AND provider='zernio' AND is_active=true",
        [input.channelAccountId],
      )
    ).rows[0];
    if (!template?.external_template_name || !account?.external_account_id)
      throw new WorkError(409, "Active approved template and sender required");
    const testAccount = account.external_account_id === CRM_UAT_WHATSAPP_ACCOUNT;
    const testTemplate = template.external_template_name === CRM_UAT_WHATSAPP_TEMPLATE;
    const isUat = testAccount || testTemplate;
    if (isUat && (!testAccount || !testTemplate || !crmCampaignUatEnabled()
      || !rows.every(({ document }) => isWorkCampaignUatRecipient(document)))) {
      throw new WorkError(409, "Test campaigns require the staging test sender, template and recipients");
    }
    return { template, account, isUat };
  });
  // No database locks are held while checking provider-side approval.
  if (!preflight.isUat) {
    const available = await verifyApproval({
      externalAccountId: preflight.account.external_account_id,
      templateName: preflight.template.external_template_name,
      preferredLanguage: preflight.template.language,
    });
    if (!available.ok)
      throw new WorkError(409, "Template not approved for selected sender");
  }
  return workTx(async (c, t) => {
    const rows = await audience(c, t, actor, boardId, input.cards, true);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      key,
    ]);
    const existing = await c.query(
      "SELECT id,name,total_count,queued_count,skipped_count,metadata FROM message_campaigns WHERE automation_key=$1",
      [key],
    );
    if (existing.rows[0]) {
      const x = existing.rows[0];
      if (x.metadata.requestHash !== hash)
        throw new WorkError(409, "Campaign request changed");
      return {
        data: { id: x.id, name: x.name },
        summary: {
          total: x.total_count,
          queued: x.queued_count,
          skipped: x.skipped_count,
        },
      };
    }
    const templates = await c.query(
      "SELECT name,external_template_name,language FROM message_templates WHERE id=$1 AND is_active=true AND channel IN ('whatsapp','all') AND lower(approval_status)='approved'",
      [input.templateId],
    );
    const template = templates.rows[0];
    if (!template?.external_template_name)
      throw new WorkError(409, "Approved template required");
    const accounts = await c.query(
      "SELECT external_account_id FROM channel_accounts WHERE id=$1 AND channel='whatsapp' AND provider='zernio' AND is_active=true",
      [input.channelAccountId],
    );
    if (!accounts.rows[0]?.external_account_id)
      throw new WorkError(409, "Active WhatsApp sender required");
    if (
      template.external_template_name !==
        preflight.template.external_template_name ||
      template.language !== preflight.template.language ||
      accounts.rows[0].external_account_id !==
        preflight.account.external_account_id
    )
      throw new WorkError(409, "Template or sender changed");
    if (preflight.isUat && (!crmCampaignUatEnabled()
      || !rows.every(({ document }) => isWorkCampaignUatRecipient(document)))) {
      throw new WorkError(409, "Staging test recipients are required");
    }
    const seen = new Set<string>();
    const recipients = rows.map((row, index) => {
      const phone = row.document.phone.trim().startsWith("+")
        ? toE164(row.document.phone)
        : null;
      const reason = !phone
        ? "no_phone"
        : seen.has(phone)
          ? "duplicate_recipient"
          : null;
      if (phone) seen.add(phone);
      return {
        ordinal: index + 1,
        row,
        phone,
        reason,
        snapshot: {
          schemaVersion: 1,
          tenantId: t,
          boardId,
          cardId: row.document.id,
          revision: row.revision,
        },
      };
    });
    const queued = recipients.filter((r) => !r.reason).length;
    const name = input.name ?? `${template.name} · ${rows.length}`;
    const created = await c.query(
      `INSERT INTO message_campaigns(name,channel,source_entity_type,automation_key,template_id,status,created_by_id,total_count,queued_count,skipped_count,metadata) VALUES($1,'whatsapp','work',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,name`,
      [
        name,
        key,
        input.templateId,
        queued ? "queued" : "completed",
        actor.id,
        rows.length,
        queued,
        rows.length - queued,
        JSON.stringify({
          requestHash: hash,
          channelAccountId: input.channelAccountId,
          boardId,
          tenantId: t,
        }),
      ],
    );
    const campaign = created.rows[0];
    for (const r of recipients)
      await c.query(
        `INSERT INTO message_campaign_recipients(campaign_id,entity_type,entity_id,recipient_key,display_name,phone_e164,status,error_code,channel_account_id,source_snapshot) VALUES($1,'work',$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          campaign.id,
          r.ordinal,
          `work:${t}:${boardId}:${r.row.document.id}`,
          r.row.document.contactName || r.row.document.title,
          r.phone,
          r.reason ? "skipped" : "queued",
          r.reason,
          input.channelAccountId,
          JSON.stringify(r.snapshot),
        ],
      );
    await c.query(
      "INSERT INTO audit_logs(user_id,action,resource,resource_id,changes) VALUES($1,'message_campaign.create','message_campaign',$2,$3)",
      [
        actor.id,
        campaign.id,
        JSON.stringify({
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
    };
  });
}

export async function sendWorkCampaignRecipient(
  input: {
    actor: AuthUser;
    recipientId: number;
    templateId: number;
    channelAccountId: number;
    phone: string;
    snapshot: unknown;
    createdAt: Date | string;
  },
  deliver = sendPipelineWhatsAppSnapshot,
) {
  const age = Date.now() - new Date(input.createdAt).getTime();
  if (!Number.isFinite(age) || age < -60_000 || age > 86400_000)
    throw new WhatsAppTemplateSendError(409, "work_campaign_expired");
  const parsed = snapshotSchema.safeParse(input.snapshot);
  if (!parsed.success)
    throw new WhatsAppTemplateSendError(409, "pipeline_contact_scope_changed");
  const ref = parsed.data;
  const resolve = () =>
    workTx(async (c, t) => {
      if (t !== ref.tenantId) throw new WorkError(404, "Recipient unavailable");
      const [row] = await audience(c, t, input.actor, ref.boardId, [
        { id: ref.cardId, revision: ref.revision },
      ]);
      if (toE164(row.document.phone) !== input.phone)
        throw new WorkError(409, "Recipient phone changed");
      const blocked = await c.query(
        "SELECT 1 FROM external_contacts WHERE channel='whatsapp' AND phone_e164=$1 AND is_blocked=true LIMIT 1",
        [input.phone],
      );
      if (blocked.rowCount) throw new WorkError(409, "Contact is blocked");
      return row.document;
    });
  try {
    const card = await resolve();
    return await deliver({
      actor: input.actor,
      noticeId: input.recipientId,
      sourceKind: "work_campaign",
      recipientKey: `work:${ref.tenantId}:${ref.boardId}:${ref.cardId}`,
      phone: input.phone,
      name: card.contactName || card.title,
      templateId: input.templateId,
      channelAccountId: input.channelAccountId,
      contact: card.source?.conversationId
        ? { kind: "workConversation", id: card.source.conversationId }
        : null,
      context: {
        recipientName: card.contactName || card.title,
        studentName: card.contactName || card.title,
        firstName: (card.contactName || card.title).split(/\s+/)[0],
        lastName: (card.contactName || card.title)
          .split(/\s+/)
          .slice(1)
          .join(" "),
        recordName: card.title,
        recordId: card.id,
      },
      beforeSend: async () => {
        await resolve();
      },
    });
  } catch (error) {
    if (error instanceof WorkError)
      throw new WhatsAppTemplateSendError(
        409,
        "pipeline_contact_scope_changed",
      );
    throw error;
  }
}

/** Revalidate current board membership before exposing a frozen work audience.
 * One scoped query for the bounded campaign page; no per-recipient lookups. */
export async function visibleWorkCampaignIds(
  actor: WorkActor,
  campaigns: { id: number; sourceEntityType: string; metadata: unknown }[],
) {
  const refs = campaigns
    .filter((c) => c.sourceEntityType === "work")
    .flatMap((c) => {
      const parsed = z
        .object({ tenantId: WP_UUID, boardId: WP_UUID })
        .safeParse(c.metadata);
      return parsed.success ? [{ id: c.id, ...parsed.data }] : [];
    });
  if (!refs.length || !workPipelineTenant()) return new Set<number>();
  return workTx(async (c, t) => {
    await actorCurrent(c, actor);
    const candidates = refs.filter((r) => r.tenantId === t);
    if (!candidates.length) return new Set<number>();
    const rows = await c.query(
      "SELECT id,document FROM local_work_pipelines.boards WHERE tenant_id=$1 AND id=ANY($2::uuid[])",
      [t, [...new Set(candidates.map((r) => r.boardId))]],
    );
    const visible = new Set(
      rows.rows
        .filter((r) => canUseWorkBoard(actor, r.document))
        .map((r) => r.id),
    );
    return new Set(
      candidates.filter((r) => visible.has(r.boardId)).map((r) => r.id),
    );
  });
}
