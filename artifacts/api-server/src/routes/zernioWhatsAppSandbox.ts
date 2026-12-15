import { crmAction } from "../lib/auth";
import { raw, Router, type IRouter, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { db, auditLogsTable, conversationsTable, externalContactsTable, messagesTable, integrationsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole } from "../lib/auth";
import { encryptString, isEncryptionKeyConfigured } from "../lib/encryption";
import { checkAndIncrementRateLimit } from "../lib/pgRateLimiter";
import { saveInboxMessageDocument } from "./inbox";
import { contentDispositionWithFilename } from "../lib/inboxAttachmentMetadata";
import { ObjectStorageService } from "../lib/objectStorage";
import {
  activateZernioSandbox, parseStoredZernioSandboxConfig, readZernioSandbox, readZernioSandboxAttachment, readZernioSandboxChat, readScopedZernioSandboxChat, sandboxApiKey, sandboxPhone,
  sendZernioSandboxChat, validateSandboxUpload, ZernioSandboxError,
  ZERNIO_SANDBOX_KEY, ZERNIO_SANDBOX_STAGING_ORIGIN,
} from "../lib/inbox/zernioWhatsAppSandbox";

import { WEB_CHAT_MEDIA_MAX_BYTES, WebChatMediaValidationError } from "../lib/inbox/webChatMedia";
import { canManageZernioSandbox, getSandboxInboxSettings, importSandboxInbox, sandboxSentMediaId,
  lockSandboxOperator, sandboxInboxAttachment, verifySandboxOperator } from "../lib/inbox/zernioSandboxInbox";

export { canManageZernioSandbox };

const router: IRouter = Router();
const condition = eq(integrationsTable.key, ZERNIO_SANDBOX_KEY);
const configSchema = z.object({ apiKey: sandboxApiKey, phone: sandboxPhone }).strict();
const setupIdSchema = z.string().uuid();
const activationSchema = z.object({ setupId: setupIdSchema }).strict();
const chatCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), setupId: setupIdSchema }).strict(),
  z.object({ action: z.literal("reply"), setupId: setupIdSchema, requestId: z.string().uuid(),
    conversationId: z.number().int().positive().max(2147483647), message: z.string().trim().max(4096) }).strict(),
]);
const remoteWindowMs = 60_000;
const attachmentIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
const saveDocumentSchema = z.object({
  setupId: setupIdSchema,
  ownerType: z.enum(["lead", "student"]),
  ownerId: z.number().int().positive().max(2_147_483_647),
  documentType: z.string().trim().min(1).max(100),
}).strict();
const attachmentStorage = new ObjectStorageService();
const studentDocumentExtensions = new Map<string, ".pdf" | ".jpg" | ".png">([
  ["application/pdf", ".pdf"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
]);

router.use(requireAuth, requireRole("super_admin"), async (req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!canManageZernioSandbox(req)) {
    res.status(404).json({ error: "sandbox_unavailable" });
    return;
  }
  if (req.method !== "GET" && req.get("origin") !== ZERNIO_SANDBOX_STAGING_ORIGIN) {
    res.status(403).json({ error: "sandbox_origin_required" });
    return;
  }
  await verifySandboxOperator(req);
  next();
});

async function limitProviderRequests(_req: Request, res: Response, next: () => void) {
  if (!await checkAndIncrementRateLimit("zernio-wa-sandbox:provider", 12, remoteWindowMs)) {
    res.status(429).json({ error: "sandbox_rate_limited" });
    return;
  }
  next();
}


function handleProviderError(res: Response, error: unknown) {
  if (!(error instanceof ZernioSandboxError)) throw error;
  res.status(error.httpStatus).json({ error: error.code });
}

router.get("/", crmAction("settings.view"), async (_req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  res.json(config
    ? { configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), status: "unchecked" }
    : { configured: false });
});

