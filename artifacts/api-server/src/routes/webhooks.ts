import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import express from "express";
import rateLimit from "express-rate-limit";
import { db, integrationsTable, channelAccountsTable } from "@workspace/db";
import { eq, and, isNull, sql } from "drizzle-orm";
import { signedWhatsAppSender } from "../lib/inbox/identityResolver";
import { processInboundMessage } from "../lib/inbox/processInbound";
import { maybeAutoReply } from "../lib/inbox/botAutoReply";
import { verifyWhatsAppSignature, parseWhatsAppWebhook, type WhatsAppConfig } from "../lib/inbox/channels/whatsapp";
import { parseWebFormPayload, parseWebFormReplayEnvelope, verifyWebFormReplaySignature } from "../lib/inbox/channels/webForm";
import { verifyMetaSignature, hasMetaChanges } from "../lib/inbox/channels/meta-shared";
import { parseMessengerWebhook, type MessengerConfig } from "../lib/inbox/channels/messenger";
import { parseInstagramWebhook, type InstagramConfig } from "../lib/inbox/channels/instagram";
import { CHANNEL_MESSENGER, CHANNEL_INSTAGRAM } from "../lib/inbox/channels/constants";
import { resolveInboundAccount, parseAccountConfig } from "../lib/inbox/channelAccountConfig";
import { zernioWebhookChannel, existingZernioWebhookAccount } from "../lib/inbox/webhookAccountIdentity";
import { decryptConfig, decryptString } from "../lib/encryption";
import { logAudit } from "../lib/auth";
import crypto from "crypto";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { getRateLimitIp } from "../lib/clientIp";

/**
 * Per-IP rate limiter for inbound webhook endpoints. Backed by PostgreSQL so
 * all PM2 workers share the same counters. Limits are generous enough not to
 * throttle legitimate WA Cloud / web-form bursts.
 */
const WEBHOOK_WINDOW_MS = 60 * 1000;
const webhookLimiter = rateLimit({
  windowMs: WEBHOOK_WINDOW_MS,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many webhook requests" },
  store: new PgRateLimitStore(WEBHOOK_WINDOW_MS, "webhook"),
  keyGenerator: (req) => getRateLimitIp(req),
});

const router: IRouter = Router();

/**
 * Mounted before express.json() so the raw body is available for HMAC.
 * After verification, payload is parsed inside each handler.
 *
 * Limit matches the global parser cap (1 MB) so unauthenticated webhook
 * routes don't widen the DoS surface beyond the rest of the API
 * (Sprint 1 / C3 — body-size hardening).
 */
const rawJson = express.raw({ type: "application/json", limit: "1mb" });

/**
 * Captures the raw body for ANY content-type (json, x-www-form-urlencoded, multipart, text)
 * so HMAC can be verified, then parses based on Content-Type into req.body.
 * Used by the public web-form webhook which is typically posted from an HTML form.
 *
 * Same 1 MB cap as rawJson (Sprint 1 / C3).
 */
const rawAny = express.raw({ type: () => true, limit: "1mb" });

interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

function parseRawByContentType(req: Request, _res: Response, next: NextFunction): void {
  const raw = req.body as Buffer;
  (req as RequestWithRawBody).rawBody = raw;
  const ct = String(req.headers["content-type"] || "").toLowerCase();
  try {
    if (!raw || raw.length === 0) {
      req.body = {};
    } else if (ct.includes("application/json")) {
      req.body = JSON.parse(raw.toString("utf8"));
    } else if (ct.includes("application/x-www-form-urlencoded")) {
      const params = new URLSearchParams(raw.toString("utf8"));
      const obj: Record<string, string> = {};
      params.forEach((v, k) => {
        obj[k] = v;
      });
      req.body = obj;
    } else {
      // Best-effort: try JSON, otherwise leave as raw text under a `text` field
      try {
        req.body = JSON.parse(raw.toString("utf8"));
      } catch {
        req.body = { text: raw.toString("utf8") };
      }
    }
  } catch {
    req.body = {};
  }
  next();
}

async function getWhatsAppConfig(): Promise<WhatsAppConfig | null> {
  const [row] = await db.select().from(integrationsTable).where(eq(integrationsTable.key, "whatsapp"));
  if (!row || !row.isEnabled) return null;
  return (decryptConfig(row.config as Record<string, any>) as WhatsAppConfig) || {};
}

type WhatsAppSigningSecretCandidate = {
  source: "matched_account" | "legacy_integration" | "configured_account";
  appSecret: string;
};

/**
 * Build the closed set of trusted Meta app secrets that may sign a WhatsApp
 * delivery. Multiple phone numbers can belong to the same Meta app, while old
 * installations may still keep the app secret in the legacy integration row.
 * Trying only the phone-number row makes a valid delivery fail when that row's
 * copied secret is stale. We never accept an unsigned request and never source
 * a secret from the request itself.
 */
