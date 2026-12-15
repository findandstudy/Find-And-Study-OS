import { handleWriteAuthorityError, lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { sparsePartial } from "../lib/zodPatch";
import { Router, type IRouter, type Request, type ErrorRequestHandler } from "express";
import { z } from "zod";
import {
  aiBotsTable,
  channelAccountsTable,
  communicationPipelineAccountsTable,
  communicationPipelinesTable,
  db,
  knowledgeChunksTable,
  knowledgeSourcesTable,
} from "@workspace/db";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { requireAuth, requirePermission, requireRole } from "../lib/auth";
import { ADMIN_ROLES } from "../lib/roles";
import {
  aiAgentPatchRequiresSuperAdmin,
  aiAgentConfigPatchSchema,
  getAiAgentConfig,
  readLockedAiConfig,
  stripAlreadyEnabledAiAgentControls,
  writeAiAgentConfig,
} from "../lib/inbox/aiAgentConfig";
import { encryptConfig } from "../lib/encryption";

const router: IRouter = Router();

type RoutingTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
class RoutingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const routingError: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof RoutingError)) return next(error);
  res.status(error.status).json({ error: error.message });
};

// The default bot, receiving line and pipeline are shared settings. Serialize
// changes including the empty-set case, then validate against the locked state.
async function updateRouting<T>(req: Request, work: (tx: RoutingTx) => Promise<T>) {
  return db.transaction(async tx => {
    await lockWriteActor(tx, req, ["settings.view", "settings.edit"]);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ai-communication-routing'), 1)`);
    return work(tx);
  });
}

const slugSchema = z.string().trim().min(2).max(80).regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
const botCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: slugSchema,
  description: z.string().trim().max(500).nullish(),
  cloneFromBotId: z.number().int().positive().max(2147483647).nullish(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
const botUpdateSchema = sparsePartial(botCreateSchema.omit({ cloneFromBotId: true }));
const pipelineCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: slugSchema,
  description: z.string().trim().max(500).nullish(),
  aiBotId: z.number().int().positive().max(2147483647),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
const pipelineUpdateSchema = sparsePartial(pipelineCreateSchema);
const assignmentSchema = z.object({
  accounts: z.array(z.object({
    channelAccountId: z.number().int().positive().max(2147483647),
    canSend: z.boolean().default(false),
    canReceive: z.boolean().default(false),
    priority: z.union([z.literal(1), z.literal(2)]).nullable().optional(),
  })).max(2),
});

function botDto(row: typeof aiBotsTable.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    isDefault: row.isDefault,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

router.get("/ai-bots", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view"), async (_req, res) => {
  const rows = await db.select().from(aiBotsTable).orderBy(asc(aiBotsTable.name));
  res.json({ bots: rows.map(botDto) });
});

router.post("/ai-bots", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const parsed = botCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid AI bot", details: parsed.error.flatten() });
    return;
  }
  const input = parsed.data;
  const {row, initialConfig} = await updateRouting(req, async tx => {
    const existing = await tx.select({ id: aiBotsTable.id }).from(aiBotsTable);
    const makeDefault = input.isDefault === true || existing.length === 0;
    if (makeDefault && input.isActive === false) {
      throw new RoutingError(400, "The default AI bot must remain active");
    }
    const [cloneSource] = input.cloneFromBotId
      ? await tx.select({ id: aiBotsTable.id }).from(aiBotsTable).where(eq(aiBotsTable.id, input.cloneFromBotId)).for("update")
      : [];
    if (input.cloneFromBotId && !cloneSource) {
      throw new RoutingError(400, "Source AI bot not found");
    }
    const sourceConfig = await readLockedAiConfig(tx, input.cloneFromBotId ?? null);
    const initialConfig = {
      ...sourceConfig,
      externalAutoReplyEnabled: false,
      defaultOnForNew: false,
    };
    if (makeDefault) await tx.update(aiBotsTable).set({ isDefault: false });
    const [created] = await tx.insert(aiBotsTable).values({
      name: input.name,
      slug: input.slug,
      description: input.description ?? null,
      configEncrypted: JSON.stringify(encryptConfig(initialConfig)),
      isDefault: makeDefault,
      isActive: input.isActive !== false,
      createdById: req.user!.id,
    }).returning();

    if (input.cloneFromBotId) {
      const sourceRows = await tx
        .select()
        .from(knowledgeSourcesTable)
        .where(eq(knowledgeSourcesTable.aiBotId, input.cloneFromBotId));
      for (const source of sourceRows) {
        const [clonedSource] = await tx.insert(knowledgeSourcesTable).values({
          aiBotId: created.id,
          type: source.type,
          name: source.name,
          config: source.config,
          isActive: source.isActive,
          status: source.status,
          lastSyncedAt: source.lastSyncedAt,
        }).returning({ id: knowledgeSourcesTable.id });
        const chunks = await tx
          .select()
          .from(knowledgeChunksTable)
          .where(eq(knowledgeChunksTable.sourceId, source.id));
        if (chunks.length > 0) {
          await tx.insert(knowledgeChunksTable).values(chunks.map((chunk) => ({
            sourceId: clonedSource.id,
            content: chunk.content,
            embedding: chunk.embedding,
            tokenCount: chunk.tokenCount,
            chunkIndex: chunk.chunkIndex,
            metadata: chunk.metadata,
          })));
        }
      }
    }
    await writeAuditInTransaction(tx, req.user!.id, "create_ai_bot", "ai_bot", created.id, { slug: created.slug }, req.ip);
    return { row: created, initialConfig };
  });

  res.status(201).json({ bot: botDto(row), config: initialConfig });
});

