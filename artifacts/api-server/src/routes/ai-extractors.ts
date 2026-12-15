import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import { sparsePartial } from "../lib/zodPatch";
import { Router, type IRouter, json } from "express";
import { z } from "zod";
import {createHash} from "node:crypto";
import { db, aiExtractorsTable, aiExtractorRunsTable, auditLogsTable, embedWidgetsTable } from "@workspace/db";
import { eq, desc, sql } from "drizzle-orm";
import { documentAiFallbackInputSchema, documentAiFallbackPolicySchema, documentAiTargetSchema, DOCUMENT_AI_SCOPES, DocumentAiFailure } from "../lib/documentAiPolicy";
import { assertDocumentAiActorCurrent, resolveDocumentAiPlan, executeDocumentAi, documentAiRequestSignal } from "../lib/documentAiRuntime";
import { isLiveIntegrationsEnabled } from "../lib/inbox/liveMode";
import { logOperationalError } from "../lib/operationalLog";
import { requireAuth, requireRole } from "../lib/auth";
import { ADMIN_ROLES } from "../lib/roles";
import {
  buildExtractionPrompt,
  getExtractorById,
  getExtractorUsageStats,
  recordExtractorRun,
} from "../lib/aiExtractorService";
import { normalizeGpaEvidenceTo100 } from "../lib/gpaNormalize";

const router: IRouter = Router();
const jsonBody = json({ limit: "20mb" });
const configJsonBody = json({ limit: "256kb" });

const FIELD_TYPES = ["string", "number", "date", "boolean", "enum"] as const;
const SCOPES = DOCUMENT_AI_SCOPES;
const PROVIDERS = ["anthropic", "openai", "gemini"] as const;
const providerPolicyVersion=(row:unknown)=>createHash("sha256").update(JSON.stringify(row)).digest("hex");

const fieldSchema = z.object({
  key: z.string().min(1).max(80).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, "key must be camelCase"),
  label: z.string().min(1).max(160),
  description: z.string().max(500).optional().default(""),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional().default(false),
  enumValues: z.array(z.string().max(160)).max(100).optional().default([]),
  normalize: z.enum(["gpa100", "dateYmd", "none"]).optional().default("none"),
  format: z.string().max(40).optional().default(""),
  labelByLang: z.record(z.string().max(16), z.string().max(160)).optional().default({}),
});

const extractorSchema = z.object({
  name: z.string().min(1).max(160),
  slug: z.string().min(1).max(120).regex(/^[a-z0-9-]+$/i, "slug must be alphanumeric/hyphens"),
  description: z.string().max(2000).optional().nullable(),
  provider: z.enum(PROVIDERS).default("anthropic"),
  model: z.string().min(1).max(120),
  systemPrompt: z.string().max(32_000).default(""),
  systemPromptByLang: z.record(z.string().max(16), z.string().max(32_000)).default({}),
  fields: z.array(fieldSchema).min(1).max(200),
  rules: z
    .object({
      globalRules: z.array(z.string().max(2_000)).max(200).optional().default([]),
      perDocType: z.record(z.string().max(120), z.array(z.string().max(2_000)).max(200)).optional().default({}),
      documentAiConnectionKey:z.string().max(80).optional(),
      documentAiFallbacks:documentAiFallbackPolicySchema.optional(),
    })
    .default({ globalRules: [], perDocType: {} }),
  scopes: z.array(z.enum(SCOPES)).max(SCOPES.length).default([]),
  documentTypes: z.array(z.string().min(1).max(120)).max(200).default([]),
  temperature: z.coerce.number().min(0).max(2).default(0.2),
  maxTokens: z.coerce.number().int().min(256).max(32000).default(4096),
  isActive: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});