async function getWhatsAppSigningSecretCandidates(
  matchedConfig: WhatsAppConfig | null,
  legacyConfig: WhatsAppConfig | null,
): Promise<WhatsAppSigningSecretCandidate[]> {
  const candidates: WhatsAppSigningSecretCandidate[] = [];
  const seen = new Set<string>();
  const add = (source: WhatsAppSigningSecretCandidate["source"], value: unknown) => {
    if (typeof value !== "string" || !value || seen.has(value)) return;
    seen.add(value);
    candidates.push({ source, appSecret: value });
  };
  add("matched_account", matchedConfig?.appSecret);
  add("legacy_integration", legacyConfig?.appSecret);
  try {
    const rows = await db
      .select({ configEncrypted: channelAccountsTable.configEncrypted })
      .from(channelAccountsTable)
      .where(and(eq(channelAccountsTable.channel, "whatsapp"), eq(channelAccountsTable.provider, "direct"), eq(channelAccountsTable.isActive, true)));
    for (const row of rows) add("configured_account", parseAccountConfig(row.configEncrypted).appSecret);
  } catch (err) {
    console.error("[WEBHOOK] WhatsApp signing-secret candidate lookup failed", err);
  }
  return candidates;
}

async function getMessengerConfig(): Promise<MessengerConfig | null> {
  const [row] = await db.select().from(integrationsTable).where(eq(integrationsTable.key, "facebook_messenger"));
  if (!row || !row.isEnabled) return null;
  return (decryptConfig(row.config as Record<string, any>) as MessengerConfig) || {};
}

async function getInstagramConfig(): Promise<InstagramConfig | null> {
  const [row] = await db.select().from(integrationsTable).where(eq(integrationsTable.key, "instagram"));
  if (!row || !row.isEnabled) return null;
  return (decryptConfig(row.config as Record<string, any>) as InstagramConfig) || {};
}

async function ensureChannelAccount(channel: string, displayName: string, externalAccountId?: string): Promise<number | null> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2000ms'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '5000ms'`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('channel-account-management'), 0)`);
      if (externalAccountId) {
        const existing = await tx
          .select()
          .from(channelAccountsTable)
          .where(and(eq(channelAccountsTable.channel, channel), eq(channelAccountsTable.provider, "direct"), eq(channelAccountsTable.externalAccountId, externalAccountId)))
          .limit(2);
        // A known disabled or ambiguous identity must not escape into legacy
        // processing or create a second active row.
        if (existing.length > 0) return existing.length === 1 && existing[0].isActive ? existing[0].id : null;
        const [created] = await tx
          .insert(channelAccountsTable)
          .values({ channel, provider: "direct", displayName, externalAccountId, status: "active" })
          .returning();
        return created.id;
      }
      const existing = await tx.select().from(channelAccountsTable)
        .where(and(eq(channelAccountsTable.channel, channel), eq(channelAccountsTable.provider, "direct"), isNull(channelAccountsTable.externalAccountId)))
        .limit(2);
      if (existing.length > 0) return existing.length === 1 && existing[0].isActive ? existing[0].id : null;
      const [created] = await tx
        .insert(channelAccountsTable)
        .values({ channel, provider: "direct", displayName, status: "active" })
        .returning();
      return created.id;
    });
  } catch (err) {
    // Infrastructure/lock failures must remain retryable provider failures;
    // only a known inactive/ambiguous account may be acknowledged as ignored.
    throw err;
  }
}

const MIME_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

/**
 * Derive a meaningful attachment name when the provider payload carries no
 * explicit filename: prefer the last URL path segment (when it has an
 * extension), otherwise "<type>.<ext>" from the mime type, otherwise the type.
 */
// One-time-per-boot flag for the inbound-attachment key diagnostic log.
let attachmentKeysLogged = false;

function deriveAttachmentName(url: string, type: string, mimeType?: string): string | undefined {
  try {
    const seg = decodeURIComponent(new URL(String(url)).pathname.split("/").pop() ?? "");
    if (seg && /\.[A-Za-z0-9]{2,5}$/.test(seg)) return seg;
  } catch {
    // not a parseable URL — fall through to mime-based naming
  }
  const ext = mimeType ? MIME_EXT[String(mimeType).split(";")[0].trim().toLowerCase()] : undefined;
  const base = type && type !== "file" ? type : "document";
  if (ext) return `${base}.${ext}`;
  return type && type !== "file" ? type : undefined;
}