router.patch("/ai-bots/:id", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const parsed = botUpdateSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647 || !parsed.success) {
    res.status(400).json({ error: "Invalid AI bot update" });
    return;
  }
  const row = await updateRouting(req, async tx => {
    const [existing] = await tx.select().from(aiBotsTable).where(eq(aiBotsTable.id, id)).for("update");
    if (!existing) {
      throw new RoutingError(404, "AI bot not found");
    }
    const input = parsed.data;
    if (existing.isDefault && input.isDefault === false) {
      throw new RoutingError(400, "Choose another default bot before removing this default");
    }
    if (input.isActive === true && !existing.isActive && req.user!.role !== "super_admin") {
      const saved = await readLockedAiConfig(tx, id);
      if (saved.externalAutoReplyEnabled || saved.defaultOnForNew) throw new WriteAuthorityChanged();
    }
    const willBeDefault = input.isDefault ?? existing.isDefault;
    const willBeActive = input.isActive ?? existing.isActive;
    if (willBeDefault && !willBeActive) {
      throw new RoutingError(400, "The default AI bot must remain active");
    }
    if (!willBeActive) {
      const [activePipeline] = await tx
        .select({ id: communicationPipelinesTable.id })
        .from(communicationPipelinesTable)
        .where(and(
          eq(communicationPipelinesTable.aiBotId, id),
          eq(communicationPipelinesTable.isActive, true),
        ));
      if (activePipeline) {
        throw new RoutingError(409, "Disable this AI bot's communication pipelines first");
      }
    }
    if (input.isDefault === true) {
      await tx.update(aiBotsTable).set({ isDefault: false }).where(ne(aiBotsTable.id, id));
    }
    const [updated] = await tx.update(aiBotsTable).set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      ...(input.description !== undefined ? { description: input.description ?? null } : {}),
      ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      updatedAt: new Date(),
    }).where(eq(aiBotsTable.id, id)).returning();
    const auditResult = updated;
    await writeAuditInTransaction(tx, req.user!.id, "update_ai_bot", "ai_bot", id, { slug: auditResult.slug }, req.ip);
    return auditResult;
  });

  res.json({ bot: botDto(row) });
});

router.get("/ai-bots/:id/config", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const [bot] = Number.isInteger(id) && id > 0 && id <= 2147483647
    ? await db.select({ id: aiBotsTable.id }).from(aiBotsTable).where(eq(aiBotsTable.id, id))
    : [];
  if (!bot) {
    res.status(404).json({ error: "AI bot not found" });
    return;
  }
  res.json({ config: await getAiAgentConfig(id) });
});

router.put("/ai-bots/:id/config", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const parsed = aiAgentConfigPatchSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647 || !parsed.success) {
    res.status(400).json({ error: "Invalid AI bot config", details: parsed.success ? undefined : parsed.error.flatten() });
    return;
  }
  try {
    const config = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["settings.view", "settings.edit"]);
      const [bot] = await tx.select({ id: aiBotsTable.id }).from(aiBotsTable)
        .where(eq(aiBotsTable.id, id)).for("update");
      if (!bot) throw new RoutingError(404, "AI bot not found");
      const current = await readLockedAiConfig(tx, id);
      const isSuperAdmin = req.user!.role === "super_admin";
      if (!isSuperAdmin && aiAgentPatchRequiresSuperAdmin(current, parsed.data)) {
        throw new RoutingError(403, "Super Admin approval is required to enable AI automation");
      }
      const patch = isSuperAdmin ? parsed.data : stripAlreadyEnabledAiAgentControls(current, parsed.data);
      const saved = await writeAiAgentConfig(patch, id, tx);
      await writeAuditInTransaction(tx, req.user!.id, "update_ai_bot_config", "ai_bot", id, {
        enabled: saved.enabled, externalAutoReplyEnabled: saved.externalAutoReplyEnabled,
        defaultOnForNew: saved.defaultOnForNew, model: saved.model,
      }, req.ip);
      return saved;
    });
    res.json({ config });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: "Invalid AI bot config", details: error.flatten() });
      return;
    }
    throw error;
  }
});