router.put("/", crmAction("settings.edit"), limitProviderRequests, async (req, res) => {
  const config = configSchema.safeParse(req.body);
  if (!config.success) {
    res.status(400).json({ error: "sandbox_credentials_invalid" });
    return;
  }
  if (!isEncryptionKeyConfigured()) {
    res.status(503).json({ error: "integration_secret_store_unavailable" });
    return;
  }
  const { apiKey, phone } = config.data;
  try {
    const status = await readZernioSandbox(apiKey, phone);
    if (status.status === "other_phone") {
      res.status(409).json({ error: "sandbox_other_phone" });
      return;
    }
    const setupId = randomUUID();
    const encrypted = { apiKey: encryptString(apiKey), phone: encryptString(phone), setupId };
    await db.transaction(async tx => {
      await lockSandboxOperator(tx, req, ["settings.edit"]);
      const [row] = await tx.insert(integrationsTable).values({
        key: ZERNIO_SANDBOX_KEY, name: "Zernio WhatsApp Sandbox", category: "communication",
        isEnabled: false, config: encrypted,
      }).onConflictDoUpdate({
        target: integrationsTable.key, set: { config: encrypted, isEnabled: false },
      }).returning({ id: integrationsTable.id });
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id, action: "zernio_sandbox_configure", resource: "integration", resourceId: row.id,
        ipAddress: req.ip || null,
      });
    });
    res.json({ configured: true, setupId, phoneEnding: phone.slice(-4), ...status });
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.post("/check", crmAction("settings.edit"), limitProviderRequests, async (req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  if (!config) {
    res.status(409).json({ error: "sandbox_setup_required" });
    return;
  }
  try {
    const status = await readZernioSandbox(config.apiKey, config.phone);
    await verifySandboxOperator(req, config.setupId);
    res.json({ configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), ...status });
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.post("/activate", crmAction("settings.edit"), limitProviderRequests, async (req, res) => {
  const activation = activationSchema.safeParse(req.body);
  if (!activation.success) {
    res.status(400).json({ error: "sandbox_activation_invalid" });
    return;
  }
  try {
    const result = await db.transaction(async tx => {
      await lockSandboxOperator(tx, req, ["settings.edit"]);
      // Serialize activation with credential changes and other activations for this one sandbox.
      const [row] = await tx.select().from(integrationsTable).where(condition).for("update");
      const config = parseStoredZernioSandboxConfig(row?.config);
      if (!row || !config || config.setupId !== activation.data.setupId) return null;
      const status = await activateZernioSandbox(config.apiKey, config.phone, async () => {
        const reserved = await checkAndIncrementRateLimit("zernio-wa-sandbox:activation", 1, remoteWindowMs);
        if (reserved) {
          await tx.insert(auditLogsTable).values({
            userId: req.user!.id, action: "zernio_sandbox_activate", resource: "integration", resourceId: row.id,
            ipAddress: req.ip || null,
          });
        }
        return reserved;
      });
      return { configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), ...status };
    });
    if (!result) {
      res.status(409).json({ error: "sandbox_setup_required" });
      return;
    }
    res.json(result);
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.get("/chat", crmAction("settings.view"), limitProviderRequests, async (req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  if (!config) {
    res.json({ configured: false });
    return;
  }
  try {
    const chat = await readZernioSandboxChat(config.apiKey, config.phone);
    await verifySandboxOperator(req, config.setupId);
    res.json({ configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), ...chat });
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.post("/chat/sync", crmAction("settings.edit"), limitProviderRequests, async (req, res) => {
  const config = await getSandboxInboxSettings();
  if (!config) {
    res.json({ configured: false });
    return;
  }
  try {
    const snapshot = await readScopedZernioSandboxChat(config.apiKey, config.phone);
    const inbox = await importSandboxInbox(config, snapshot, req);
    await verifySandboxOperator(req, config.setupId);
    res.json({
      configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4),
      ...snapshot.connection, senderNumber: snapshot.sender.phoneNumber,
      inbox,
      conversation: snapshot.chat ? { replyAllowed: snapshot.chat.replyAllowed } : null,
    });
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.get("/chat/attachments/:id", crmAction("settings.view"), limitProviderRequests, async (req, res) => {
  const id = attachmentIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json({ error: "sandbox_attachment_missing" });
    return;
  }
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  if (!config) {
    res.status(409).json({ error: "sandbox_setup_required" });
    return;
  }
  try {
    const file = await readZernioSandboxAttachment(config.apiKey, config.phone, id.data);
    await verifySandboxOperator(req, config.setupId);
    res.set({
      "Content-Type": studentDocumentExtensions.has(file.mimeType) ? file.mimeType : "application/octet-stream",
      "Content-Disposition": contentDispositionWithFilename("attachment", file.name),
      "X-Content-Type-Options": "nosniff",
    });
    res.send(file.bytes);
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.post("/chat/attachments/:id/save-as-document", crmAction("settings.edit"), limitProviderRequests, async (req, res) => {
  const id = attachmentIdSchema.safeParse(req.params.id);
  const input = saveDocumentSchema.safeParse(req.body);
  if (!id.success || !input.success) {
    res.status(400).json({ error: "sandbox_document_input_invalid" });
    return;
  }
  const { setupId } = input.data;
  // Keep the old URL, but resolve a single imported message from this active
  // setup. Only the canonical inbox path can bind an attachment to a profile.
  await verifySandboxOperator(req, setupId, ["documents.upload"]);
  const key = "zernio-sandbox:" + setupId;
  const sources = await db.select({ messageId: messagesTable.id, conversationId: conversationsTable.id,
    metadata: messagesTable.metadata }).from(messagesTable)
    .innerJoin(conversationsTable, eq(conversationsTable.id, messagesTable.conversationId))
    .where(and(eq(conversationsTable.externalThreadId, key), eq(conversationsTable.channel, "whatsapp"),
      eq(messagesTable.direction, "inbound"), eq(messagesTable.channel, "whatsapp"),
      sql`${messagesTable.metadata}->'attachments' @> ${JSON.stringify([{ id: id.data }])}::jsonb`)).limit(2);
  if (sources.length !== 1) {
    res.status(409).json({ error: "sandbox_sync_required" });
    return;
  }
  const [source] = sources;
  const indices = Array.from({length: 32}, (_, i) => i)
    .filter(i => sandboxInboxAttachment(source.metadata, i)?.id === id.data);
  if (indices.length !== 1) {
    res.status(409).json({ error: "sandbox_sync_required" });
    return;
  }
  await saveInboxMessageDocument(req, res, source.conversationId, source.messageId, indices[0], {
    setupId, attachmentId: id.data,
  });
});

const readMedia = raw({ type: "multipart/form-data", limit: WEB_CHAT_MEDIA_MAX_BYTES + 16_384, inflate: false });

router.post("/chat", crmAction("settings.edit"), limitProviderRequests, readMedia, async (req, res) => {
  let input: unknown = req.body;
  let media: Awaited<ReturnType<typeof validateSandboxUpload>> | undefined;
  if (req.is("multipart/form-data")) {
    try {
      if (!Buffer.isBuffer(req.body)) throw new Error();
      const form = await new Response(new Uint8Array(req.body), {
        headers: { "Content-Type": req.get("content-type")! },
      }).formData();
      const file = form.get("attachment");
      const fields = ["attachment", "setupId", "conversationId", "message", "requestId"];
      let fieldCount = 0;
      form.forEach(() => fieldCount++);
      if (!file || typeof file === "string" || fieldCount !== fields.length
        || fields.some(key => form.getAll(key).length !== 1) || !/^\d+$/.test(String(form.get("conversationId")))) throw new Error();
      input = { action: "reply", setupId: form.get("setupId"), conversationId: Number(form.get("conversationId")),
        message: form.get("message"), requestId: form.get("requestId") };
      media = await validateSandboxUpload(file);
    } catch (error) {
      res.status(error instanceof WebChatMediaValidationError ? error.statusCode : 400)
        .json({ error: "sandbox_attachment_invalid" });
      return;
    }
  }
  const command = chatCommand.safeParse(input);
  if (!command.success || (command.data.action === "reply" && (
    (!media && !command.data.message) || (media && command.data.message.length > (media.kind === "audio" ? 0 : 1024))
  ))) {
    res.status(400).json({ error: "sandbox_chat_input_invalid" });
    return;
  }
  try {
    const accepted = await db.transaction(async tx => {
      await lockSandboxOperator(tx, req);
      await tx.execute(sql`SET LOCAL lock_timeout = '2000ms'`);
      const [row] = await tx.select().from(integrationsTable).where(condition).for("update");
      const config = parseStoredZernioSandboxConfig(row?.config);
      if (!row || !config || command.data.setupId !== config.setupId) return false;
      const data = command.data;
      let expected: { setupId: string; identity: string } | undefined;
      if (data.action === "reply") {
        const key = "zernio-sandbox:" + config.setupId;
        const [target] = await tx.select({ id: conversationsTable.id, metadata: conversationsTable.metadata }).from(conversationsTable)
          .innerJoin(externalContactsTable, eq(externalContactsTable.id, conversationsTable.externalContactId))
          .where(and(eq(conversationsTable.id, data.conversationId), eq(conversationsTable.channel, "whatsapp"),
            eq(conversationsTable.externalThreadId, key), eq(conversationsTable.isArchived, false),
            sql`${conversationsTable.metadata}->>'sandboxSetupId' = ${config.setupId}`,
            eq(externalContactsTable.externalId, key), eq(externalContactsTable.channel, "whatsapp"),
            sql`${externalContactsTable.metadata}->>'sandboxSetupId' = ${config.setupId}`,
            eq(externalContactsTable.isBlocked, false))).for("update");
        const identity = (target?.metadata as { sandboxThreadIdentity?: unknown } | undefined)?.sandboxThreadIdentity;
        if (typeof identity !== "string" || !/^[a-f0-9]{64}$/.test(identity)) return false;
        expected = { setupId: config.setupId, identity };
      }
      const receipt = await sendZernioSandboxChat(config.apiKey, config.phone,
        data.action === "reply" ? { ...data, media } : data, () =>
          checkAndIncrementRateLimit("zernio-wa-sandbox:chat-start", 1, remoteWindowMs), expected);
      if (data.action === "reply" && media) {
        const externalMessageId = sandboxSentMediaId(config.setupId, receipt);
        const [alreadySent] = await tx.select({ id: messagesTable.id, thread: messagesTable.conversationId, direction: messagesTable.direction }).from(messagesTable)
          .where(and(eq(messagesTable.channel, "whatsapp"), eq(messagesTable.externalMessageId, externalMessageId)));
        if (alreadySent) return alreadySent.thread === data.conversationId && alreadySent.direction === "outbound";
        const { bytes, mimeType, filename, kind } = media;
        const localKey = await attachmentStorage.uploadBuffer({
          subdir: "inbox/sandbox/" + config.setupId, filename: "attachment", buffer: bytes, contentType: mimeType,
        });
        const sentAt = new Date();
        await tx.insert(messagesTable).values({
          conversationId: data.conversationId, content: data.message, channel: "whatsapp", direction: "outbound",
          status: "sent", externalMessageId, sentAt, metadata: { attachments: [{
            id: createHash("sha256").update(externalMessageId).digest("hex"), type: kind, name: filename, mimeType,
            encryptedMedia: encryptString(JSON.stringify({ localKey, setupId: config.setupId })),
          }] },
        });
        await tx.update(conversationsTable).set({ lastMessageAt: sentAt, lastMessagePreview: data.message || filename })
          .where(eq(conversationsTable.id, data.conversationId));
      }
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: command.data.action === "start" ? "zernio_sandbox_chat_start" : "zernio_sandbox_chat_reply",
        resource: "integration", resourceId: row.id, ipAddress: req.ip || null,
      });
      return true;
    });
    if (!accepted) res.status(409).json({ error: "sandbox_setup_required" });
    else res.json({ ok: true });
  } catch (error) {
    handleProviderError(res, error);
  }
});

export default router;