function asRec(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

/**
 * Extract the WhatsApp Business phone_number_id from a webhook payload. This is
 * the per-account identifier used to pick the correct channel_account secret.
 * Path: entry[].changes[].value.metadata.phone_number_id
 */
function extractWhatsAppPhoneNumberId(payload: unknown): string | undefined {
  const entries = Array.isArray(asRec(payload).entry) ? (asRec(payload).entry as unknown[]) : [];
  for (const e of entries) {
    const changes = Array.isArray(asRec(e).changes) ? (asRec(e).changes as unknown[]) : [];
    for (const c of changes) {
      const meta = asRec(asRec(asRec(c).value).metadata);
      const id = meta.phone_number_id;
      if (typeof id === "string" && id) return id;
      if (id != null) return String(id);
    }
  }
  return undefined;
}

/**
 * Extract the receiving Meta account id (page id for Messenger, IG-scoped id
 * for Instagram DMs) from a Meta messaging payload. Prefers the per-message
 * recipient.id and falls back to entry[].id.
 */
function extractMetaRecipientId(payload: unknown): string | undefined {
  const entries = Array.isArray(asRec(payload).entry) ? (asRec(payload).entry as unknown[]) : [];
  for (const e of entries) {
    const messaging = Array.isArray(asRec(e).messaging) ? (asRec(e).messaging as unknown[]) : [];
    for (const evt of messaging) {
      const rid = asRec(asRec(evt).recipient).id;
      if (typeof rid === "string" && rid) return rid;
      if (rid != null) return String(rid);
    }
  }
  for (const e of entries) {
    const eid = asRec(e).id;
    if (typeof eid === "string" && eid) return eid;
    if (eid != null) return String(eid);
  }
  return undefined;
}

/**
 * Gather every webhook verify token that should be accepted for a channel:
 * the active channel_accounts' tokens plus the legacy single-config token.
 * Used by the GET (subscription challenge) handlers so any connected account
 * under the same Meta app can complete verification.
 */
async function gatherVerifyTokens(channel: string, legacyToken?: string): Promise<string[]> {
  const tokens = new Set<string>();
  if (legacyToken) tokens.add(legacyToken);
  try {
    const rows = await db
      .select()
      .from(channelAccountsTable)
      .where(and(eq(channelAccountsTable.channel, channel), eq(channelAccountsTable.provider, "direct"), eq(channelAccountsTable.isActive, true)));
    for (const r of rows) {
      const cfg = parseAccountConfig(r.configEncrypted);
      const t = cfg.webhookVerifyToken;
      if (typeof t === "string" && t) tokens.add(t);
    }
  } catch (err) {
    console.error("[WEBHOOK] gatherVerifyTokens error:", err);
  }
  return [...tokens];
}

router.get("/webhooks/whatsapp", webhookLimiter, async (req: Request, res: Response): Promise<void> => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  const legacy = await getWhatsAppConfig();
  const expectedTokens = await gatherVerifyTokens("whatsapp", legacy?.webhookVerifyToken);
  const matches = typeof token === "string" && expectedTokens.some((t) => t === token);
  if (mode === "subscribe" && matches && challenge) {
    res.status(200).send(String(challenge));
    return;
  }
  logAudit(null, "webhook_auth_failed", "webhook:whatsapp:verify", undefined, {
    mode: String(mode || ""),
    hasToken: Boolean(token),
    hasExpected: expectedTokens.length > 0,
  }, req.ip);
  res.status(403).send("Forbidden");
});