router.get("/ai-bots/channel-accounts", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view"), async (_req, res) => {
  const accounts = await db
    .select({
      id: channelAccountsTable.id,
      displayName: channelAccountsTable.displayName,
      provider: channelAccountsTable.provider,
      status: channelAccountsTable.status,
      isActive: channelAccountsTable.isActive,
      isDefault: channelAccountsTable.isDefault,
      lastSeenAt: channelAccountsTable.lastSeenAt,
    })
    .from(channelAccountsTable)
    .where(eq(channelAccountsTable.channel, "whatsapp"))
    .orderBy(asc(channelAccountsTable.displayName));
  res.json({ accounts });
});

router.get("/communication-pipelines", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view"), async (_req, res) => {
  const rows = await db.select().from(communicationPipelinesTable).orderBy(asc(communicationPipelinesTable.name));
  const assignments = await db
    .select({
      pipelineId: communicationPipelineAccountsTable.pipelineId,
      channelAccountId: communicationPipelineAccountsTable.channelAccountId,
      canSend: communicationPipelineAccountsTable.canSend,
      canReceive: communicationPipelineAccountsTable.canReceive,
      priority: communicationPipelineAccountsTable.priority,
      displayName: channelAccountsTable.displayName,
      channel: channelAccountsTable.channel,
      isActive: channelAccountsTable.isActive,
    })
    .from(communicationPipelineAccountsTable)
    .innerJoin(channelAccountsTable, eq(channelAccountsTable.id, communicationPipelineAccountsTable.channelAccountId))
    .orderBy(asc(communicationPipelineAccountsTable.priority));
  res.json({
    pipelines: rows.map((row) => ({
      ...row,
      accounts: assignments.filter((assignment) => assignment.pipelineId === row.id),
    })),
  });
});

router.post("/communication-pipelines", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const parsed = pipelineCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid communication pipeline", details: parsed.error.flatten() });
    return;
  }
  const input = parsed.data;
  const [row] = await updateRouting(req, async tx => {
    const [bot] = await tx
      .select({ id: aiBotsTable.id, isActive: aiBotsTable.isActive })
      .from(aiBotsTable)
      .where(eq(aiBotsTable.id, input.aiBotId));
    if (!bot) {
      throw new RoutingError(400, "AI bot not found");
    }
    const existing = await tx.select({ id: communicationPipelinesTable.id }).from(communicationPipelinesTable);
    const makeDefault = input.isDefault === true || existing.length === 0;
    const willBeActive = input.isActive !== false;
    if (makeDefault && !willBeActive) {
      throw new RoutingError(400, "The default communication pipeline must remain active");
    }
    if (willBeActive && !bot.isActive) {
      throw new RoutingError(400, "An active communication pipeline requires an active AI bot");
    }
    if (makeDefault) await tx.update(communicationPipelinesTable).set({ isDefault: false });
    const auditResult = await (tx.insert(communicationPipelinesTable).values({
      name: input.name,
      slug: input.slug,
      description: input.description ?? null,
      aiBotId: input.aiBotId,
      isDefault: makeDefault,
      isActive: input.isActive !== false,
      createdById: req.user!.id,
    }).returning());
    await writeAuditInTransaction(tx, req.user!.id, "create_communication_pipeline", "communication_pipeline", auditResult[0].id, { slug: auditResult[0].slug }, req.ip);
    return auditResult;
  });

  res.status(201).json({ pipeline: row });
});

