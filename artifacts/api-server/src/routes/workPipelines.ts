import { crmAction } from "../lib/auth";
import { getSession, getSessionId } from "../lib/replitAuth";
import { actorCurrent, createWorkMessageCampaign } from "../lib/workMessageCampaigns";
import { listCampaignChannels } from "../lib/inbox/campaignChannels";
import { createWorkEmailCampaign, workEmailOptions } from "../lib/workEmailCampaigns";
import {emailAutomationHumanAllowed} from "../lib/notifications/emailAutomationPolicy";
import {configurePipelineNotice} from "../lib/notifications/pipelineNoticeConfiguration";
import { bulkUpdateWorkCards, workConversationState, updateWorkCard } from "../lib/workPipelineInbox";
import { readPipelineNoticeHistory } from "../lib/notifications/pipelineNoticeHistory";
import {
  changeWorkActivity,
  workActivityDashboard,
} from "../lib/workPipelineActivity";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  exportWorkRecords,
  importWorkRecords,
} from "../lib/workPipelineTransfer";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireAuth, requireRole } from "../lib/auth";
import { STAFF_ROLES } from "../lib/roles";
import { resolveAgentFeatures } from "../lib/agentFeatures";
import {
  workPipelineTenant,
  workTx,
  withWorkRequest,
  WorkError,
  workBoardInput,
  workCardInput,
  readWorkBoard,
  isWorkAdmin,
  canManageAllWorkBranches,
  canUseWorkBoard,
  validateWorkMembers,
  workBoardBranch,
  assertWorkRevision,
  event,
  WP_UUID,
  type WorkBoard,
  type WorkCard,
} from "../lib/workPipelines";