router.post("/webhooks/whatsapp", webhookLimiter, rawJson, async (req: Request, res: Response): Promise<void> => {
  const sig = req.headers["x-hub-signature-256"] as string | undefined;
  const raw = req.body as Buffer;

  // Parse the payload up front ONLY to route to the correct per-account secret
  // (by phone_number_id). The HMAC below is still computed over the raw bytes,
  // so picking the secret from the parsed body never weakens verification.
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Invalid JSON" });
    return;
  }

  const phoneNumberId = extractWhatsAppPhoneNumberId(payload);
  // Per-account first; fall back to the legacy single-config integration only
  // when no active channel_account matches the inbound phone_number_id.
  const perAccount = await resolveInboundAccount<WhatsAppConfig>("whatsapp", phoneNumberId);
  const legacyConfig = await getWhatsAppConfig();
  const config = perAccount?.config ?? legacyConfig;
  if (!config) {
    res.status(200).json({ ok: true, ignored: "integration disabled" });
    return;
  }

  // Always verify against a closed set of configured secrets. This supports
  // several phone numbers under one Meta app without weakening authentication.
  const secretCandidates = await getWhatsAppSigningSecretCandidates(perAccount?.config ?? null, legacyConfig);
  const matchedSecret = secretCandidates.find((candidate) =>
    verifyWhatsAppSignature(raw, sig, candidate.appSecret),
  );
  if (!matchedSecret) {
    logAudit(null, "webhook_auth_failed", "webhook:whatsapp", undefined, {
      reason: "invalid_or_missing_signature",
      hasSig: Boolean(sig),
      configuredSecretCount: secretCandidates.length,
      perAccount: Boolean(perAccount),
    }, req.ip);
    console.warn("[WEBHOOK] WhatsApp signature verification failed", {
      hasSig: Boolean(sig),
      configuredSecretCount: secretCandidates.length,
    });
    res.status(401).json({ error: "Invalid or missing signature" });
    return;
  }
  if (matchedSecret.source !== "matched_account") {
    console.info("[WEBHOOK] WhatsApp signature accepted via configured fallback", {
      phoneNumberIdPresent: Boolean(phoneNumberId),
      matchedSource: matchedSecret.source,
      perAccount: Boolean(perAccount),
    });
  }

  const messages = parseWhatsAppWebhook(payload);
  if (messages.length === 0) {
    res.status(200).json({ ok: true, processed: 0 });
    return;
  }

  const channelAccountId = perAccount
    ? perAccount.channelAccountId
    : await ensureChannelAccount("whatsapp", "WhatsApp Business", phoneNumberId ?? config.phoneNumberId);
  if (channelAccountId == null) {
    res.status(200).json({ ok: true, ignored: "account unavailable" });
    return;
  }

  let processed = 0;
  // Inbound text messages that are eligible to trigger the intake bot. We only
  // act on fresh (non-duplicate) inbound text — duplicate webhook deliveries are
  // dropped here AND again by the engine's idempotency claim.
  const botCandidates: Array<{ conversationId: number; inboundMessageId: number }> = [];
  for (const m of messages) {
    try {
      const result = await processInboundMessage({
        channel: "whatsapp",
        channelAccountId,
        // A fallback integration can accept an event for delivery, but only
        // the receiving number's own signature can authorize a CRM link.
        verifiedSender: phoneNumberId && m.receivingPhoneNumberId === phoneNumberId &&
          (matchedSecret.source === "matched_account" ||
            (matchedSecret.source === "legacy_integration" && !perAccount && legacyConfig?.phoneNumberId === phoneNumberId))
          ? signedWhatsAppSender("direct", channelAccountId, phoneNumberId, m.fromPhone, m.fromPhone) : undefined,
        contact: {
          externalId: m.fromPhone,
          displayName: m.displayName,
          phone: m.fromPhone,
        },
        message: {
          externalMessageId: m.externalMessageId,
          text: m.text,
          externalThreadId: m.externalThreadId,
          receivedAt: m.receivedAt,
          metadata: { raw: safeWhatsAppMediaMetadata(m.raw) },
        },
      });
      processed++;
      if (!result.duplicate && result.messageId > 0 && m.text && m.text.trim()) {
        botCandidates.push({ conversationId: result.conversationId, inboundMessageId: result.messageId });
      }
    } catch (err) {
      console.error("[WEBHOOK] WA process error:", err);
    }
  }
  res.status(200).json({ ok: true, processed });

  // Fire the intake bot AFTER acking the webhook so delivery latency never
  // gates Meta's 200. maybeAutoReply is self-guarding: it no-ops when the
  // per-conversation bot is off and is idempotent against duplicate triggers.
  for (const cand of botCandidates) {
    void maybeAutoReply(cand).catch((err) => {
      console.error("[WEBHOOK] WA auto-reply error:", err);
    });
  }
});

// ---------------------------------------------------------------------------
// Unified Meta webhook (Facebook Messenger + Instagram DMs)
//
// Meta delivers Messenger and Instagram events to ONE callback URL and signs
// every request with the (single) Meta App secret. The `object` field on the
// payload tells the channels apart: "page" → Messenger, "instagram" → IG DMs.
// WhatsApp keeps its own /webhooks/whatsapp route untouched.
// ---------------------------------------------------------------------------

router.get("/webhooks/meta", webhookLimiter, async (req: Request, res: Response): Promise<void> => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  const [messengerCfg, instagramCfg] = await Promise.all([getMessengerConfig(), getInstagramConfig()]);
  const [msgrTokens, igTokens] = await Promise.all([
    gatherVerifyTokens(CHANNEL_MESSENGER, messengerCfg?.webhookVerifyToken),
    gatherVerifyTokens(CHANNEL_INSTAGRAM, instagramCfg?.webhookVerifyToken),
  ]);
  const expectedTokens = [...new Set([...msgrTokens, ...igTokens])];
  const matches = typeof token === "string" && expectedTokens.some((t) => t === token);
  if (mode === "subscribe" && matches && challenge) {
    res.status(200).send(String(challenge));
    return;
  }
  logAudit(null, "webhook_auth_failed", "webhook:meta:verify", undefined, {
    mode: String(mode || ""),
    hasToken: Boolean(token),
    hasExpected: expectedTokens.length > 0,
  }, req.ip);
  res.status(403).send("Forbidden");
});