router.patch("/communication-pipelines/:id", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const parsed = pipelineUpdateSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647 || !parsed.success) {
    res.status(400).json({ error: "Invalid communication pipeline update" });
    return;
  }
  const row = await updateRouting(req, async tx => {
    const [existing] = await tx.select().from(communicationPipelinesTable).where(eq(communicationPipelinesTable.id, id)).for("update");
    if (!existing) {
      throw new RoutingError(404, "Communication pipeline not found");
    }
    if (existing.isDefault && parsed.data.isDefault === false) {
      throw new RoutingError(400, "Choose another default pipeline before removing this default");
    }
    const willBeDefault = parsed.data.isDefault ?? existing.isDefault;
    const willBeActive = parsed.data.isActive ?? existing.isActive;
    if (willBeDefault && !willBeActive) {
      throw new RoutingError(400, "The default communication pipeline must remain active");
    }
    const targetBotId = parsed.data.aiBotId ?? existing.aiBotId;
    const [bot] = await tx
      .select({ id: aiBotsTable.id, isActive: aiBotsTable.isActive })
      .from(aiBotsTable)
      .where(eq(aiBotsTable.id, targetBotId));
    if (!bot) {
      throw new RoutingError(400, "AI bot not found");
    }
    if (willBeActive && !bot.isActive) {
      throw new RoutingError(400, "An active communication pipeline requires an active AI bot");
    }
    if (parsed.data.isDefault === true) {
      await tx.update(communicationPipelinesTable).set({ isDefault: false }).where(ne(communicationPipelinesTable.id, id));
    }
    const [updated] = await tx.update(communicationPipelinesTable).set({
      ...parsed.data,
      description: parsed.data.description === undefined ? existing.description : parsed.data.description ?? null,
      updatedAt: new Date(),
    }).where(eq(communicationPipelinesTable.id, id)).returning();
    const auditResult = updated;
    await writeAuditInTransaction(tx, req.user!.id, "update_communication_pipeline", "communication_pipeline", id, { slug: auditResult.slug }, req.ip);
    return auditResult;
  });

  res.json({ pipeline: row });
});

router.put("/communication-pipelines/:id/accounts", requireAuth, requireRole(...ADMIN_ROLES), requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const parsed = assignmentSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647 || !parsed.success) {
    res.status(400).json({ error: "Invalid pipeline account assignments", details: parsed.success ? undefined : parsed.error.flatten() });
    return;
  }
  await updateRouting(req, async tx => {
    const [pipeline] = await tx.select({ id: communicationPipelinesTable.id }).from(communicationPipelinesTable).where(eq(communicationPipelinesTable.id, id)).for("update");
    if (!pipeline) {
      throw new RoutingError(404, "Communication pipeline not found");
    }
    const accounts = parsed.data.accounts;
    if (new Set(accounts.map((account) => account.channelAccountId)).size !== accounts.length) {
      throw new RoutingError(400, "A WhatsApp line can be assigned only once per pipeline");
    }
    if (accounts.some((account) => !account.canSend && !account.canReceive)) {
      throw new RoutingError(400, "Every assigned line must send, receive, or both");
    }
    if (accounts.some((a) => a.canSend && a.priority == null)) {
      throw new RoutingError(400, "Every sending account needs priority 1 or 2");
    }
    if (new Set(accounts.filter((a) => a.canSend).map((a) => a.priority)).size !== accounts.filter((a) => a.canSend).length) {
      throw new RoutingError(400, "Primary and secondary priorities must be unique");
    }
    if (accounts.some((account) => account.canSend && account.priority === 2)
      && !accounts.some((account) => account.canSend && account.priority === 1)) {
      throw new RoutingError(400, "A secondary sender requires a primary sender");
    }
    const selectedRows = accounts.length === 0 ? [] : await tx.select({
      channel: channelAccountsTable.channel, isActive: channelAccountsTable.isActive, status: channelAccountsTable.status,
    }).from(channelAccountsTable)
      .where(inArray(channelAccountsTable.id, accounts.map(a => a.channelAccountId)))
      .orderBy(asc(channelAccountsTable.id)).for("share");
    if (selectedRows.length !== accounts.length || selectedRows.some((account) => !account || account.channel !== "whatsapp" || !account.isActive || account.status !== "active")) {
      throw new RoutingError(400, "Only active WhatsApp accounts can be assigned");
    }
    for (const assignment of accounts.filter((a) => a.canReceive)) {
      const [owned] = await tx.select().from(communicationPipelineAccountsTable).where(and(
        eq(communicationPipelineAccountsTable.channelAccountId, assignment.channelAccountId),
        eq(communicationPipelineAccountsTable.canReceive, true),
        ne(communicationPipelineAccountsTable.pipelineId, id),
      ));
      if (owned) {
        throw new RoutingError(409, "A receiving WhatsApp line can belong to only one pipeline");
      }
    }
    await tx.delete(communicationPipelineAccountsTable).where(eq(communicationPipelineAccountsTable.pipelineId, id));
    if (accounts.length > 0) {
      await tx.insert(communicationPipelineAccountsTable).values(accounts.map((assignment) => ({
        pipelineId: id,
        channelAccountId: assignment.channelAccountId,
        canSend: assignment.canSend,
        canReceive: assignment.canReceive,
        priority: assignment.canSend ? assignment.priority ?? 1 : null,
      })));
    }

    await writeAuditInTransaction(tx, req.user!.id, "assign_pipeline_accounts", "communication_pipeline", id, { accounts }, req.ip);
  });

  res.json({ ok: true });
});

router.use(routingError);
router.use(handleWriteAuthorityError);
export default router;