// List
router.get(
  "/ai-extractors",
  crmAction("settings.view"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (_req, res): Promise<void> => {
    const rows = await db
      .select()
      .from(aiExtractorsTable)
      .orderBy(desc(aiExtractorsTable.isDefault), desc(aiExtractorsTable.updatedAt));
    const usage = await getExtractorUsageStats();
    res.json({
      extractors: rows.map((r) => ({
        ...r,
        usage: usage[r.id] ?? { runs: 0, lastRunAt: null },
      })),
    });
  },
);

// Get one
router.get(
  "/ai-extractors/:id",
  crmAction("settings.view"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const ext = await getExtractorById(id);
    if (!ext) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json({ extractor: {...ext,providerPolicyVersion:providerPolicyVersion(ext)} });
  },
);

type ExtractorTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function clearOtherDefaultsForScopes(tx: ExtractorTransaction, scopes: string[], exceptId: number | null): Promise<void> {
  // Enforce one default per scope: clear the default flag on any active
  // extractor whose scope set overlaps the new defaults scope set.
  if (!scopes || scopes.length === 0) return;
  const rows = await tx.select().from(aiExtractorsTable).where(eq(aiExtractorsTable.isDefault, true));
  for (const r of rows) {
    if (exceptId != null && r.id === exceptId) continue;
    const overlap = Array.isArray(r.scopes) && (r.scopes as string[]).some((s) => scopes.includes(s));
    if (overlap) {
      await tx.update(aiExtractorsTable).set({ isDefault: false }).where(eq(aiExtractorsTable.id, r.id));
    }
  }
}

// Create
router.post(
  "/ai-extractors",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  configJsonBody,
  async (req, res): Promise<void> => {
    const parsed = extractorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
      return;
    }
    const data = parsed.data;
    if(data.rules.documentAiConnectionKey!==undefined||data.rules.documentAiFallbacks!==undefined){res.status(400).json({error:"AI_PROVIDER_APPROVAL_SEPARATE_COMMAND_REQUIRED"});return;}
    if (Buffer.byteLength(JSON.stringify(data), "utf8") > 131_072) {
      res.status(413).json({ error: "AI extractor configuration exceeds 128 KiB" });
      return;
    }
    try {
      const row = await db.transaction(async (tx) => {
        await lockWriteActor(tx, req, ["settings.edit"]);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ai-extractor-management'), 0)`);
        if (data.isDefault) await clearOtherDefaultsForScopes(tx, data.scopes, null);
        const [created] = await tx.insert(aiExtractorsTable).values({
            name: data.name, slug: data.slug, description: data.description ?? null,
            provider: data.provider, model: data.model, systemPrompt: data.systemPrompt,
            systemPromptByLang: data.systemPromptByLang, fields: data.fields, rules: data.rules,
            scopes: data.scopes, documentTypes: data.documentTypes, temperature: String(data.temperature),
            maxTokens: data.maxTokens, isActive: data.isActive, isDefault: data.isDefault, createdBy: req.user!.id,
          }).returning();
        await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "create_ai_extractor", resource: "ai_extractor",
          resourceId: created.id, changes: JSON.stringify({ slug: created.slug, provider: created.provider, isActive: created.isActive, isDefault: created.isDefault }), ipAddress: req.ip || null });
        return created;
      });
      res.status(201).json({ extractor: row });
    } catch (e) {
      if (e instanceof WriteAuthorityChanged) throw e;
      const msg = (e as Error).message;
      if (/unique|duplicate/i.test(msg)) {
        res.status(409).json({ error: "Slug already exists" });
        return;
      }
      res.status(503).json({ error: "AI_EXTRACTOR_OPERATION_UNAVAILABLE" });
    }
  },
);