const router: IRouter = Router();
router.use(
  "/work-pipelines",
  requireAuth,
  requireRole(...STAFF_ROLES),
  (req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.apiTokenAuth || req.headers.authorization !== undefined) {
      res.status(403).json({ error: "Internal session required" });
      return;
    }
    next();
  },
);
const wrap = (fn: any) => async (req: any, res: any) => {
  try {
    await withWorkRequest(req, () => fn(req, res));
  } catch (e: any) {
    const status =
      e instanceof WorkError
        ? e.status
        : e instanceof z.ZodError
          ? 400
          : e.code === "23505"
            ? 409
            : 503;
    res.status(status).json({
      error:
        status === 503
          ? "Pipeline service unavailable"
          : e instanceof z.ZodError
            ? e.issues.map((x: any) => x.message).join("; ")
            : e.code === "23505"
              ? "This source is already connected to another pipeline"
              : e.message,
    });
  }
};
const requireWorkCampaignSession = async (req: Request) => {
  const sid = getSessionId(req);
  const session = sid ? await getSession(sid) : null;
  if (!session || session.originalSid || session.user.id !== req.user?.id) {
    throw new WorkError(403, "Internal non-impersonated session required");
  }
};
router.post("/work-pipelines/:id/message-campaigns", crmAction("dashboard.view"), wrap(async (req: any, res: any) => {
  await requireWorkCampaignSession(req);
  res.status(201).json(await createWorkMessageCampaign(req.user, req.params.id, req.body));
}));
router.get("/work-pipelines/:id/campaign-channels", crmAction("dashboard.view"), wrap(async (req: Request<{ id: string }>, res: Response) => {
  res.setHeader("Cache-Control", "private, no-store");
  await requireWorkCampaignSession(req);
  await workTx(async (c, tenant) => {
    await actorCurrent(c, req.user!);
    const board = await readWorkBoard(c, tenant, WP_UUID.parse(req.params.id), req.user!);
    if (board.document.archived) throw new WorkError(409, "Pipeline is archived");
  });
  res.json({ channels: await listCampaignChannels() });
}));
router.get("/work-pipelines/:id/email-campaign-options",crmAction("dashboard.view"),wrap(async(req:any,res:any)=>{
  await requireWorkCampaignSession(req);res.json(await workEmailOptions(req.user,req.params.id));
}));
router.post("/work-pipelines/:id/email-campaigns",crmAction("dashboard.view"),wrap(async(req:any,res:any)=>{
  await requireWorkCampaignSession(req);res.status(201).json(await createWorkEmailCampaign(req.user,req.params.id,req.body));
}));
router.get(
  "/work-pipelines/feature",
  crmAction("dashboard.view"),
  wrap(async (_req: any, res: any) =>
    res.json({ enabled: Boolean(workPipelineTenant()) }),
  ),
);
router.get(
  "/work-pipelines/options",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(
      await workTx(async (c, tenant) => {
        const people = await c.query(
          "SELECT id,trim(coalesce(first_name,'')||' '||coalesce(last_name,'')) AS name,role,branch_id AS \"branchId\" FROM users WHERE is_active=true AND deleted_at IS NULL AND role=ANY($1::text[]) AND ($2::boolean OR branch_id=$3) ORDER BY first_name,id LIMIT 500",
          [STAFF_ROLES, canManageAllWorkBranches(req.user!), req.user.branchId],
        );
        if (!isWorkAdmin(req.user))
          return { people: people.rows, sources: [], canManage: false };
        const branches = await c.query(
          "SELECT id,name FROM branches WHERE archived_at IS NULL AND ($1::boolean OR id=$2) ORDER BY name",
          [canManageAllWorkBranches(req.user!), req.user.branchId],
        );
        const channels = await c.query(
          "SELECT id,display_name AS name,channel FROM channel_accounts WHERE is_active=true AND $1::boolean ORDER BY id LIMIT 500", [canManageAllWorkBranches(req.user!)],
        );
        const embeds = await c.query(
          "SELECT id,name,slug FROM embed_widgets WHERE is_active=true AND mode='lead_form' AND $1::boolean ORDER BY id LIMIT 500", [canManageAllWorkBranches(req.user!)],
        );
        const forms = await c.query(
          "SELECT id,company_name,plan_tier,feature_overrides FROM agents g WHERE status='active' AND deleted_at IS NULL AND embed_token IS NOT NULL AND ($1::boolean OR EXISTS (SELECT 1 FROM agent_branches ab WHERE ab.agent_id=g.id AND ab.branch_id=$2)) ORDER BY id LIMIT 500",
          [canManageAllWorkBranches(req.user!), req.user.branchId],
        );
        const bindings = await c.query(
          "SELECT s.kind,s.source_key,s.board_id,b.document->>'name' AS board_name FROM local_work_pipelines.sources s JOIN local_work_pipelines.boards b ON b.tenant_id=s.tenant_id AND b.id=s.board_id WHERE s.tenant_id=$1 AND ($2::boolean OR (b.document->'branchId'=to_jsonb($3::int) AND s.kind='web' AND EXISTS (SELECT 1 FROM agent_branches ab JOIN agents g ON g.id=ab.agent_id AND g.deleted_at IS NULL AND g.status='active' WHERE ab.agent_id::text=s.source_key AND ab.branch_id=$3)))",
          [tenant, canManageAllWorkBranches(req.user!), req.user.branchId],
        );
        return {
          branches: branches.rows,
          bindings: bindings.rows,
          people: people.rows,
          canManage: true,
          sources: [
            ...channels.rows.map((r) => ({
              kind: "channel",
              key: String(r.id),
              label: `${r.name} (${r.channel})`,
            })),
            ...embeds.rows.map((r) => ({
              kind: "embed",
              key: String(r.id),
              label: `${r.name} / ${r.slug}`,
            })),
            ...forms.rows
              .filter(
                (r) =>
                  resolveAgentFeatures(r.plan_tier, r.feature_overrides)
                    .web_to_lead,
              )
              .map((r) => ({
                kind: "web",
                key: String(r.id),
                label: `Web-to-lead: ${r.company_name || r.id}`,
              })),
          ],
        };
      }),
    ),
  ),
);
router.get(
  "/work-pipelines",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(
      await workTx(async (c, t) => {
        const offset = z.coerce
          .number()
          .int()
          .min(0)
          .max(1000000)
          .parse(req.query.offset || 0);
        const q = z
          .string()
          .trim()
          .max(120)
          .parse(req.query.q || "");
        const ids =
          req.query.ids === undefined
            ? null
            : z
                .array(WP_UUID)
                .max(100)
                .parse(String(req.query.ids).split(",").filter(Boolean));
        const pageSize = ids ? 100 : 50;
        // Access is evaluated before search/ID filtering and pagination.
        const r = await c.query(
          `SELECT document,revision FROM local_work_pipelines.boards
           WHERE tenant_id=$1
             AND ($2::boolean OR document->>'createdBy'=$3 OR document->'memberIds' @> $4::jsonb)
             AND ($10::boolean OR document->'branchId'=to_jsonb($11::int))
             AND ($6='' OR document->>'name' ILIKE $7)
             AND ($8::uuid[] IS NULL OR id=ANY($8::uuid[]))
           ORDER BY (document->>'archived' IS NOT DISTINCT FROM 'true'), document->>'createdAt', id
           LIMIT $9 OFFSET $5`,
          [
            t,
            isWorkAdmin(req.user),
            String(req.user.id),
            JSON.stringify([req.user.id]),
            offset,
            q,
            `%${q}%`,
            ids,
            pageSize + 1,
            canManageAllWorkBranches(req.user), req.user.branchId ?? null,
          ],
        );
        return {
          items: r.rows.slice(0, pageSize),
          nextOffset: r.rows.length > pageSize ? offset + pageSize : null,
        };
      }),
    ),
  ),
);
async function sourceExists(c: any, req: Request, s: { kind: string; key: string }, branchId: number) {
  if (s.kind !== "web" && !canManageAllWorkBranches(req.user!))
    throw new WorkError(403, "Only central administrators can link shared sources");
  if (!/^[1-9]\d*$/.test(s.key) || !Number.isSafeInteger(Number(s.key)) || Number(s.key) > 2147483647) throw new WorkError(400, "Invalid source");
  const r = await c.query(
    s.kind === "channel"
      ? "SELECT id FROM channel_accounts WHERE id=$1 AND is_active=true FOR SHARE"
      : s.kind === "web"
        ? "SELECT id FROM agents g WHERE id=$1 AND status='active' AND deleted_at IS NULL AND embed_token IS NOT NULL AND EXISTS (SELECT 1 FROM agent_branches ab WHERE ab.agent_id=g.id AND ab.branch_id=$2 FOR SHARE) AND NOT EXISTS (SELECT 1 FROM agent_branches other WHERE other.agent_id=g.id AND other.branch_id<>$2) FOR SHARE"
        : "SELECT id FROM embed_widgets WHERE id=$1 AND mode='lead_form' AND is_active=true FOR SHARE",
    s.kind === "web" ? [Number(s.key), branchId] : [Number(s.key)],
  );
  if (!r.rowCount)
    throw new WorkError(
      400,
      "Source is not an active message account or lead form",
    );
}
router.get("/work-pipelines/:id/cards/:cardId/delivery-history", crmAction("dashboard.view"), wrap(async (req: any, res: any) => {
  const cardId = WP_UUID.parse(req.params.cardId);
  const items = await workTx(async (client, tenantId) => {
    const board = await readWorkBoard(client, tenantId, req.params.id, req.user);
    const { rowCount } = await client.query(
      "SELECT 1 FROM local_work_pipelines.cards WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND document->>'removedAt' IS NULL",
      [tenantId, board.document.id, cardId],
    );
    if (!rowCount) throw new WorkError(404, "Record not found");
    return readPipelineNoticeHistory(client, "work", { tenantId, boardId: board.document.id, cardId });
  });
  res.set("Cache-Control", "private, no-store");
  res.json({ items });
}));

