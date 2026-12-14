import { raw, Router, type IRouter, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { db, auditLogsTable, conversationsTable, externalContactsTable, messagesTable, documentsTable, integrationsTable, leadsTable, studentsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole } from "../lib/auth";
import { encryptString, isEncryptionKeyConfigured } from "../lib/encryption";
import { checkAndIncrementRateLimit } from "../lib/pgRateLimiter";
import { loadDocCatalogKeySet } from "../lib/docCatalog";
import { buildDocNameFromParts } from "../lib/docNaming";
import { validateStudentDocumentBuffer } from "../lib/fileUploadValidation";
import { contentDispositionWithFilename } from "../lib/inboxAttachmentMetadata";
import { ObjectStorageService } from "../lib/objectStorage";
import {
  activateZernioSandbox, parseStoredZernioSandboxConfig, readZernioSandbox, readZernioSandboxAttachment, readZernioSandboxChat, readScopedZernioSandboxChat, sandboxApiKey, sandboxPhone,
  sendZernioSandboxChat, validateSandboxUpload, ZernioSandboxError,
  ZERNIO_SANDBOX_KEY, ZERNIO_SANDBOX_STAGING_ORIGIN,
} from "../lib/inbox/zernioWhatsAppSandbox";

import { WEB_CHAT_MEDIA_MAX_BYTES, WebChatMediaValidationError } from "../lib/inbox/webChatMedia";
import { canManageZernioSandbox, getSandboxInboxSettings, importSandboxInbox, sandboxSentMediaId } from "../lib/inbox/zernioSandboxInbox";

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

router.use(requireAuth, requireRole("super_admin"), (req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!canManageZernioSandbox(req)) {
    res.status(404).json({ error: "sandbox_unavailable" });
    return;
  }
  if (req.method !== "GET" && req.get("origin") !== ZERNIO_SANDBOX_STAGING_ORIGIN) {
    res.status(403).json({ error: "sandbox_origin_required" });
    return;
  }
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

router.get("/", async (_req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  res.json(config
    ? { configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), status: "unchecked" }
    : { configured: false });
});

router.put("/", limitProviderRequests, async (req, res) => {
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

router.post("/check", limitProviderRequests, async (_req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  if (!config) {
    res.status(409).json({ error: "sandbox_setup_required" });
    return;
  }
  try {
    const status = await readZernioSandbox(config.apiKey, config.phone);
    res.json({ configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), ...status });
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.post("/activate", limitProviderRequests, async (req, res) => {
  const activation = activationSchema.safeParse(req.body);
  if (!activation.success) {
    res.status(400).json({ error: "sandbox_activation_invalid" });
    return;
  }
  try {
    const result = await db.transaction(async tx => {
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

router.get("/chat", limitProviderRequests, async (_req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  if (!config) {
    res.json({ configured: false });
    return;
  }
  try {
    const chat = await readZernioSandboxChat(config.apiKey, config.phone);
    res.json({ configured: true, setupId: config.setupId, phoneEnding: config.phone.slice(-4), ...chat });
  } catch (error) {
    handleProviderError(res, error);
  }
});

router.post("/chat/sync", limitProviderRequests, async (req, res) => {
  const config = await getSandboxInboxSettings();
  if (!config) {
    res.json({ configured: false });
    return;
  }
  try {
    const snapshot = await readScopedZernioSandboxChat(config.apiKey, config.phone);
    const inbox = await importSandboxInbox(config, snapshot, req.user!.id);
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

router.get("/chat/attachments/:id", limitProviderRequests, async (req, res) => {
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

router.post("/chat/attachments/:id/save-as-document", limitProviderRequests, async (req, res) => {
  const id = attachmentIdSchema.safeParse(req.params.id);
  const input = saveDocumentSchema.safeParse(req.body);
  if (!id.success || !input.success) {
    res.status(400).json({ error: "sandbox_document_input_invalid" });
    return;
  }
  const { setupId, ownerType, ownerId, documentType } = input.data;
  const actorId = req.user!.id;
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = parseStoredZernioSandboxConfig(row?.config);
  if (!config || config.setupId !== setupId) {
    res.status(409).json({ error: "sandbox_setup_required" });
    return;
  }
  if (!(await loadDocCatalogKeySet()).has(documentType)) {
    res.status(400).json({ error: "sandbox_document_type_invalid" });
    return;
  }
  const target = ownerType === "student" ? studentsTable : leadsTable;
  const owner = and(eq(target.id, ownerId), isNull(target.deletedAt));
  const ownerCondition = ownerType === "student" ? eq(documentsTable.studentId, ownerId) : eq(documentsTable.leadId, ownerId);
  const sourceAttachmentId = "zernio-sandbox:" + id.data;
  const duplicateCondition = and(eq(documentsTable.sourceAttachmentId, sourceAttachmentId), ownerCondition, isNull(documentsTable.deletedAt));
  const [existingOwner] = await db.select({ id: target.id }).from(target).where(owner);
  if (!existingOwner) {
    res.status(404).json({ error: "sandbox_document_owner_missing" });
    return;
  }
  const [existing] = await db.select({ id: documentsTable.id }).from(documentsTable).where(duplicateCondition).limit(1);
  if (existing) {
    res.json({ id: existing.id, alreadySaved: true });
    return;
  }
  try {
    const file = await readZernioSandboxAttachment(config.apiKey, config.phone, id.data);
    const mimeType = file.mimeType === "image/jpg" ? "image/jpeg" : file.mimeType;
    const extension = studentDocumentExtensions.get(mimeType);
    if (!extension) {
      res.status(422).json({ error: "sandbox_document_file_invalid" });
      return;
    }
    const invalid = await validateStudentDocumentBuffer(documentType, file.name, mimeType, file.bytes);
    if (invalid) {
      res.status(invalid.type === "size_exceeded" ? 413 : 422).json({ error: "sandbox_document_file_invalid" });
      return;
    }
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2000ms'`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${sourceAttachmentId}), ${ownerId})`);
      const [current] = await tx.select({ config: integrationsTable.config }).from(integrationsTable).where(condition).for("share");
      if (parseStoredZernioSandboxConfig(current?.config)?.setupId !== setupId) {
        throw new ZernioSandboxError("sandbox_setup_required", 409);
      }
      const [ownerName] = await tx.select({ firstName: target.firstName, lastName: target.lastName })
        .from(target).where(owner).for("share");
      if (!ownerName) throw new ZernioSandboxError("sandbox_document_owner_missing", 404);
      const [duplicate] = await tx.select({ id: documentsTable.id }).from(documentsTable).where(duplicateCondition).limit(1);
      if (duplicate) return { id: duplicate.id, alreadySaved: true };
      const fileKey = await attachmentStorage.uploadContentAddressedBuffer({
        subdir: "student-documents/whatsapp-sandbox/" + ownerType + "/" + ownerId,
        contentSha256: createHash("sha256").update(file.bytes).digest("hex"),
        buffer: file.bytes,
        contentType: mimeType,
        extension,
      });
      const [document] = await tx.insert(documentsTable).values({
        name: buildDocNameFromParts(ownerName.firstName, ownerName.lastName, documentType, mimeType),
        type: documentType,
        status: "pending",
        studentId: ownerType === "student" ? ownerId : null,
        leadId: ownerType === "lead" ? ownerId : null,
        fileKey,
        mimeType,
        sizeBytes: file.bytes.length,
        source: "whatsapp_sandbox",
        sourceAttachmentId,
      }).returning({ id: documentsTable.id });
      await tx.insert(auditLogsTable).values({
        userId: actorId, action: "zernio_sandbox_document_added", resource: "document", resourceId: document.id,
        changes: JSON.stringify({ ownerType, ownerId, documentType }),
        ipAddress: req.ip || null,
      });
      return { id: document.id, alreadySaved: false };
    });
    res.status(result.alreadySaved ? 200 : 201).json(result);
  } catch (error) {
    handleProviderError(res, error);
  }
});

const readMedia = raw({ type: "multipart/form-data", limit: WEB_CHAT_MEDIA_MAX_BYTES + 16_384, inflate: false });

router.post("/chat", limitProviderRequests, readMedia, async (req, res) => {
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
      await tx.execute(sql`SET LOCAL lock_timeout = '2000ms'`);
      const [row] = await tx.select().from(integrationsTable).where(condition).for("update");
      const config = parseStoredZernioSandboxConfig(row?.config);
      if (!row || !config || command.data.setupId !== config.setupId) return false;
      const data = command.data;
      if (data.action === "reply") {
        const key = "zernio-sandbox:" + config.setupId;
        const [target] = await tx.select({ id: conversationsTable.id }).from(conversationsTable)
          .innerJoin(externalContactsTable, eq(externalContactsTable.id, conversationsTable.externalContactId))
          .where(and(eq(conversationsTable.id, data.conversationId), eq(conversationsTable.channel, "whatsapp"),
            eq(conversationsTable.externalThreadId, key), eq(conversationsTable.isArchived, false),
            sql`${conversationsTable.metadata}->>'sandboxSetupId' = ${config.setupId}`,
            eq(externalContactsTable.externalId, key), eq(externalContactsTable.channel, "whatsapp"),
            eq(externalContactsTable.isBlocked, false))).for("update");
        if (!target) return false;
      }
      const receipt = await sendZernioSandboxChat(config.apiKey, config.phone,
        data.action === "reply" ? { ...data, media } : data, () =>
          checkAndIncrementRateLimit("zernio-wa-sandbox:chat-start", 1, remoteWindowMs));
      if (data.action === "reply" && media) {
        const externalMessageId = sandboxSentMediaId(config.setupId, receipt);
        const [alreadySent] = await tx.select({ id: messagesTable.id }).from(messagesTable)
          .where(and(eq(messagesTable.channel, "whatsapp"), eq(messagesTable.externalMessageId, externalMessageId)));
        if (alreadySent) return true;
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