// Update
router.put(
  "/ai-extractors/:id",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  configJsonBody,
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const parsed = sparsePartial(extractorSchema).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
      return;
    }
    const data = parsed.data;
    if (Buffer.byteLength(JSON.stringify(data), "utf8") > 131_072) {
      res.status(413).json({ error: "AI extractor configuration exceeds 128 KiB" });
      return;
    }
    const updates: Record<string, unknown> = { ...data };
    if (data.temperature != null) updates.temperature = String(data.temperature);
    let row;
    try {row = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["settings.edit"]);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ai-extractor-management'), 0)`);
      const [current] = await tx.select().from(aiExtractorsTable).where(eq(aiExtractorsTable.id, id)).for("update");
      if (!current) return null;
      if(data.rules){
        const prior=current.rules as Record<string,unknown>;
        for(const key of ["documentAiConnectionKey","documentAiFallbacks"] as const){
          if(data.rules[key]!==undefined&&JSON.stringify(data.rules[key])!==JSON.stringify(prior[key]))throw new Error("AI_PROVIDER_APPROVAL_SEPARATE_COMMAND_REQUIRED");
        }
        updates.rules={...prior,...data.rules,documentAiConnectionKey:prior.documentAiConnectionKey,documentAiFallbacks:prior.documentAiFallbacks};
      }
      if (data.isDefault === true) {
        const scopes = data.scopes ?? current.scopes ?? [];
        await clearOtherDefaultsForScopes(tx, scopes as string[], id);
      }
      const [saved] = await tx.update(aiExtractorsTable).set(updates).where(eq(aiExtractorsTable.id, id)).returning();
      await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "update_ai_extractor", resource: "ai_extractor",
        resourceId: id, changes: JSON.stringify({ changedFields: Object.keys(data).sort(), slug: saved.slug, provider: saved.provider, isActive: saved.isActive, isDefault: saved.isDefault }), ipAddress: req.ip || null });
      return saved;
    });}catch(error){
      if(error instanceof Error&&error.message==="AI_PROVIDER_APPROVAL_SEPARATE_COMMAND_REQUIRED"){res.status(400).json({error:error.message});return;}
      throw error;
    }
    if (!row) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json({ extractor: row });
  },
);

const providerPolicyInput=z.object({expectedVersion:z.string().regex(/^[a-f0-9]{64}$/),confirm:z.literal(true),connectionKey:z.string().max(80).optional(),fallbacks:z.array(documentAiFallbackInputSchema).max(2)}).strict();
router.put("/ai-extractors/:id/document-ai-policy",crmAction("settings.edit"),requireAuth,requireRole(...ADMIN_ROLES),configJsonBody,async(req,res):Promise<void>=>{
  res.set("Cache-Control","private, no-store");
  const id=Number(req.params.id),input=providerPolicyInput.safeParse(req.body);
  if(!Number.isSafeInteger(id)||id<=0||!input.success){res.status(400).json({error:"AI_PROVIDER_POLICY_INVALID"});return;}
  try {
    await assertDocumentAiActorCurrent(req,true);
    const saved=await db.transaction(async tx=>{
      await lockWriteActor(tx, req, ["settings.edit"]);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ai-extractor-management'), 0)`);
      const [current]=await tx.select().from(aiExtractorsTable).where(eq(aiExtractorsTable.id,id)).for("update");
      if(!current)throw new Error("AI_EXTRACTOR_NOT_FOUND");
      if(providerPolicyVersion(current)!==input.data.expectedVersion)throw new Error("AI_PROVIDER_POLICY_REFRESH_REQUIRED");
      const connectionKey=input.data.connectionKey||(current.provider==="anthropic"?"claude":current.provider);
      const primary=documentAiTargetSchema.parse({provider:current.provider,connectionKey,model:current.model});
      const fallbacks=input.data.fallbacks.map(item=>({...item,approvedBy:req.user!.id,approvedAt:new Date().toISOString()}));
      const policy=documentAiFallbackPolicySchema.parse({schemaVersion:1,fallbacks});
      if(policy.fallbacks.some(item=>item.provider===primary.provider&&item.connectionKey===primary.connectionKey&&item.model===primary.model))throw new Error("AI_PROVIDER_POLICY_INVALID");
      const rules={...current.rules,documentAiConnectionKey:connectionKey,documentAiFallbacks:policy};
      await assertDocumentAiActorCurrent(req,true);
      const [row]=await tx.update(aiExtractorsTable).set({rules}).where(eq(aiExtractorsTable.id,id)).returning();
      await tx.insert(auditLogsTable).values({userId:req.user!.id,action:"approve_document_ai_policy",resource:"ai_extractor",resourceId:id,
        changes:JSON.stringify({schemaVersion:1,fallbacks:policy.fallbacks.map(({provider,connectionKey,model,scopes})=>({provider,connectionKey,model,scopes}))}),ipAddress:req.ip||null});
      return row;
    });
    res.json({extractor:{...saved,providerPolicyVersion:providerPolicyVersion(saved)}});
  }catch(error){
    const code=error instanceof Error?error.message:"";
    if(error instanceof DocumentAiFailure&&error.code==="POLICY"){res.status(403).json({error:"AI_DIRECT_ADMIN_SESSION_REQUIRED"});return;}
    if(error instanceof z.ZodError||code==="AI_PROVIDER_POLICY_INVALID"){res.status(400).json({error:"AI_PROVIDER_POLICY_INVALID"});return;}
    if(code==="AI_PROVIDER_POLICY_REFRESH_REQUIRED"){res.status(409).json({error:code});return;}
    if(code==="AI_EXTRACTOR_NOT_FOUND"){res.status(404).json({error:code});return;}
    logOperationalError("documents.operation_failed",error);res.status(503).json({error:"AI_PROVIDER_POLICY_UNAVAILABLE"});
  }
});