router.post(
  "/work-pipelines",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) => {
    if (!isWorkAdmin(req.user))
      throw new WorkError(403, "Only admins create pipelines");
    const input = workBoardInput.parse(req.body.data);
    for(const stage of input.stages)for(const channel of ['email','whatsapp'] as const){const key=channel==='email'?'automaticEmail':'automaticMessage';try{stage[key]=await configurePipelineNotice(req,'work',channel,stage[key],null);}catch{throw new WorkError(400,'Invalid stage notification configuration');}}
    const result = await workTx(async (c, t) => {
      input.branchId = await workBoardBranch(c, req.user, input.branchId);
      await validateWorkMembers(c, input.memberIds, input.branchId);
      for (const s of input.sources) await sourceExists(c, req, s, input.branchId);
      const b: WorkBoard = {
        ...input,
        id: randomUUID(),
        createdBy: req.user.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        history: [event(req.user.id, "created", input.name)],
      };
      await c.query(
        "INSERT INTO local_work_pipelines.boards(tenant_id,id,document) VALUES($1,$2,$3)",
        [t, b.id, b],
      );
      for (const s of b.sources)
        await c.query(
          "INSERT INTO local_work_pipelines.sources VALUES($1,$2,$3,$4)",
          [t, s.kind, s.key, b.id],
        );
      return { document: b, revision: 1 };
    });
    res.status(201).json(result);
  }),
);
router.put(
  "/work-pipelines/:id",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) => {
    if (!isWorkAdmin(req.user))
      throw new WorkError(403, "Only admins manage pipelines");
    const input = workBoardInput.parse(req.body.data);
    res.json(
      await workTx(async (c, t) => {
        const old = await readWorkBoard(c, t, req.params.id, req.user, true);
        assertWorkRevision(old.revision, req.body.revision);
        for(const stage of input.stages)for(const channel of ['email','whatsapp'] as const){const key=channel==='email'?'automaticEmail':'automaticMessage';try{const previous=old.document.stages.find(x=>x.id===stage.id)?.[key];stage[key]=await configurePipelineNotice(req,'work',channel,stage[key]===undefined?previous:stage[key],previous);}catch{throw new WorkError(400,'Invalid stage notification configuration');}}
        if(old.document.stages.some(s=>!input.stages.some(x=>x.id===s.id)&&(s.automaticEmail?.enabled||s.automaticMessage?.enabled))&&!await emailAutomationHumanAllowed(req))throw new WorkError(403,'Human administrator required');
        input.branchId = await workBoardBranch(c, req.user, input.branchId, old.document);
        await validateWorkMembers(c, input.memberIds, input.branchId);
        for (const s of input.sources) await sourceExists(c, req, s, input.branchId);
        const invalid = await c.query(
          "SELECT id FROM local_work_pipelines.cards WHERE tenant_id=$1 AND board_id=$2 AND document->>'removedAt' IS NULL AND NOT(document->>'stageId'=ANY($3::text[])) LIMIT 1",
          [t, req.params.id, input.stages.map((s) => s.id)],
        );
        if (invalid.rowCount)
          throw new WorkError(409, "Move cards before removing their stage");
        const allowed = [old.document.createdBy, ...input.memberIds];
        const stranded = await c.query(
          "SELECT id FROM local_work_pipelines.cards WHERE tenant_id=$1 AND board_id=$2 AND document->>'removedAt' IS NULL AND ((document->>'assigneeId' IS NOT NULL AND NOT ((document->>'assigneeId')::int=ANY($3::int[]))) OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(document->'followUps','[]'::jsonb)) f WHERE f->>'completed'='false' AND NOT ((f->>'assigneeId')::int=ANY($3::int[])))) LIMIT 1",
          [t, req.params.id, allowed],
        );
        if (stranded.rowCount) throw new WorkError(409, "Reassign records and open follow-ups before removing a team member");
        const b = {
          ...old.document,
          ...input,
          updatedAt: new Date().toISOString(),
          history: [
            ...old.document.history,
            event(req.user.id, "settings", input.name),
          ],
        };
        await c.query(
          "UPDATE local_work_pipelines.boards SET document=$3,revision=revision+1 WHERE tenant_id=$1 AND id=$2",
          [t, b.id, b],
        );
        await c.query(
          "DELETE FROM local_work_pipelines.sources WHERE tenant_id=$1 AND board_id=$2",
          [t, b.id],
        );
        if (!b.archived)
          for (const s of b.sources)
            await c.query(
              "INSERT INTO local_work_pipelines.sources VALUES($1,$2,$3,$4)",
              [t, s.kind, s.key, b.id],
            );
        return { document: b, revision: old.revision + 1 };
      }),
    );
  }),
);
router.get(
  "/work-pipelines/:id/cards",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(
      await workTx(async (c, t) => {
        const board = await readWorkBoard(c, t, req.params.id, req.user);
        const offset = z.coerce
          .number()
          .int()
          .min(0)
          .max(1000000)
          .parse(req.query.offset || 0);
        const q = z
          .string()
          .max(200)
          .parse(req.query.q || "");
        const r = await c.query(
          "SELECT document,revision FROM local_work_pipelines.cards WHERE tenant_id=$1 AND board_id=$2 AND document->>'removedAt' IS NULL AND ($3='' OR document->>'title' ILIKE $4 OR document->>'contactName' ILIKE $4) ORDER BY document->>'createdAt' DESC,id LIMIT 201 OFFSET $5",
          [t, req.params.id, q, `%${q}%`, offset],
        );
        return {
          board,
          items: r.rows.slice(0, 200),
          nextOffset: r.rows.length > 200 ? offset + 200 : null,
        };
      }),
    ),
  ),
);
router.post(
  "/work-pipelines/:id/cards",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) => {
    const input = workCardInput.parse(req.body.data);
    res.status(201).json(
      await workTx(async (c, t) => {
        const { document: b } = await readWorkBoard(
          c,
          t,
          req.params.id,
          req.user,
          true,
        );
        if (b.archived) throw new WorkError(409, "Pipeline is archived");
        if (!b.stages.some((s) => s.id === input.stageId))
          throw new WorkError(400, "Invalid stage");
        if (input.assigneeId !== null) {
          await validateWorkMembers(c, [input.assigneeId], b.branchId);
          if (
            input.assigneeId !== b.createdBy &&
            !b.memberIds.includes(input.assigneeId)
          )
            throw new WorkError(400, "Assignee must belong to this pipeline");
        }
        const card: WorkCard = {
          ...input,
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          notes: [],
          history: [event(req.user.id, "created", input.title)],
        };
        await c.query(
          "INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document) VALUES($1,$2,$3,$4)",
          [t, b.id, card.id, card],
        );
        return { document: card, revision: 1 };
      }),
    );
  }),
);
router.put(
  "/work-pipelines/:id/cards/:cardId",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) => {
    WP_UUID.parse(req.params.cardId);
    const note = z.string().trim().max(5000).parse(req.body.note || "");
    res.json(await updateWorkCard(req.user, req.params.id, req.params.cardId,
      req.body.revision, req.body.data, note));
  }),
);
router.post(
  "/work-pipelines/:id/cards/bulk",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) => {
    res.json(await bulkUpdateWorkCards(req.user, req.params.id, req.body));
  }),
);
router.get("/work-pipelines/conversation/:conversationId", crmAction("dashboard.view"), wrap(async (req: any, res: any) => {
  const id = z.coerce.number().int().positive().parse(req.params.conversationId);
  res.json(await workConversationState(req.user, id));
}));
router.patch("/work-pipelines/:id/cards/:cardId", crmAction("dashboard.view"), wrap(async (req: any, res: any) => {
  WP_UUID.parse(req.params.cardId);
  res.json(await updateWorkCard(req.user, req.params.id, req.params.cardId,
    req.body.revision, req.body.patch, "", true));
}));
router.get(
  "/work-pipelines/dashboard",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(await workActivityDashboard(req.user)),
  ),
);
router.post(
  "/work-pipelines/:id/cards/:cardId/activity",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(
      await changeWorkActivity(
        req.user,
        req.params.id,
        req.params.cardId,
        req.body.revision,
        req.body.activity,
      ),
    ),
  ),
);
router.get(
  "/work-pipelines/:id/cards/:cardId",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) => {
    WP_UUID.parse(req.params.cardId);
    res.json(
      await workTx(async (c, t) => {
        await readWorkBoard(c, t, req.params.id, req.user);
        const r = await c.query(
          "SELECT document,revision FROM local_work_pipelines.cards WHERE tenant_id=$1 AND board_id=$2 AND id=$3 AND document->>'removedAt' IS NULL",
          [t, req.params.id, req.params.cardId],
        );
        if (!r.rowCount) throw new WorkError(404, "Card not found");
        return r.rows[0];
      }),
    );
  }),
);
router.get(
  "/work-pipelines/:id/transfer/export",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(await exportWorkRecords(req.user, req.params.id, req.query)),
  ),
);
router.post(
  "/work-pipelines/:id/transfer/preview",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(await importWorkRecords(req.user, req.params.id, req.body)),
  ),
);
router.post(
  "/work-pipelines/:id/transfer/import",
  crmAction("dashboard.view"),
  wrap(async (req: any, res: any) =>
    res.json(await importWorkRecords(req.user, req.params.id, req.body, true)),
  ),
);
export default router;