router.post("/webhooks/meta", webhookLimiter, rawJson, async (req: Request, res: Response): Promise<void> => {
  const sig = req.headers["x-hub-signature-256"] as string | undefined;
  const raw = req.body as Buffer;

  // Parse the payload up front to route to the correct channel + per-account
  // secret (by the receiving page/IG id). The HMAC below is still computed over
  // the raw bytes, so this never weakens verification.
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Invalid JSON" });
    return;
  }

  const object = (payload && typeof payload === "object")
    ? (payload as { object?: unknown }).object
    : undefined;

  let channel: "messenger" | "instagram";
  let displayName: string;
  if (object === "page") {
    channel = CHANNEL_MESSENGER;
    displayName = "Facebook Messenger";
  } else if (object === "instagram") {
    channel = CHANNEL_INSTAGRAM;
    displayName = "Instagram";
  } else {
    res.status(200).json({ ok: true, ignored: `unknown object: ${String(object)}` });
    return;
  }

  // Resolve the receiving account (per-account first, legacy fallback). The
  // legacy config for the OTHER channel is irrelevant here since `object`
  // already disambiguated Messenger vs Instagram.
  const externalAccountId = extractMetaRecipientId(payload);
  const perAccount = await resolveInboundAccount<MessengerConfig & InstagramConfig>(channel, externalAccountId);
  const legacyCfg = perAccount
    ? null
    : channel === CHANNEL_MESSENGER
      ? await getMessengerConfig()
      : await getInstagramConfig();
  const config = perAccount?.config ?? legacyCfg;
  if (!config) {
    res.status(200).json({ ok: true, ignored: `${channel} disabled` });
    return;
  }

  // verifyMetaSignature returns false when the secret OR the header is missing,
  // so unsigned payloads are always rejected.
  if (!verifyMetaSignature(raw, sig, config.appSecret)) {
    logAudit(null, "webhook_auth_failed", "webhook:meta", undefined, {
      reason: "invalid_or_missing_signature",
      hasSig: Boolean(sig),
      hasSecret: Boolean(config.appSecret),
      perAccount: Boolean(perAccount),
    }, req.ip);
    console.warn("[WEBHOOK] Meta signature verification failed", {
      hasSig: Boolean(sig),
      hasSecret: Boolean(config.appSecret),
    });
    res.status(401).json({ error: "Invalid or missing signature" });
    return;
  }

  if (hasMetaChanges(payload)) {
    console.log(`[WEBHOOK] Meta ${channel} change event (feed/comment/mention) — skipped (handled in comments phase)`);
  }

  const messages = channel === CHANNEL_MESSENGER
    ? parseMessengerWebhook(payload)
    : parseInstagramWebhook(payload);

  if (messages.length === 0) {
    res.status(200).json({ ok: true, processed: 0 });
    return;
  }

  const fallbackExternalId = channel === CHANNEL_MESSENGER
    ? (config as MessengerConfig).pageId
    : (config as InstagramConfig).igBusinessAccountId || (config as InstagramConfig).pageId;
  const channelAccountId = perAccount
    ? perAccount.channelAccountId
    : await ensureChannelAccount(channel, displayName, externalAccountId ?? fallbackExternalId);
  if (channelAccountId == null) {
    res.status(200).json({ ok: true, ignored: "account unavailable" });
    return;
  }

  let processed = 0;
  const botCandidates: Array<{ conversationId: number; inboundMessageId: number }> = [];
  for (const m of messages) {
    try {
      const result = await processInboundMessage({
        channel,
        channelAccountId,
        contact: {
          externalId: m.externalUserId,
          displayName: m.displayName,
        },
        message: {
          externalMessageId: m.externalMessageId,
          text: m.text,
          // Each user has one DM thread per page/account; key the thread by
          // the sender's page-/IG-scoped id.
          externalThreadId: m.externalUserId,
          receivedAt: m.timestamp,
          metadata: { attachments: m.attachments },
        },
      });
      processed++;
      if (!result.duplicate && result.messageId > 0 && m.text && m.text.trim()) {
        botCandidates.push({
          conversationId: result.conversationId,
          inboundMessageId: result.messageId,
        });
      }
    } catch (err) {
      console.error("[WEBHOOK] Meta process error:", err);
    }
  }
  res.status(200).json({ ok: true, processed });

  // Acknowledge Meta before any AI/provider work. The engine is idempotent and
  // short-circuits when the global or per-conversation switch is off.
  for (const candidate of botCandidates) {
    void maybeAutoReply(candidate).catch((err) => {
      console.error(`[WEBHOOK] Meta ${channel} auto-reply error:`, err);
    });
  }
});

function timingSafeEq(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}

function safeWhatsAppMediaMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const source = raw as Record<string, unknown>;
  const type = typeof source.type === "string" ? source.type.slice(0, 40) : "";
  const safe: Record<string, unknown> = type ? { type } : {};
  if (!["image", "document", "video", "audio"].includes(type)) return safe;
  const media = source[type];
  if (!media || typeof media !== "object") return safe;
  const input = media as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const key of ["id", "mime_type", "filename", "file_name", "caption"]) {
    if (typeof input[key] === "string") picked[key] = String(input[key]).slice(0, 500);
  }
  safe[type] = picked;
  return safe;
}

function safeZernioAttachmentMetadata(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object") return {};
  const message = (body as Record<string, any>).message;
  if (!message || typeof message !== "object" || !Array.isArray(message.attachments)) return {};
  return {
    message: {
      attachments: message.attachments.slice(0, 20).map((item: unknown) => {
        if (!item || typeof item !== "object") return {};
        const att = item as Record<string, any>;
        const payload = att.payload && typeof att.payload === "object" ? att.payload : {};
        const pick = (source: Record<string, any>) => Object.fromEntries(
          ["id", "name", "fileName", "filename", "mimeType", "mime_type"]
            .filter((key) => typeof source[key] === "string")
            .map((key) => [key, String(source[key]).slice(0, 500)]),
        );
        return { ...pick(att), payload: pick(payload) };
      }),
    },
  };
}