// Delete
router.delete(
  "/ai-extractors/:id",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["settings.edit"]);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ai-extractor-management'), 0)`);
      const [current] = await tx.select().from(aiExtractorsTable).where(eq(aiExtractorsTable.id, id)).for("update");
      if (!current) return { status: "missing" as const };
      const [[run], [widget]] = await Promise.all([
        tx.select({ id: aiExtractorRunsTable.id }).from(aiExtractorRunsTable).where(eq(aiExtractorRunsTable.extractorId, id)).limit(1),
        tx.select({ id: embedWidgetsTable.id }).from(embedWidgetsTable).where(eq(embedWidgetsTable.aiExtractorId, id)).limit(1),
      ]);
      if (run || widget) return { status: "in_use" as const };
      await tx.delete(aiExtractorsTable).where(eq(aiExtractorsTable.id, id));
      await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "delete_ai_extractor", resource: "ai_extractor",
        resourceId: id, changes: JSON.stringify({ slug: current.slug, provider: current.provider }), ipAddress: req.ip || null });
      return { status: "deleted" as const };
    });
    if (result.status === "in_use") {
      res.status(409).json({ error: "AI_EXTRACTOR_IN_USE", message: "Deactivate this extractor instead of deleting evidence or active references." });
      return;
    }
    const row = result.status === "deleted" ? { id } : null;
    if (!row) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json({ ok: true });
  },
);

