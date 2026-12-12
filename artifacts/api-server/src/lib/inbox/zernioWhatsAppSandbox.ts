import { decryptString, isEncrypted } from "../encryption";
import { z } from "zod";

export const ZERNIO_SANDBOX_KEY = "zernio_whatsapp_sandbox";
export const ZERNIO_SANDBOX_STAGING_ORIGIN = "https://staging.findandstudy.com";

export function zernioSandboxAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "production" || env.APP_BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN
    || env.BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN
    || !/^staging-\d{8}T\d{6}Z-[a-f0-9]{12}(?:-[a-z0-9]{1,24}){0,3}$/.test(env.RELEASE_ID ?? "")
    || env.ALLOW_LIVE_INTEGRATIONS !== "false" || env.EMAIL_DELIVERY_DISABLED !== "true"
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
const maxBodyBytes = 64 * 1024;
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
    | "sandbox_chat_exists" | "sandbox_reply_window_closed" | "sandbox_send_unconfirmed",
  readonly httpStatus: number) {
    super(code);
  }
}

async function providerJson(
  apiKey: string,
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<unknown> {
  const activation = path === sessionsPath && !!body;
  const failure = new ZernioSandboxError(
    activation ? "sandbox_activation_unknown" : body ? "sandbox_send_unconfirmed" : "provider_unavailable", 502,
  );
  const signal = AbortSignal.timeout(5_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + apiKey,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal,
    });
    if (response.body) reader = response.body.getReader();
    if (response.status === 401 || response.status === 403) throw new ZernioSandboxError("provider_denied", 422);
    if (response.status === 429) throw new ZernioSandboxError("sandbox_rate_limited", 429);
    if (activation && response.status === 400) throw new ZernioSandboxError("sandbox_activation_rejected", 422);
    if (!response.ok || !reader || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
      throw failure;
    }
    const buffer = Buffer.allocUnsafe(maxBodyBytes);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > maxBodyBytes) throw failure;
      buffer.set(value, length);
      length += value.byteLength;
    }
    return JSON.parse(buffer.toString("utf8", 0, length));
  } catch (error) {
    if (error instanceof ZernioSandboxError) throw error;
    throw failure;
  } finally {
    void reader?.cancel().catch(() => {});
  }
}

async function lookupSandbox(apiKey: string, phone: string): Promise<{
  sender: z.infer<typeof sandboxNumber>;
  connection: SandboxStatus;
}> {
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
    accountId: z.string(),
    conversationId,
    platform: z.literal("whatsapp"),
    message: z.string().nullable(),
    direction: z.enum(["incoming", "outgoing"]),
    createdAt: z.string().datetime({ offset: true }),
  })).max(20),
});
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
  if (matching.length > 1 || (!matching.length && result.data.pagination.hasMore)) {
    throw new ZernioSandboxError("provider_unavailable", 502);
  }
  const thread = matching[0];
  if (!thread) return null;

  const messagePath = conversationsPath + "/" + encodeURIComponent(thread.id) + "/messages";
  const params = new URLSearchParams({ accountId, sortOrder: "desc", limit: "20" });
  const page = messages.safeParse(await providerJson(apiKey, messagePath + "?" + params));
  if (!page.success || page.data.messages.some(row => row.accountId !== accountId || row.conversationId !== thread.id)) {
    throw new ZernioSandboxError("provider_unavailable", 502);
  }
  const newestInbound = Math.max(0, ...page.data.messages
    .filter(row => row.direction === "incoming")
    .map(row => Date.parse(row.createdAt)));
  const now = Date.now();
  return {
    id: thread.id,
    messagePath,
    replyAllowed: newestInbound <= now && newestInbound > now - 24 * 60 * 60 * 1000,
    messages: page.data.messages.map(row => ({
      id: row.id, direction: row.direction, text: row.message, sentAt: row.createdAt,
    })).sort((left, right) => Date.parse(left.sentAt) - Date.parse(right.sentAt)),
  };
}

export async function readZernioSandboxChat(apiKey: string, phone: string) {
  const { sender, connection } = await lookupSandbox(apiKey, phone);
  const chat = connection.status === "active" ? await readConversation(apiKey, sender.accountId, phone) : null;
  return {
    ...connection, senderNumber: sender.phoneNumber,
    conversation: chat ? { messages: chat.messages, replyAllowed: chat.replyAllowed } : null,
  };
}

export type SandboxChatCommand = { action: "start" } | { action: "reply"; message: string; requestId: string };

export async function sendZernioSandboxChat(
  apiKey: string,
  phone: string,
  command: SandboxChatCommand,
  reserveStart: () => Promise<boolean>,
) {
  const { sender, connection } = await lookupSandbox(apiKey, phone);
  if (connection.status !== "active") throw new ZernioSandboxError("sandbox_session_inactive", 409);
  const thread = await readConversation(apiKey, sender.accountId, phone);
  if (command.action === "start") {
    if (thread) throw new ZernioSandboxError("sandbox_chat_exists", 409);
    if (!await reserveStart()) throw new ZernioSandboxError("sandbox_rate_limited", 429);
    const opened = receiptSchema.safeParse(await providerJson(apiKey, conversationsPath, {
      accountId: sender.accountId, participantId: phone.slice(1),
      templateName: sender.template.name, templateLanguage: sender.template.language, templateParams: [],
    }));
    if (opened.success) return opened.data.data.messageId;
  } else {
    if (!thread) throw new ZernioSandboxError("sandbox_chat_missing", 409);
    if (!thread.replyAllowed) throw new ZernioSandboxError("sandbox_reply_window_closed", 409);
    const sent = receiptSchema.safeParse(await providerJson(apiKey, thread.messagePath, {
      accountId: sender.accountId, message: command.message,
    }, "fas-staging-sandbox-" + command.requestId));
    if (sent.success && sent.data.data.conversationId === thread.id) return sent.data.data.messageId;
  }
  throw new ZernioSandboxError("sandbox_send_unconfirmed", 502);
}