async function handleWebFormPost(req: Request, res: Response): Promise<void> {
  const [integ] = await db.select().from(integrationsTable).where(eq(integrationsTable.key, "web_form"));
  if (!integ || !integ.isEnabled) {
    res.status(200).json({ ok: true, ignored: "integration disabled" });
    return;
  }
  const cfg = decryptConfig((integ.config as Record<string, any>) || {});

  // If a formId path param was supplied, verify it matches the configured formId.
  const formIdParam = req.params.formId;
  if (formIdParam && cfg.formId && formIdParam !== cfg.formId) {
    console.warn("[WEBHOOK] web_form formId mismatch", { provided: formIdParam });
    res.status(404).json({ error: "Unknown form id" });
    return;
  }

  // Web-form ingestion is server-to-server. An enabled integration without a
  // secret is a dangerous misconfiguration, not an invitation to fail open.
  // Authenticators are accepted ONLY via request headers, which a server-to-server
  // caller controls but a public browser embed cannot supply without exposing the
  // secret. Accepts either:
  //   - HMAC-SHA256 signature in X-Webform-Signature (raw hex digest of the raw body), OR
  //   - shared token in the X-Webform-Token header.
  // The secret is deliberately NOT read from the request body (e.g. `secret_token`
  // or `secret` fields): a body field that ships inside public website HTML is
  // visible to every visitor and provides no real authentication. All comparisons
  // are constant-time.
  if (!cfg.secret || typeof cfg.secret !== "string" || cfg.secret.length < 16) {
    console.error("[WEBHOOK] web_form is enabled without a strong secret");
    res.status(503).json({ error: "Webhook authentication is not configured" });
    return;
  }
  let replayEnvelope: ReturnType<typeof parseWebFormReplayEnvelope>;
  let replayPayloadHash = "";
  {
    const sig = req.headers["x-webform-signature"] as string | undefined;
    const raw = (req as RequestWithRawBody).rawBody;
    const tokenHeader = (req.headers["x-webform-token"] as string | undefined) || undefined;
    replayEnvelope = parseWebFormReplayEnvelope(
      req.headers["x-webform-timestamp"] as string | undefined,
      req.headers["x-webform-request-id"] as string | undefined,
    );
    if (!replayEnvelope) {
      res.status(401).json({ error: "Missing, stale, or invalid webhook replay headers" });
      return;
    }
    const exactRaw = raw ?? Buffer.alloc(0);
    replayPayloadHash = crypto.createHash("sha256").update(exactRaw).digest("hex");
    const sigOk = sig
      ? verifyWebFormReplaySignature(exactRaw, sig, cfg.secret, replayEnvelope)
      : false;
    const tokenOk = timingSafeEq(tokenHeader, cfg.secret);
    if (!sigOk && !tokenOk) {
      logAudit(null, "webhook_auth_failed", "webhook:web_form", undefined, {
        reason: "invalid_or_missing_secret",
        formId: formIdParam || cfg.formId || null,
        hasSig: Boolean(sig),
        hasTokenHeader: Boolean(tokenHeader),
      }, req.ip);
      console.warn("[WEBHOOK] web_form auth failed", {
        hasSig: Boolean(sig),
        hasTokenHeader: Boolean(tokenHeader),
      });
      res.status(401).json({ error: "Invalid or missing webhook secret" });
      return;
    }
  }

  const payload = req.body;
  const submission = parseWebFormPayload(payload);
  if (!submission) {
    res.status(400).json({ error: "Invalid payload" });
    return;
  }

  const channelAccountId = await ensureChannelAccount("web_form", "Web Form", cfg.formId || "default");
  if (channelAccountId == null) {
    res.status(200).json({ ok: true, ignored: "account unavailable" });
    return;
  }

  const formScope = String(cfg.formId || formIdParam || "default").slice(0, 200);
  const claim = await db.execute(sql`
    INSERT INTO web_form_ingest_receipts
      (form_scope, request_id, payload_sha256, request_timestamp, status)
    VALUES
      (${formScope}, ${replayEnvelope.requestId}, ${replayPayloadHash},
       to_timestamp(${replayEnvelope.timestamp}), 'PROCESSING')
    ON CONFLICT (form_scope, request_id) DO NOTHING
    RETURNING status, payload_sha256
  `) as unknown as { rows: Array<{ status: string; payload_sha256: string }> };
  if (claim.rows.length === 0) {
    const existing = await db.execute(sql`
      SELECT status, payload_sha256
      FROM web_form_ingest_receipts
      WHERE form_scope = ${formScope} AND request_id = ${replayEnvelope.requestId}
    `) as unknown as { rows: Array<{ status: string; payload_sha256: string }> };
    const receipt = existing.rows[0];
    if (!receipt || receipt.payload_sha256 !== replayPayloadHash) {
      res.status(409).json({ error: "Webhook request id conflicts with different content" });
      return;
    }
    if (receipt.status === "COMPLETED") {
      res.status(200).json({ ok: true, replayed: true });
      return;
    }
    res.status(receipt.status === "PROCESSING" ? 202 : 409).json({
      ok: receipt.status === "PROCESSING",
      replayed: true,
      status: receipt.status.toLowerCase(),
    });
    return;
  }

  try {
    // A form secret authenticates the submitting system, not the visitor.
    // Never let another submission inherit a previously matched contact.
    const submissionKey = "web-form:" + crypto.createHash("sha256")
      .update(JSON.stringify([channelAccountId, replayEnvelope.requestId, replayPayloadHash])).digest("hex");
    const result = await processInboundMessage({
      channel: "web_form",
      channelAccountId,
      contact: {
        externalId: submissionKey,
        displayName: submission.fromName,
        email: submission.email,
        phone: submission.phone,
        metadata: { agentRef: submission.agentRef },
      },
      message: {
        externalMessageId: submission.externalMessageId,
        text: submission.text,
        externalThreadId: submissionKey,
        receivedAt: submission.receivedAt,
        metadata: { agentRef: submission.agentRef, raw: submission.raw },
      },
    });

    await db.execute(sql`
      UPDATE web_form_ingest_receipts
      SET status = 'COMPLETED', completed_at = now()
      WHERE form_scope = ${formScope}
        AND request_id = ${replayEnvelope.requestId}
        AND payload_sha256 = ${replayPayloadHash}
        AND status = 'PROCESSING'
    `);

    // If the request looks like a regular HTML form submission and a redirectUrl is
    // configured, follow it so the user lands on the configured thank-you page.
    const accept = String(req.headers["accept"] || "").toLowerCase();
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    const isHtmlPost = ct.includes("application/x-www-form-urlencoded") && !accept.includes("application/json");
    if (isHtmlPost && cfg.redirectUrl) {
      res.redirect(303, String(cfg.redirectUrl));
      return;
    }
    res.status(200).json({ ok: true, ...result });
  } catch (err) {
    await db.execute(sql`
      UPDATE web_form_ingest_receipts
      SET status = 'FAILED', failed_at = now()
      WHERE form_scope = ${formScope}
        AND request_id = ${replayEnvelope.requestId}
        AND payload_sha256 = ${replayPayloadHash}
        AND status = 'PROCESSING'
    `).catch(() => undefined);
    console.error("[WEBHOOK] web_form process error:", err);
    res.status(500).json({ error: "Processing failed" });
  }
}

