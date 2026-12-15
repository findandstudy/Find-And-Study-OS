import { createHash } from "node:crypto";
import { validStagingMailMode } from "../stagingRuntime";
import { decryptString, isEncrypted } from "../encryption";
import { detectUploadedFileType } from "../fileUploadValidation";
import { ensureAttachmentFilenameExtension, normalizeJpegDownloadFilename } from "../inboxAttachmentMetadata";
import { z } from "zod";
import { validateWebChatMedia, WebChatMediaValidationError } from "./webChatMedia";

export const ZERNIO_SANDBOX_KEY = "zernio_whatsapp_sandbox";
export const ZERNIO_SANDBOX_STAGING_ORIGIN = "https://staging.findandstudy.com";

export function zernioSandboxAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "production" || env.APP_BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN
    || env.BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN
    || !/^staging-\d{8}T\d{6}Z-[a-f0-9]{12}(?:-[a-z0-9]{1,24}){0,3}$/.test(env.RELEASE_ID ?? "")
    || env.ALLOW_LIVE_INTEGRATIONS !== "false" || !validStagingMailMode(env)
    || env.BACKGROUND_JOBS_ENABLED !== "false" || env.AI_EXTERNAL_AUTO_REPLY_KILL_SWITCH !== "true") return false;
  try {
    const url = new URL(env.DATABASE_URL ?? "");
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "db"
      && (url.port || "5432") === "5432" && url.username === "fas_app"
      && url.pathname === "/fasos_staging" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export const sandboxPhone = z.string().regex(/^\+[1-9]\d{6,14}$/);
export const sandboxApiKey = z.string().regex(/^[A-Za-z0-9_-]{16,256}$/);

const storedConfigSchema = z.object({ apiKey:sandboxApiKey, phone:sandboxPhone, setupId:z.string().uuid() }).strict();

export function parseStoredZernioSandboxConfig(config: unknown) {
  if (!config || typeof config !== "object") return null;
  const { apiKey, phone, setupId } = config as Record<string, unknown>;
  if (typeof apiKey !== "string" || !isEncrypted(apiKey) || typeof phone !== "string" || !isEncrypted(phone)) return null;
  try {
    const result = storedConfigSchema.safeParse({ apiKey: decryptString(apiKey), phone: decryptString(phone), setupId });
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

const base = "https://zernio.com/api/v1";
const numbersPath = "/phone-numbers";
const sessionsPath = "/whatsapp/sandbox/sessions";
const conversationsPath = "/inbox/conversations";
const mediaPath = "/whatsapp/media/";
const maxBodyBytes = 64 * 1024;
const maxMessageBodyBytes = 256 * 1024;
const maxAttachmentBytes = 25 * 1024 * 1024;
const sandboxNumber = z.object({
  isSandbox: z.literal(true),
  phoneNumber: sandboxPhone,
  accountId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  template: z.object({ name: z.literal("sandbox_start"), language: z.literal("en") }),
});
const session = z.object({
  phoneE164: z.string().regex(/^[1-9]\d{6,14}$/),
  status: z.enum(["pending", "active", "expired", "revoked"]),
  expiresAt: z.string().datetime({ offset: true }),
});

export type SandboxStatus =
  | { status: "ready" | "other_phone" }
  | { status: "pending" | "active"; expiresAt: string };

export class ZernioSandboxError extends Error {
  constructor(readonly code: "provider_denied" | "provider_unavailable" | "sandbox_unavailable"
    | "sandbox_phone_invalid" | "sandbox_activation_rejected" | "sandbox_activation_unknown"
    | "sandbox_rate_limited" | "sandbox_session_inactive" | "sandbox_chat_missing"
    | "sandbox_chat_exists" | "sandbox_reply_window_closed" | "sandbox_send_unconfirmed"
    | "sandbox_attachment_missing" | "sandbox_attachment_expired" | "sandbox_attachment_too_large"
    | "sandbox_attachment_unavailable" | "sandbox_setup_required" | "sandbox_document_owner_missing",
  readonly httpStatus: number) {
    super(code);
  }
}

async function readProviderBody(response: Response, maxBytes: number, failure: ZernioSandboxError): Promise<Buffer> {
  if (!response.body) throw failure;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > maxBytes) throw failure;
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

// Enforce the staging boundary at the transport too. Callers include both
// the interactive inbox and the synthetic passport-renewal driver.
function requireSandboxTransport(key: string) {
  if (!zernioSandboxAllowed() || !sandboxApiKey.safeParse(key).success)
    throw new ZernioSandboxError("sandbox_unavailable", 403);
}

export function sandboxThreadIdentity(setupId: string, accountId: string, threadId: string) {
  return createHash("sha256").update(JSON.stringify([setupId, accountId, threadId])).digest("hex");
}

async function providerJson(
  apiKey: string,
  path: string,
  body?: Record<string, unknown> | FormData,
  idempotencyKey?: string,
): Promise<unknown> {
  requireSandboxTransport(apiKey);
  const activation = path === sessionsPath && !!body;
  const failure = new ZernioSandboxError(
    activation ? "sandbox_activation_unknown" : body ? "sandbox_send_unconfirmed" : "provider_unavailable", 502,
  );
  const multipart = body instanceof FormData;
  const signal = AbortSignal.timeout(multipart ? 30_000 : 5_000);
  let response: Response | undefined;
  try {
    response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + apiKey,
        Accept: "application/json",
        ...(body && !multipart ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: multipart ? body : body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal,
    });
    if (response.status === 401 || response.status === 403) throw new ZernioSandboxError("provider_denied", 422);
    if (response.status === 429) throw new ZernioSandboxError("sandbox_rate_limited", 429);
    if (activation && response.status === 400) throw new ZernioSandboxError("sandbox_activation_rejected", 422);
    if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
      throw failure;
    }
    const limit = !body && path.includes("/messages?") ? maxMessageBodyBytes : maxBodyBytes;
    return JSON.parse((await readProviderBody(response, limit, failure)).toString("utf8"));
  } catch (error) {
    if (error instanceof ZernioSandboxError) throw error;
    throw failure;
  } finally {
    if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
  }
}

async function lookupSandbox(apiKey: string, phone: string): Promise<{
  sender: z.infer<typeof sandboxNumber>;
  connection: SandboxStatus;
}> {
  if (!sandboxPhone.safeParse(phone).success) throw new ZernioSandboxError("sandbox_phone_invalid", 422);
  const [numbers, sessions] = await Promise.all([
    providerJson(apiKey, numbersPath),
    providerJson(apiKey, sessionsPath),
  ]);
  const number = z.object({ sandbox: sandboxNumber }).safeParse(numbers);
  if (!number.success) throw new ZernioSandboxError("sandbox_unavailable", 422);
  if (number.data.sandbox.phoneNumber === phone) throw new ZernioSandboxError("sandbox_phone_invalid", 422);
  const listed = z.object({ sessions: z.array(session).max(100) }).safeParse(sessions);
  if (!listed.success) throw new ZernioSandboxError("provider_unavailable", 502);
  const now = Date.now();
  const current = listed.data.sessions.filter(item => Date.parse(item.expiresAt) > now
    && (item.status === "active" || item.status === "pending"));
  const sender = number.data.sandbox;
  if (current.some(item => "+" + item.phoneE164 !== phone) || current.length > 1) {
    return { sender, connection: { status: "other_phone" } };
  }
  const match = current[0];
  if (match && (match.status === "pending" || match.status === "active")) {
    return { sender, connection: { status: match.status, expiresAt: match.expiresAt } };
  }
  return { sender, connection: { status: "ready" } };
}

export async function readZernioSandbox(apiKey: string, phone: string): Promise<SandboxStatus> {
  return (await lookupSandbox(apiKey, phone)).connection;
}

export async function activateZernioSandbox(
  apiKey: string,
  phone: string,
  reserveActivation: () => Promise<boolean>,
): Promise<SandboxStatus> {
  const current = await readZernioSandbox(apiKey, phone);
  if (current.status !== "ready") return current;
  if (!await reserveActivation()) throw new ZernioSandboxError("sandbox_rate_limited", 429);
  const result = await providerJson(apiKey, sessionsPath, { phone });
  const started = z.object({ session }).safeParse(result);
  if (started.success) {
    const { phoneE164, status, expiresAt } = started.data.session;
    if ("+" + phoneE164 === phone && Date.parse(expiresAt) > Date.now() && (status === "pending" || status === "active")) {
      return { status, expiresAt };
    }
  }
  throw new ZernioSandboxError("sandbox_activation_unknown", 502);
}

const conversationId = z.string().min(1).max(240).refine(id => id !== "." && id !== ".." && !/[\x00-\x20/\\]/.test(id));
const conversations = z.object({
  data: z.array(z.object({
    id: conversationId,
    accountId: z.string(),
    platform: z.string(),
    participantId: z.string(),
  })).max(25),
  pagination: z.object({ hasMore: z.boolean() }),
  meta: z.object({ accountsFailed: z.number() }).optional(),
});
const messages = z.object({
  messages: z.array(z.object({
    id: z.string().min(1).max(300),
    platformMessageId: z.string().max(512).nullish(),
    accountId: z.string(),
    conversationId,
    platform: z.literal("whatsapp"),
    message: z.string().nullable(),
    direction: z.enum(["incoming", "outgoing"]),
    createdAt: z.string().datetime({ offset: true }),
    attachments: z.array(z.unknown()).max(32).nullish().catch(null),
    contentNotRetained: z.boolean().optional(),
  })).max(20),
});
const mediaIdentifier = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const providerAttachment = z.object({
  type: z.enum(["file", "document", "image", "audio", "voice", "voice_note"]),
  url: z.string().max(2048).nullish(),
  filename: z.string().max(512).nullish(),
  mimeType: z.string().max(150).nullish(),
  payload: z.object({
    id: mediaIdentifier.optional(),
    filename: z.string().max(512).nullish(),
    mime_type: z.string().max(150).nullish(),
  }).nullish(),
});

function scopedMediaId(raw: z.infer<typeof providerAttachment>, accountId: string): string | undefined {
  if (!raw.url) return raw.payload?.id;
  try {
    const url = new URL(raw.url, base);
    const path = /^\/api\/v1\/whatsapp\/media\/([A-Za-z0-9_-]{1,160})$/.exec(url.pathname);
    const accounts = url.searchParams.getAll("accountId");
    if (url.origin !== new URL(base).origin || url.username || url.password || url.hash || !path
      || accounts.length > 1 || (accounts.length === 1 && accounts[0] !== accountId)
      || (raw.payload?.id && raw.payload.id !== path[1])) return;
    return path[1];
  } catch {
    return;
  }
}

function sandboxDocuments(row: z.infer<typeof messages>["messages"][number], accountId: string) {
  if (row.direction !== "incoming" || row.contentNotRetained) return [];
  const documents = new Map<string, { id: string; mediaId: string; name: string | null; mimeType: string | null; kind: "file" | "image" | "audio" }>();
  for (const raw of row.attachments ?? []) {
    const parsed = providerAttachment.safeParse(raw);
    if (!parsed.success) continue;
    const attachment = parsed.data;
    const mediaId = scopedMediaId(attachment, accountId);
    if (!mediaId) continue;
    const id = createHash("sha256").update(JSON.stringify([accountId, row.id, mediaId])).digest("hex");
    const name = normalizeJpegDownloadFilename(attachment.filename || attachment.payload?.filename);
    const mimeType = (attachment.mimeType || attachment.payload?.mime_type)?.split(";", 1)[0].trim().toLowerCase() || null;
    const audio = ["audio", "voice", "voice_note"].includes(attachment.type) || mimeType?.startsWith("audio/");
    documents.set(id, { id, mediaId, name, mimeType, kind: audio ? "audio" : attachment.type === "image" ? "image" : "file" });
  }
  return [...documents.values()];
}
const receiptSchema = z.object({
  success: z.literal(true),
  data: z.object({ messageId: z.string().min(1), conversationId }),
});

async function readConversation(apiKey: string, accountId: string, phone: string) {
  const query = new URLSearchParams({ platform: "whatsapp", accountId, limit: "25" });
  const result = conversations.safeParse(await providerJson(apiKey, conversationsPath + "?" + query));
  if (!result.success || (result.data.meta?.accountsFailed ?? 0) > 0) {
    throw new ZernioSandboxError("provider_unavailable", 502);
  }
  const matching = result.data.data.filter(row =>
    row.accountId === accountId && row.platform === "whatsapp" && row.participantId.replace(/^\+/, "") === phone.slice(1));
  if (matching.length > 1 || result.data.pagination.hasMore) {
    throw new ZernioSandboxError("provider_unavailable", 502);
  }
  const thread = matching[0];
  if (!thread) return null;

  const messagePath = conversationsPath + "/" + encodeURIComponent(thread.id) + "/messages";
  const params = new URLSearchParams({ accountId, sortOrder: "desc", limit: "20" });
  const page = messages.safeParse(await providerJson(apiKey, messagePath + "?" + params));
  if (!page.success || page.data.messages.some(row => row.accountId !== accountId || row.conversationId !== thread.id) ||
      new Set(page.data.messages.map(row => row.id)).size !== page.data.messages.length) {
    throw new ZernioSandboxError("provider_unavailable", 502);
  }
  const newestInbound = Math.max(0, ...page.data.messages
    .filter(row => row.direction === "incoming" && !row.contentNotRetained)
    .map(row => Date.parse(row.createdAt)));
  const now = Date.now();
  return {
    id: thread.id,
    messagePath,
    replyAllowed: newestInbound <= now && newestInbound > now - 24 * 60 * 60 * 1000,
    messages: page.data.messages.map(row => ({
      id: row.id, platformMessageId: row.platformMessageId, direction: row.direction, text: row.contentNotRetained ? null : row.message, sentAt: row.createdAt,
      documents: sandboxDocuments(row, accountId),
    })).sort((left, right) => Date.parse(left.sentAt) - Date.parse(right.sentAt)),
  };
}

export async function readScopedZernioSandboxChat(apiKey: string, phone: string) {
  const { sender, connection } = await lookupSandbox(apiKey, phone);
  const chat = connection.status === "active" ? await readConversation(apiKey, sender.accountId, phone) : null;
  return { sender, connection, chat };
}

export async function readZernioSandboxChat(apiKey: string, phone: string) {
  const { sender, connection, chat } = await readScopedZernioSandboxChat(apiKey, phone);
  return {
    ...connection, senderNumber: sender.phoneNumber,
    conversation: chat ? {
      messages: chat.messages.map(({ documents, platformMessageId: _privateId, ...message }) => ({
        ...message,
        ...(documents.length ? { attachments: documents.map(({ id, name, mimeType, kind }) => ({ id, name, mimeType, kind })) } : {}),
      })),
      replyAllowed: chat.replyAllowed,
    } : null,
  };
}

export async function readZernioSandboxAttachment(apiKey: string, phone: string, attachmentId: string) {
  const { sender, connection } = await lookupSandbox(apiKey, phone);
  if (connection.status !== "active") throw new ZernioSandboxError("sandbox_session_inactive", 409);
  const chat = await readConversation(apiKey, sender.accountId, phone);
  const document = chat?.messages.flatMap(message => message.documents).find(attachment => attachment.id === attachmentId);
  if (!document) throw new ZernioSandboxError("sandbox_attachment_missing", 404);
  return downloadSandboxMedia(apiKey, sender.accountId, document);
}

/** The account and media reference come from a previously verified server-side inbox snapshot. */
export async function readStoredZernioSandboxMedia(apiKey: string, phone: string, reference: {
  accountId: string;
  mediaId: string;
  name: string | null;
  mimeType: string | null;
}) {
  const { sender, connection } = await lookupSandbox(apiKey, phone);
  if (connection.status !== "active") throw new ZernioSandboxError("sandbox_session_inactive", 409);
  if (sender.accountId !== reference.accountId || !mediaIdentifier.safeParse(reference.mediaId).success) {
    throw new ZernioSandboxError("sandbox_attachment_missing", 404);
  }
  return downloadSandboxMedia(apiKey, sender.accountId, reference);
}

async function downloadSandboxMedia(apiKey: string, accountId: string, document: {
  mediaId: string;
  name: string | null;
  mimeType: string | null;
}) {
  requireSandboxTransport(apiKey);
  const failure = new ZernioSandboxError("sandbox_attachment_unavailable", 502);
  const tooLarge = new ZernioSandboxError("sandbox_attachment_too_large", 413);
  const query = new URLSearchParams({ accountId });
  let response: Response | undefined;
  try {
    response = await fetch(base + mediaPath + document.mediaId + "?" + query, {
      headers: { Authorization: "Bearer " + apiKey },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403) throw new ZernioSandboxError("provider_denied", 422);
    if (response.status === 429) throw new ZernioSandboxError("sandbox_rate_limited", 429);
    if ([400, 404, 410].includes(response.status)) throw new ZernioSandboxError("sandbox_attachment_expired", 410);
    if (!response.ok) throw failure;
    if (Number(response.headers.get("content-length")) > maxAttachmentBytes) throw tooLarge;
    const bytes = await readProviderBody(response, maxAttachmentBytes, tooLarge);
    if (!bytes.length) throw failure;
    const headerType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (headerType === "application/json" || headerType === "text/html") throw failure;
    const mimeType = headerType && headerType !== "application/octet-stream"
      ? headerType
      : (await detectUploadedFileType(bytes))?.mime || document.mimeType || "application/octet-stream";
    const contentType = mimeType.split(";", 1)[0].trim().toLowerCase();
    return { bytes, mimeType: contentType, name: ensureAttachmentFilenameExtension(document.name, contentType) };
  } catch (error) {
    if (error instanceof ZernioSandboxError) throw error;
    throw failure;
  } finally {
    if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
  }
}

export async function validateSandboxUpload(file: Blob & { name: string }) {
  const bytes = Buffer.from(await file.arrayBuffer());
  const validated = await validateWebChatMedia(bytes, file.name, file.type);
  const { mimeType, kind, filename } = validated;
  const voiceNote = kind === "audio" && /^voice-note-.*\.(webm|ogg|m4a)$/i.test(filename);
  if (kind === "video" || mimeType === "image/webp"
    || (kind === "audio" && !voiceNote && !["audio/mpeg", "audio/ogg", "audio/mp4", "audio/aac"].includes(mimeType))) {
    throw new WebChatMediaValidationError("Unsupported WhatsApp attachment.");
  }
  return { bytes, filename, mimeType, kind, voiceNote };
}

export type SandboxChatCommand = { action: "start" } | {
  action: "reply"; message: string; requestId: string; media?: Awaited<ReturnType<typeof validateSandboxUpload>>;
};

export async function sendZernioSandboxChat(
  apiKey: string,
  phone: string,
  command: SandboxChatCommand,
  reserveStart: () => Promise<boolean>,
  expected?: { setupId: string; identity: string },
) {
  const { sender, connection } = await lookupSandbox(apiKey, phone);
  if (connection.status !== "active") throw new ZernioSandboxError("sandbox_session_inactive", 409);
  const thread = await readConversation(apiKey, sender.accountId, phone);
  const ensureActive = () => {
    if (Date.parse(connection.expiresAt) <= Date.now()) throw new ZernioSandboxError("sandbox_session_inactive", 409);
  };
  if (command.action === "start") {
    if (thread) throw new ZernioSandboxError("sandbox_chat_exists", 409);
    if (!await reserveStart()) throw new ZernioSandboxError("sandbox_rate_limited", 429);
    ensureActive();
    const opened = receiptSchema.safeParse(await providerJson(apiKey, conversationsPath, {
      accountId: sender.accountId, participantId: phone.slice(1),
      templateName: sender.template.name, templateLanguage: sender.template.language, templateParams: [],
    }));
    if (opened.success) return opened.data.data.messageId;
  } else {
    if (!thread) throw new ZernioSandboxError("sandbox_chat_missing", 409);
    if (expected && sandboxThreadIdentity(expected.setupId, sender.accountId, thread.id) !== expected.identity)
      throw new ZernioSandboxError("sandbox_setup_required", 409);
    if (!thread.replyAllowed) throw new ZernioSandboxError("sandbox_reply_window_closed", 409);
    let body: FormData | Record<string, unknown> = { accountId: sender.accountId, message: command.message };
    if (command.media) {
      const { bytes, filename, mimeType, kind, voiceNote } = command.media;
      // Binary delivery to this verified thread only. Never publish a storage URL.
      const form = new FormData();
      form.set("accountId", sender.accountId);
      form.set("attachment", new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);
      form.set("attachmentType", kind);
      if (voiceNote) form.set("voiceNote", "true");
      if (command.message) form.set("message", command.message);
      body = form;
    }
    ensureActive();
    const sent = receiptSchema.safeParse(await providerJson(apiKey, thread.messagePath, body,
      "fas-staging-sandbox-" + command.requestId));
    if (sent.success && sent.data.data.conversationId === thread.id) return sent.data.data.messageId;
  }
  throw new ZernioSandboxError("sandbox_send_unconfirmed", 502);
}
