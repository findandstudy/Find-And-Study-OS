import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { conversationsTable, db, externalContactsTable, integrationsTable, messagesTable } from "@workspace/db";
import { lockWriteActor, WriteAuthorityChanged } from "../writeAuthority";
import { ObjectStorageService } from "../objectStorage";
import { ensureAttachmentFilenameExtension } from "../inboxAttachmentMetadata";
import { z } from "zod";
import { decryptString, encryptString } from "../encryption";
import {
  parseStoredZernioSandboxConfig, readScopedZernioSandboxChat, readStoredZernioSandboxMedia, sandboxThreadIdentity,
  ZernioSandboxError, ZERNIO_SANDBOX_KEY, ZERNIO_SANDBOX_STAGING_ORIGIN, zernioSandboxAllowed,
} from "./zernioWhatsAppSandbox";

const storage = new ObjectStorageService();
const settingsCondition = eq(integrationsTable.key, ZERNIO_SANDBOX_KEY);
export const activeSandboxInboxConversation = sql`
  ${conversationsTable.metadata}->>'sandboxSetupId' = (
    SELECT ${integrationsTable.config}->>'setupId' FROM ${integrationsTable}
    WHERE ${settingsCondition}
  )
`;
export const ordinaryInboxConversation = sql`${conversationsTable.metadata}->>'sandboxSetupId' IS NULL`;
const sandboxMetadata = z.object({ sandboxSetupId: z.string().uuid() });
const mediaReference = z.object({
  accountId: z.string().min(1).max(160),
  mediaId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
});
const storedAttachment = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().nullable(),
  mimeType: z.string().nullable(),
  type: z.enum(["file", "image", "audio"]),
  encryptedMedia: z.string().min(1),
});
const storedAttachments = z.object({ attachments: z.array(storedAttachment).max(32) });
type StoredAttachment = z.infer<typeof storedAttachment>;

export function sandboxSentMediaId(setupId: string, receipt: string) {
  return "zernio-sandbox-sent:" + createHash("sha256").update(JSON.stringify([setupId, receipt])).digest("hex");
}

export function sandboxInboxSetupId(metadata: unknown) {
  const parsed = sandboxMetadata.safeParse(metadata);
  return parsed.success ? parsed.data.sandboxSetupId : null;
}