router.post("/webhooks/web-form", webhookLimiter, rawAny, parseRawByContentType, handleWebFormPost);
router.post("/webhooks/web-form/:formId", webhookLimiter, rawAny, parseRawByContentType, handleWebFormPost);

// ─── Zernio omnichannel webhook ────────────────────────────────────────────
// Receives unified message events from Zernio (WhatsApp/Instagram/Facebook/
// Telegram). Verified with HMAC-SHA256 using the global webhook secret stored
// in integrations.zernio.webhookSecret. Signature header: X-Late-Signature
// (bare 64-char hex, no "sha256=" prefix — Zernio legacy from getlate.dev).
// Falls back to X-Zernio-Signature for forward compat. Unknown accounts and
// duplicate messageIds are silently swallowed (dedup via processInboundMessage).

function verifyZernioSignature(raw: Buffer, sig: string, secret: string): boolean {
  if (!sig || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(sig.trim(), "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(a, b); } catch { return false; }
}

router.post("/webhooks/zernio", webhookLimiter, rawJson, async (req, res): Promise<void> => {
  const raw = req.body as Buffer;
  const sig = String(
    req.headers["x-late-signature"] ||
    req.headers["x-zernio-signature"] || ""
  );

  // Load Zernio global config (apiKey + webhookSecret).
  const [zernioRow] = await db.select().from(integrationsTable).where(eq(integrationsTable.key, "zernio"));
  if (!zernioRow || !zernioRow.isEnabled) {
    // Not configured or disabled — accept silently so Zernio doesn't retry.
    res.status(200).json({ ok: true });
    return;
  }

  const cfg = decryptConfig(zernioRow.config as Record<string, any>) as { apiKey?: string; webhookSecret?: string };
  // decryptConfig decrypts fields matching enc::v1:: but silently returns the
  // raw ciphertext if decryption throws. Apply decryptString explicitly so the
  // webhookSecret is always resolved to plaintext before HMAC — same pattern
  // used by getZernioApiKey for apiKey. Never log the resolved secret.
  const webhookSecret = decryptString(cfg.webhookSecret || "");
  if (!verifyZernioSignature(raw, sig, webhookSecret)) {
    res.status(401).json({ error: "Invalid signature" });
    return;
  }

  let body: any;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Invalid JSON" });
    return;
  }

  try {
    const m = body?.message;
    const acctPayload = body?.account;

    if (body?.event === "message.received" && m?.direction === "incoming") {
      const zAccountId = String(acctPayload?.id ?? acctPayload?.accountId ?? "");
      const canonicalChannel = zernioWebhookChannel(m.platform ?? acctPayload?.platform);
      if (!canonicalChannel || !/^[A-Za-z0-9_-]{1,160}$/.test(zAccountId)) {
        res.status(200).json({ ok: true, skipped: "unsupported account identity" });
        return;
      }

      const acct = await db.transaction(async (tx) => {
        // Serialize account creation with the management surface. There is no
        // provider identity unique constraint in the legacy registry.
        await tx.execute(sql`SET LOCAL lock_timeout = '2000ms'`);
        await tx.execute(sql`SET LOCAL statement_timeout = '5000ms'`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('channel-account-management'), 0)`);
        const rows = await tx.select().from(channelAccountsTable)
          .where(and(eq(channelAccountsTable.provider, "zernio"), eq(channelAccountsTable.externalAccountId, zAccountId)))
          .limit(2);
        const identity = existingZernioWebhookAccount(rows, canonicalChannel);
        if (identity.kind === "blocked") return null;
        if (identity.kind === "existing") return identity.account;

        // Keep automatic registration for authenticated, previously unseen
        // provider identities only. facebook is canonicalized for new rows;
        // historical facebook rows keep their channel and conversation keys.
        const a = acctPayload ?? {};
        const label = a.displayName || a.username || `${zAccountId.slice(0, 6)}`;
        const [created] = await tx.insert(channelAccountsTable).values({
          channel: canonicalChannel,
          provider: "zernio",
          externalAccountId: zAccountId,
          displayName: `${canonicalChannel.charAt(0).toUpperCase() + canonicalChannel.slice(1)} - ${label}`,
          isActive: true,
          status: "active",
        }).returning();
        return created;
      });

      if (!acct || acct.isActive === false) {
        res.status(200).json({ ok: true, skipped: "inactive channel account" });
        return;
      }
      const platform = acct.channel;

      // One-time diagnostic: log the exact field names Zernio sends on an
      // attachment so we can see whether a real filename/size field exists.
      if (Array.isArray(m.attachments) && m.attachments.length > 0 && !attachmentKeysLogged) {
        attachmentKeysLogged = true;
        try {
          console.log("[ZERNIO] inbound attachment keys:", JSON.stringify(Object.keys(m.attachments[0] ?? {})));
        } catch { /* diagnostic only */ }
      }
      const attachments = Array.isArray(m.attachments) && m.attachments.length > 0
        ? {
            attachments: m.attachments
              .map((att: any) => {
                const url = att.url ?? att.link ?? att.mediaUrl ?? "";
                const type = (att.type ?? "file") as "image" | "video" | "audio" | "file";
                const mimeType = att.mimeType ?? att.contentType ?? att.content_type ?? att.mime_type ?? undefined;
                // Real filename: the proxy uses several field spellings, and the
                // WA Cloud document payload carries `filename`. Fall back to a
                // meaningful name derived from the URL path or the mime type —
                // never leave a bare "file" for documents.
                const explicitName =
                  att.name ?? att.filename ?? att.fileName ?? att.file_name ??
                  att.originalName ?? att.original_name ?? att.title ?? undefined;
                const name = (typeof explicitName === "string" && explicitName.trim())
                  ? explicitName.trim()
                  : deriveAttachmentName(url, type, mimeType);
                return {
                  url,
                  type,
                  name,
                  fileSize: att.size ?? att.fileSize ?? undefined,
                  mimeType,
                };
              })
              .filter((a: any) => a.url),
          }
        : {};

      const senderId = String(m.sender?.id ?? m.sender?.contactId ?? "");
      if (!senderId.trim()) {
        res.status(200).json({ ok: true, skipped: "missing sender identity" });
        return;
      }
      const result = await processInboundMessage({
        channel: platform as any,
        verifiedSender: platform === "whatsapp"
          ? signedWhatsAppSender("zernio", acct.id, zAccountId, senderId, m.sender?.phoneNumber) : undefined,
        channelAccountId: acct.id,
        contact: {
          externalId: senderId,
          displayName: m.sender?.name ?? null,
          phone: platform === "whatsapp"
            ? (m.sender?.phoneNumber ?? m.sender?.id ?? undefined)
            : undefined,
        },
        message: {
          externalMessageId: String(m.platformMessageId ?? m.id),
          text: m.text ?? "",
          externalThreadId: String(m.conversationId ?? body?.conversation?.id ?? ""),
          receivedAt: m.sentAt ? new Date(m.sentAt) : new Date(),
          metadata: { raw: safeZernioAttachmentMetadata(body), ...attachments },
        },
      });

      if (!result.duplicate && result.messageId > 0) {
        (async () => {
          try {
            await maybeAutoReply({
              conversationId: result.conversationId!,
              inboundMessageId: result.messageId!,
            });
          } catch (err) {
            console.error("[ZERNIO] auto-reply error:", err);
          }
        })();
      }
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error("[ZERNIO] webhook processing error:", err);
    res.status(500).json({ error: "Processing failed" });
  }
});

export default router;