// Test run (does not persist run)
router.post(
  "/ai-extractors/:id/test",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  jsonBody,
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    res.set("Cache-Control","private, no-store");
    if(!Number.isSafeInteger(id)||id<=0){res.status(400).json({error:"Invalid id"});return;}
    if(!isLiveIntegrationsEnabled()){res.status(503).json({error:"AI_DOCUMENT_UNAVAILABLE"});return;}
    try{await assertDocumentAiActorCurrent(req,true);}catch{res.status(403).json({error:"AI_DIRECT_ADMIN_SESSION_REQUIRED"});return;}
    const ext = await getExtractorById(id);
    if (!ext) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const { documents, lang } = req.body as {
      documents: Array<{ type: "image" | "pdf"; data: string; mediaType: string; label: string }>;
      lang?: string;
    };
    if (!Array.isArray(documents) || documents.length === 0 || documents.length > 5) {
      res.status(400).json({ error: "No documents provided" });
      return;
    }
    const prompt = buildExtractionPrompt(ext, { lang });
    const content: any[] = [{ type: "text", text: prompt }];
    for (const d of documents) {
      content.push({ type: "text", text: `\n--- Document: ${d.label} ---` });
      if (d.type === "image") {
        const allowed = ["image/jpeg", "image/png", "image/gif", "image/webp"];
        const mt = allowed.includes(d.mediaType) ? d.mediaType : "image/jpeg";
        content.push({ type: "image", source: { type: "base64", media_type: mt, data: d.data } });
      } else {
        content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: d.data } });
      }
    }
    const start = Date.now();
    try {
      const configuration=await resolveDocumentAiPlan({scope:"staff",testExtractorId:id});
      if(configuration.extractor.updatedAt.getTime()!==ext.updatedAt.getTime())throw new Error("AI_PROVIDER_POLICY_REFRESH_REQUIRED");
      const result=await executeDocumentAi({scope:"staff",testExtractorId:id,plan:configuration.plan,blocks:content,maxTokens:ext.maxTokens,signal:documentAiRequestSignal(req,res),
        authorize:()=>assertDocumentAiActorCurrent(req,true)});
      const msg={content:[{type:"text",text:result.text}],usage:{input_tokens:result.promptTokens,output_tokens:result.completionTokens}};
      const text = msg.content.find((b: any) => b.type === "text") as any;
      let extracted: any = {};
      try {
        const match = text?.text?.match(/\{[\s\S]*\}/);
        if (match) extracted = JSON.parse(match[0]);
      } catch {}
      // apply normalize rules
      for (const f of ext.fields as any[]) {
        if (f.normalize === "gpa100" && extracted[f.key] != null && extracted[f.key] !== "") {
          const pct = normalizeGpaEvidenceTo100(String(extracted[f.key]));
          if (!isNaN(pct)) {
            extracted[`${f.key}Raw`] = extracted[f.key];
            extracted[f.key] = (Math.round(pct * 10) / 10).toString();
            extracted[`${f.key}Scale`] = 100;
          }
        }
      }
      res.json({
        extracted,
        prompt,
        usage: {
          promptTokens: (msg as any).usage?.input_tokens ?? null,
          completionTokens: (msg as any).usage?.output_tokens ?? null,
          latencyMs: Date.now() - start,
          model: ext.model,
        },
      });
    } catch (e: any) {
      logOperationalError("documents.operation_failed",e);res.status(503).json({error:"AI_DOCUMENT_UNAVAILABLE"});
    }
  },
);

// Recent runs (for detail page)
router.get(
  "/ai-extractors/:id/runs",
  crmAction("settings.view"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const runs = await db
      .select({
        id: aiExtractorRunsTable.id, extractorId: aiExtractorRunsTable.extractorId,
        scope: aiExtractorRunsTable.scope, documentCount: aiExtractorRunsTable.documentCount,
        status: aiExtractorRunsTable.status, model: aiExtractorRunsTable.model,
        promptTokens: aiExtractorRunsTable.promptTokens, completionTokens: aiExtractorRunsTable.completionTokens,
        latencyMs: aiExtractorRunsTable.latencyMs, createdAt: aiExtractorRunsTable.createdAt,
      })
      .from(aiExtractorRunsTable)
      .where(eq(aiExtractorRunsTable.extractorId, id))
      .orderBy(desc(aiExtractorRunsTable.createdAt))
      .limit(50);
    const [agg] = await db
      .select({
        totalRuns: sql<number>`count(*)::int`,
        totalPromptTokens: sql<number>`coalesce(sum(${aiExtractorRunsTable.promptTokens}),0)::int`,
        totalCompletionTokens: sql<number>`coalesce(sum(${aiExtractorRunsTable.completionTokens}),0)::int`,
      })
      .from(aiExtractorRunsTable)
      .where(eq(aiExtractorRunsTable.extractorId, id));
    res.json({ runs, summary: agg });
  },
);

export default router;