export function canManageZernioSandbox(req: Request): boolean {
  return req.user?.isActive === true && req.user.role === "super_admin"
    && !req.apiTokenAuth && zernioSandboxAllowed();
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function lockSandboxOperator(tx: Tx, req: Request, required: readonly string[] = []) {
  if (!canManageZernioSandbox(req) ||
      (!["GET", "HEAD"].includes(req.method) && req.get("origin") !== ZERNIO_SANDBOX_STAGING_ORIGIN))
    throw new WriteAuthorityChanged();
  return lockWriteActor(tx, req, required);
}

export async function verifySandboxOperator(req: Request, setupId?: string, required: readonly string[] = []) {
  return db.transaction(async tx => {
    const grants = await lockSandboxOperator(tx, req, required);
    if (setupId) {
      const [row] = await tx.select({ config: integrationsTable.config }).from(integrationsTable)
        .where(settingsCondition).for("share");
      if (parseStoredZernioSandboxConfig(row?.config)?.setupId !== setupId) throw new WriteAuthorityChanged();
    }
    return grants;
  });
}

export async function getSandboxInboxSettings() {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(settingsCondition);
  return parseStoredZernioSandboxConfig(row?.config);
}

type ScopedSnapshot = Awaited<ReturnType<typeof readScopedZernioSandboxChat>>;
type Settings = NonNullable<Awaited<ReturnType<typeof getSandboxInboxSettings>>>;

export async function importSandboxInbox(settings: Settings, snapshot: ScopedSnapshot, req: Request) {
  const contactKey = "zernio-sandbox:" + settings.setupId;
  if (!zernioSandboxAllowed() || snapshot.connection.status !== "active" || !snapshot.chat) {
    return null;
  }
  const chat = snapshot.chat;
  const identity = sandboxThreadIdentity(settings.setupId, snapshot.sender.accountId, chat.id);
  const expiresAt = Date.parse(snapshot.connection.expiresAt);
  const remoteMessageKey = (id: string) => "zernio-sandbox:" + createHash("sha256")
    .update(JSON.stringify([settings.setupId, chat.id, id])).digest("hex");
  return db.transaction(async tx => {
    await lockSandboxOperator(tx, req);
    const actorId = req.user!.id;
    // A credential replacement can happen while the provider responds.
    // Serialize imports and recheck that the same setup is active before any write.
    const [integration] = await tx.select({ config: integrationsTable.config }).from(integrationsTable)
      .where(settingsCondition).for("update");
    const current = parseStoredZernioSandboxConfig(integration?.config);
    if (!current || current.setupId !== settings.setupId || settings.phone !== current.phone ||
        settings.apiKey !== current.apiKey || !(expiresAt > Date.now())) {
      throw new ZernioSandboxError("sandbox_setup_required", 409);
    }
    await tx.insert(externalContactsTable).values({
      channel: "whatsapp", externalId: contactKey, displayName: "WhatsApp Sandbox",
      metadata: { sandboxSetupId: settings.setupId },
    }).onConflictDoNothing({ target: [externalContactsTable.channel, externalContactsTable.externalId] });
    const [contact] = await tx.select({ id: externalContactsTable.id, metadata: externalContactsTable.metadata, blocked: externalContactsTable.isBlocked }).from(externalContactsTable)
      .where(and(eq(externalContactsTable.channel, "whatsapp"), eq(externalContactsTable.externalId, contactKey))).for("share");
    if (!contact || contact.blocked || sandboxInboxSetupId(contact.metadata) !== settings.setupId)
      throw new ZernioSandboxError("sandbox_setup_required", 409);
    const matches = await tx.select().from(conversationsTable).where(and(
      eq(conversationsTable.externalContactId, contact.id), eq(conversationsTable.externalThreadId, contactKey),
    )).limit(2).for("update");
    if (matches.length > 1) throw new ZernioSandboxError("sandbox_setup_required", 409);
    const [existing] = matches;
    if (existing && (existing.channel !== "whatsapp" || existing.isArchived || existing.type !== "external"))
      throw new ZernioSandboxError("sandbox_setup_required", 409);
    if (existing) {
      const metadata = existing.metadata as Record<string, unknown>;
      if (sandboxInboxSetupId(metadata) !== settings.setupId) throw new ZernioSandboxError("sandbox_setup_required", 409);
      if (metadata.sandboxThreadIdentity === undefined) {
        // Bind a legacy thread only on evidence of a shared inbound message.
        // A new or ambiguous provider thread needs a fresh setup instead.
        const ids = chat.messages.filter(row => row.direction === "incoming").map(row => remoteMessageKey(row.id));
        const [prior] = ids.length ? await tx.select({ id: messagesTable.id }).from(messagesTable)
          .where(and(eq(messagesTable.conversationId, existing.id), eq(messagesTable.channel, "whatsapp"),
            eq(messagesTable.direction, "inbound"), inArray(messagesTable.externalMessageId, ids))).limit(1).for("share") : [];
        if (!prior) throw new ZernioSandboxError("sandbox_setup_required", 409);
        await tx.update(conversationsTable).set({ metadata: { ...metadata, sandboxThreadIdentity: identity } })
          .where(eq(conversationsTable.id, existing.id));
      } else if (metadata.sandboxThreadIdentity !== identity) throw new ZernioSandboxError("sandbox_setup_required", 409);
    }
    const [created] = existing ? [] : await tx.insert(conversationsTable).values({
      type: "external", channel: "whatsapp", title: "WhatsApp Sandbox",
      createdById: actorId, assignedToId: actorId, externalContactId: contact.id, externalThreadId: contactKey,
      unmatched: true, readReceiptsEnabled: false,
      metadata: { sandboxSetupId: settings.setupId, sandboxThreadIdentity: identity },
    }).returning();
    const conversation = existing ?? created;
    if (!conversation || sandboxInboxSetupId(conversation.metadata) !== settings.setupId) {
      throw new Error("Sandbox inbox conversation does not match the active setup");
    }

    let lastMessageAt = conversation.lastMessageAt;
    let lastInboundAt = conversation.lastInboundAt;
    let lastMessagePreview = conversation.lastMessagePreview;
    let changed = false;
    // A sent attachment has a private copy keyed to the provider receipt.
    // A later sync can carry that receipt in either ID field.
    const receipts = (row: typeof chat.messages[number]) => [row.id, row.platformMessageId]
      .filter((id): id is string => !!id).map(id => sandboxSentMediaId(settings.setupId, id));
    const outgoing = chat.messages.filter(row => row.direction === "outgoing").flatMap(receipts);
    const sent = new Set(outgoing.length ? (await tx.select({ key: messagesTable.externalMessageId }).from(messagesTable)
      .where(and(eq(messagesTable.conversationId, conversation.id), eq(messagesTable.direction, "outbound"),
        inArray(messagesTable.externalMessageId, outgoing)))).map(row => row.key) : []);
    for (const row of chat.messages) {
      const externalMessageId = remoteMessageKey(row.id);
      const incoming = row.direction === "incoming";
      if (!incoming && receipts(row).some(id => sent.has(id))) continue;
      const sentAt = new Date(row.sentAt);
      const [prior] = await tx.select({ id: messagesTable.id, metadata: messagesTable.metadata,
        conversationId: messagesTable.conversationId, direction: messagesTable.direction }).from(messagesTable)
        .where(and(eq(messagesTable.channel, "whatsapp"), eq(messagesTable.externalMessageId, externalMessageId))).for("update");
      if (prior && (prior.conversationId !== conversation.id || prior.direction !== (incoming ? "inbound" : "outbound")))
        throw new ZernioSandboxError("sandbox_setup_required", 409);
      const existingMetadata = storedAttachments.safeParse(prior?.metadata);
      const attachments = existingMetadata.success ? [...existingMetadata.data.attachments] : [];
      const documentCount = attachments.length;
      for (const doc of row.documents) {
        if (attachments.length >= 32 || attachments.some(previous => previous.id === doc.id)) continue;
        attachments.push({
          id: doc.id, name: doc.name, mimeType: doc.mimeType, type: doc.kind,
          encryptedMedia: encryptString(JSON.stringify({ accountId: snapshot.sender.accountId, mediaId: doc.mediaId })),
        });
      }
      if (prior) {
        if (attachments.length > documentCount) {
          await tx.update(messagesTable).set({ metadata: { attachments } })
            .where(and(eq(messagesTable.id, prior.id), eq(messagesTable.conversationId, conversation.id)));
          changed = true;
        }
        continue;
      }
      await tx.insert(messagesTable).values({
        conversationId: conversation.id, content: row.text ?? "", channel: "whatsapp",
        direction: incoming ? "inbound" : "outbound", status: incoming ? "received" : "sent",
        externalMessageId, sentAt, createdAt: sentAt, metadata: { attachments },
      }).onConflictDoNothing({ target: [messagesTable.channel, messagesTable.externalMessageId] });
      if (!lastMessageAt || sentAt >= lastMessageAt) {
        lastMessageAt = sentAt;
        lastMessagePreview = (row.text?.trim() || attachments[0]?.name || "").slice(0, 200);
      }
      if (incoming && (!lastInboundAt || sentAt > lastInboundAt)) lastInboundAt = sentAt;
      changed = true;
    }
    if (!changed) return { id: conversation.id, revision: conversation.updatedAt.toISOString() };
    const [updated] = await tx.update(conversationsTable).set({ lastMessageAt, lastInboundAt, lastMessagePreview })
      .where(eq(conversationsTable.id, conversation.id))
      .returning({ updatedAt: conversationsTable.updatedAt });
    return { id: conversation.id, revision: updated.updatedAt.toISOString() };
  });
}

export function presentSandboxInboxAttachments(messageId: number, metadata: unknown) {
  const parsed = storedAttachments.safeParse(metadata);
  return {
    attachments: parsed.success
      ? parsed.data.attachments.map(({ name, mimeType, type }, index) => ({
        name, mimeType, type, url: `/api/inbox/media/${messageId}/${index}`,
      }))
      : [],
  };
}

export function sandboxInboxAttachment(metadata: unknown, index: number): StoredAttachment | undefined {
  const parsed = storedAttachments.safeParse(metadata);
  return parsed.success ? parsed.data.attachments[index] : undefined;
}

export async function loadSandboxInboxMedia(setupId: string, attachment: StoredAttachment) {
  const settings = await getSandboxInboxSettings();
  if (settings?.setupId !== setupId || !zernioSandboxAllowed()) {
    throw new ZernioSandboxError("sandbox_setup_required", 409);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(decryptString(attachment.encryptedMedia));
  } catch {
    throw new ZernioSandboxError("sandbox_attachment_missing", 404);
  }
  const sent = z.object({ localKey: z.string(), setupId: z.literal(setupId) }).safeParse(decoded);
  if (sent.success) {
    const key = sent.data.localKey;
    if (!key.startsWith("/objects/inbox/sandbox/" + setupId + "/") || key.includes("..")) {
      throw new ZernioSandboxError("sandbox_attachment_missing", 404);
    }
    try {
      const file = await storage.getObjectEntityFile(key);
      const [bytes] = await file.download();
      const mimeType = attachment.mimeType || "application/octet-stream";
      return { bytes, mimeType, name: ensureAttachmentFilenameExtension(attachment.name, mimeType) };
    } catch {
      throw new ZernioSandboxError("sandbox_attachment_unavailable", 502);
    }
  }
  // Saving a copy to a CRM profile does not grant future access to it via
  // the message. Only the verified provider may serve the incoming original.
  let ref: z.infer<typeof mediaReference>;
  try {
    ref = mediaReference.parse(decoded);
  } catch {
    throw new ZernioSandboxError("sandbox_attachment_missing", 404);
  }
  return readStoredZernioSandboxMedia(settings.apiKey, settings.phone, {
    ...ref, name: attachment.name, mimeType: attachment.mimeType,
  });
}

/** Keep the verified test conversation out of generic messaging and within its original admin scope. */
export const guardSandboxInboxConversation: RequestHandler = async (req, res, next) => {
  const id = Number(req.params.id);
  if (process.env.APP_BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN || !req.user
    || !Number.isSafeInteger(id) || id <= 0) {
    next();
    return;
  }
  const [sandbox] = await db.select({ metadata: conversationsTable.metadata }).from(conversationsTable)
    .where(and(eq(conversationsTable.id, id), sql`${conversationsTable.metadata}->>'sandboxSetupId' IS NOT NULL`));
  if (!sandbox) { next(); return; }
  if (!canManageZernioSandbox(req) || !req.baseUrl.startsWith("/api/inbox/conversations/")) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  if (!["GET", "HEAD"].includes(req.method) && req.get("origin") !== ZERNIO_SANDBOX_STAGING_ORIGIN) {
    res.status(403).json({ error: "sandbox_origin_required" });
    return;
  }
  const path = req.path;
  if (path === "/lead-suggestion"
    || (req.method === "POST" && ["/messages", "/templates", "/application-intake/execute", "/summarize"].includes(path))
    || (req.method !== "GET" && (path === "/bot" || path === "/provider-block"))) {
    res.status(403).json({ error: "sandbox_unavailable" });
    return;
  }
  next();
};
