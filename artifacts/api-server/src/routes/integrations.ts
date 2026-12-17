import { lockWriteActor, handleWriteAuthorityError } from "../lib/writeAuthority";
import { privateSession } from "../lib/sensitiveRecordAccess";
import { Router, type IRouter, type Request, type Response } from "express";
import { db, integrationsTable, auditLogsTable } from "@workspace/db";
import { and, eq, ne } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission } from "../lib/auth";
import { ADMIN_ROLES } from "../lib/roles";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { clearConfigCache } from "@workspace/integrations-anthropic-ai";
import { invalidateSmtpCache } from "../lib/email";
import crypto from "crypto";
import { isLiveIntegrationsEnabled, liveModeReason } from "../lib/inbox/liveMode";
import { resolveZernioWhatsAppAccount, listZernioWhatsAppTemplates } from "../lib/inbox/zernioTemplates";
import { EncryptionKeyUnavailableError, encryptConfig, decryptConfig, isEncrypted } from "../lib/encryption";
import { maskSecrets, mergeConfig } from "../lib/configMasking";
import { META_API_VERSION } from "../lib/inbox/channels/meta-shared";
import { isAnthropicConnectionKey } from "../lib/documentAiConnection";
import { simulatedIntegrationTestResult, unsupportedIntegrationTestResult } from "../lib/integrationTestResult";
import { cityWeatherOutboundEnabled, testOpenWeatherConnection } from "../lib/cityWeather";
import { smtpConnectionTestAllowed } from "../lib/smtpConnectionPolicy";
import { verifyEmailSenderConnection } from "../lib/notifications/emailSenderAccounts";
import { EmailLibraryError } from "../lib/notifications/emailTemplateLibrary";
import { ZERNIO_SANDBOX_KEY } from "../lib/inbox/zernioWhatsAppSandbox";
import zernioSandboxRouter, { canManageZernioSandbox } from "./zernioWhatsAppSandbox";

const router: IRouter = Router();

const LIVE_GATED_KEYS = new Set(["whatsapp", "web_form", "facebook_messenger", "instagram", "zernio"]);
type IntegrationTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function encryptionFailureResponse(res: Response, error: unknown): boolean {
  if (!(error instanceof EncryptionKeyUnavailableError)) return false;
  res.status(503).json({
    error: error.code,
    message:
      "Secure integration storage is not configured for this local API. Set ENCRYPTION_KEY or SESSION_SECRET, restart the API, then save the key again.",
  });
  return true;
}

function publicIntegrationConfig(config: Record<string, any> | null | undefined): {
  config: Record<string, any>;
  requiresCredentialReset: boolean;
} {
  const decrypted = decryptConfig(config);
  const requiresCredentialReset = Object.values(decrypted).some(isEncrypted);
  const safeConfig = Object.fromEntries(
    Object.entries(decrypted).map(([key, value]) => [key, isEncrypted(value) ? "" : value]),
  );
  return { config: maskSecrets(safeConfig), requiresCredentialReset };
}

async function writeIntegrationAudit(
  tx: IntegrationTransaction,
  req: Request,
  action: "update_integration" | "toggle_integration",
  resourceId: number,
  changes: { key: string; isEnabled: boolean },
): Promise<void> {
  await tx.insert(auditLogsTable).values({
    userId: req.user!.id,
    action,
    resource: "integration",
    resourceId,
    changes: JSON.stringify(changes),
    ipAddress: req.ip || null,
  });
}

router.get("/integrations/live-mode", requireAuth, requireRole(...ADMIN_ROLES), privateSession, requirePermission("settings.view"), async (req, res): Promise<void> => {
  res.json({ live: isLiveIntegrationsEnabled(), reason: liveModeReason(),
    ...(canManageZernioSandbox(req) ? { zernioWhatsAppSandbox: true } : {}) });
});

router.use("/integrations/zernio/whatsapp-sandbox", zernioSandboxRouter);

router.get("/integrations", requireAuth, requireRole(...ADMIN_ROLES), privateSession, requirePermission("settings.view"), async (_req, res): Promise<void> => {
  const integrations = await db
    .select()
    .from(integrationsTable)
    .where(ne(integrationsTable.key, ZERNIO_SANDBOX_KEY))
    .orderBy(integrationsTable.category, integrationsTable.name);

  const masked = integrations.map((i) => ({ ...i, ...publicIntegrationConfig(i.config as Record<string, any>) }));

  res.json({ data: masked });
});

router.get("/integrations/:key", requireAuth, requireRole(...ADMIN_ROLES), privateSession, requirePermission("settings.view"), async (req, res): Promise<void> => {
  const [integration] = await db
    .select()
    .from(integrationsTable)
    .where(and(eq(integrationsTable.key, String(req.params.key)), ne(integrationsTable.key, ZERNIO_SANDBOX_KEY)));

  if (!integration) {
    res.status(404).json({ error: "Integration not found" });
    return;
  }

  res.json({ ...integration, ...publicIntegrationConfig(integration.config as Record<string, any>) });
});

router.put("/integrations/:key", requireAuth, requireRole(...ADMIN_ROLES), privateSession, requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const key = String(req.params.key).trim().toLowerCase();
  if (key === ZERNIO_SANDBOX_KEY) {
    res.status(404).json({ error: "Integration not found" });
    return;
  }
  const { name, category, isEnabled, config } = req.body;

  if (!name || !category) {
    res.status(400).json({ error: "Name and category are required" });
    return;
  }

  if ((key.startsWith("claude:") || key.startsWith("anthropic:")) && !isAnthropicConnectionKey(key)) {
    res.status(400).json({ error: "Invalid Anthropic connection key" });
    return;
  }
  if (isAnthropicConnectionKey(key) && category !== "ai") {
    res.status(400).json({ error: "Anthropic connections must use the ai category" });
    return;
  }

  if (LIVE_GATED_KEYS.has(key) && isEnabled === true && !isLiveIntegrationsEnabled()) {
    res.status(403).json({
      error: "live_integrations_disabled",
      message:
        "Live integrations are disabled by the deployment environment.",
    });
    return;
  }

  // WhatsApp cannot be enabled without an app secret — webhook signature
  // verification is mandatory and would reject every inbound otherwise.
  if (key === "whatsapp" && isEnabled === true) {
    const incomingCfg = (config || {}) as Record<string, any>;
    // We need the merged plaintext to validate; pull existing decrypted state.
    const existingForCheck = (await db.select().from(integrationsTable).where(eq(integrationsTable.key, key)))[0];
    const existingPlainCfg = existingForCheck ? decryptConfig(existingForCheck.config as Record<string, any>) : {};
    const merged = { ...existingPlainCfg, ...incomingCfg };
    if (!merged.appSecret || !merged.webhookVerifyToken) {
      res.status(400).json({
        error: "whatsapp_secrets_required",
        message: "WhatsApp cannot be enabled without both an App Secret and a Webhook Verify Token (required to authenticate inbound webhooks).",
      });
      return;
    }
  }

  const [existing] = await db
    .select()
    .from(integrationsTable)
    .where(eq(integrationsTable.key, key));

  let result;
  if (existing) {
    // Decrypt the stored config before merging so masked-incoming detection works on plaintext.
    const existingPlain = decryptConfig(existing.config as Record<string, any>);
    const mergedConfig = mergeConfig(existingPlain, config || {});
    if (Object.values(mergedConfig).some(isEncrypted)) {
      res.status(409).json({
        error: "integration_credential_reset_required",
        message:
          "The saved credential was encrypted with a different local key. Enter the API key again, then save the connection.",
      });
      return;
    }
    if (key === "web_form" && !mergedConfig.formId) mergedConfig.formId = crypto.randomUUID();
    if (key === "web_form" && !mergedConfig.secret) mergedConfig.secret = crypto.randomBytes(24).toString("hex");
    let toStore;
    try {
      toStore = encryptConfig(mergedConfig);
    } catch (error) {
      if (encryptionFailureResponse(res, error)) return;
      throw error;
    }
    result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["settings.view", "settings.edit"]);
      const [updated] = await tx
        .update(integrationsTable)
        .set({
          name,
          category,
          isEnabled: isEnabled ?? existing.isEnabled,
          config: toStore,
        })
        .where(and(eq(integrationsTable.id, existing.id), eq(integrationsTable.key, key),
          eq(integrationsTable.isEnabled, existing.isEnabled), eq(integrationsTable.config, existing.config),
          eq(integrationsTable.name, existing.name), eq(integrationsTable.category, existing.category)))
        .returning();
      if (!updated) return null;
      await writeIntegrationAudit(tx, req, "update_integration", updated.id, { key, isEnabled: updated.isEnabled });
      return updated;
    });
  } else {
    const initialConfig: Record<string, any> = { ...(config || {}) };
    if (key === "web_form") {
      if (!initialConfig.formId) initialConfig.formId = crypto.randomUUID();
      if (!initialConfig.secret) initialConfig.secret = crypto.randomBytes(24).toString("hex");
    }
    let toStore;
    try {
      toStore = encryptConfig(initialConfig);
    } catch (error) {
      if (encryptionFailureResponse(res, error)) return;
      throw error;
    }
    result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["settings.view", "settings.edit"]);
      const [created] = await tx
        .insert(integrationsTable)
        .values({ key, name, category, isEnabled: isEnabled ?? false, config: toStore })
        .returning();
      await writeIntegrationAudit(tx, req, "update_integration", created.id, { key, isEnabled: created.isEnabled });
      return created;
    });
  }

  if (!result) {
    res.status(409).json({ error: "integration_version_conflict" });
    return;
  }

  if (isAnthropicConnectionKey(key)) {
    clearConfigCache();
  }
  if (key === "smtp") invalidateSmtpCache();
  res.json({ ...result, ...publicIntegrationConfig(result.config as Record<string, any>) });
});

router.patch("/integrations/:key/toggle", requireAuth, requireRole(...ADMIN_ROLES), privateSession, requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const integrationKey = String(req.params.key).trim().toLowerCase();
  const [existing] = await db
    .select()
    .from(integrationsTable)
    .where(and(eq(integrationsTable.key, integrationKey), ne(integrationsTable.key, ZERNIO_SANDBOX_KEY)));

  if (!existing) {
    res.status(404).json({ error: "Integration not found" });
    return;
  }

  const willEnable = !existing.isEnabled;
  if (LIVE_GATED_KEYS.has(integrationKey) && willEnable && !isLiveIntegrationsEnabled()) {
    res.status(403).json({
      error: "live_integrations_disabled",
      message:
        "Live integrations are disabled by the deployment environment.",
    });
    return;
  }

  // Same WA secrets check as PUT — toggling must not bypass mandatory creds.
  if (integrationKey === "whatsapp" && willEnable) {
    const plain = decryptConfig(existing.config as Record<string, any>);
    if (!plain.appSecret || !plain.webhookVerifyToken) {
      res.status(400).json({
        error: "whatsapp_secrets_required",
        message: "WhatsApp cannot be enabled without both an App Secret and a Webhook Verify Token (required to authenticate inbound webhooks).",
      });
      return;
    }
  }

  const result = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["settings.view", "settings.edit"]);
    const [updated] = await tx
      .update(integrationsTable)
      .set({ isEnabled: willEnable })
      .where(and(eq(integrationsTable.id, existing.id), eq(integrationsTable.key, integrationKey),
          eq(integrationsTable.isEnabled, existing.isEnabled), eq(integrationsTable.config, existing.config),
          eq(integrationsTable.name, existing.name), eq(integrationsTable.category, existing.category)))
      .returning();
    if (!updated) return null;
    await writeIntegrationAudit(tx, req, "toggle_integration", updated.id, { key: integrationKey, isEnabled: updated.isEnabled });
    return updated;
  });

  if (!result) {
    res.status(409).json({ error: "integration_version_conflict" });
    return;
  }

  if (isAnthropicConnectionKey(integrationKey)) {
    clearConfigCache();
  }
  if (integrationKey === "smtp") invalidateSmtpCache();
  res.json({ ...result, ...publicIntegrationConfig(result.config as Record<string, any>) });
});

router.post("/integrations/:key/test", requireAuth, requireRole(...ADMIN_ROLES), privateSession, requirePermission("settings.view", "settings.edit"), async (req, res): Promise<void> => {
  const integrationKey = String(req.params.key).trim().toLowerCase();
  const [integration] = await db
    .select()
    .from(integrationsTable)
    .where(and(eq(integrationsTable.key, String(req.params.key)), ne(integrationsTable.key, ZERNIO_SANDBOX_KEY)));

  if (!integration) {
    res.status(404).json({ error: "Integration not found" });
    return;
  }

  // Side-effecting provider checks remain behind the live-integration gate.
  // OpenAI and Anthropic use their read-only Models APIs below: an explicit
  // admin click verifies key + model access without generating content.
  const outboundCheckAllowed = integrationKey === "openweather"
    ? cityWeatherOutboundEnabled()
    : integrationKey === "smtp" ? smtpConnectionTestAllowed() : isLiveIntegrationsEnabled();
  if (
    (LIVE_GATED_KEYS.has(integrationKey) || integrationKey === "meta_ads" || integrationKey === "smtp" || integrationKey === "openweather")
    && !outboundCheckAllowed
  ) {
    res.json(simulatedIntegrationTestResult("Live credential check was skipped; simulated mode is not health evidence."));
    return;
  }

  const config = decryptConfig(integration.config as Record<string, any>);

  if (Object.values(config).some(isEncrypted)) {
    res.status(409).json({
      success: false,
      error: "integration_credential_reset_required",
      message: "This API instance cannot decrypt the saved credential. Enter the API key again and save the connection before testing it.",
    });
    return;
  }

  // Explicit admin-only read, like the model lookups below. /users/me would
  // require account:read. Never request private avatars or start a render.
  if (integrationKey === "heygen") {
    const fail = (message: string) => {
      res.json({ success: false, verified: false, simulated: false, status: "failed", message });
    };
    const apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
    if (!apiKey) return fail("HeyGen API key is not configured.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const unexpected = "Unexpected HeyGen response. Connection could not be verified.";
    try {
      const response = await fetch("https://api.heygen.com/v3/avatars?ownership=public&limit=1", {
        method: "GET", redirect: "error", signal: controller.signal, cache: "no-store",
        headers: { "X-Api-Key": apiKey, Accept: "application/json" },
      });
      if (response.status === 401) return fail("HeyGen rejected the API key. It may be invalid or expired.");
      if (response.status === 403) return fail("HeyGen denied access. Check the Avatars Read permission.");
      if (response.status === 429) return fail("HeyGen rate limit reached. Try again later.");
      if (response.status >= 500) return fail("HeyGen is temporarily unavailable. Try again later.");
      if (response.status !== 200 || !response.body ||
          response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
        return fail(unexpected);

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 64 * 1024) return fail(unexpected);
        chunks.push(value);
      }
      const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!Array.isArray(result?.data) || typeof result.has_more !== "boolean" || result.error)
        return fail(unexpected);
      res.json({ success: true, verified: true, simulated: false, status: "verified",
        message: "HeyGen avatar read access verified. Video generation was not tested." });
    } catch (error) {
      if (error instanceof SyntaxError) return fail(unexpected);
      fail(controller.signal.aborted ? "HeyGen verification timed out." : "Network error during HeyGen verification.");
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    return;
  }

  if (integrationKey === "meta_ads") {
    const fail = (message: string) => {
      res.json({ success: false, verified: false, simulated: false, status: "failed", message });
    };
    const token = typeof config.accessToken === "string" ? config.accessToken.trim() : "";
    if (!token || /\s/.test(token)) return fail("Check the Meta access token.");
    // Never round large IDs or accept a caller-controlled path, fields or host.
    const id = typeof config.adAccountId === "string" ? config.adAccountId.trim().replace(/^act_/, "") : "";
    if (!/^[1-9]\d{0,31}$/.test(id)) return fail("Enter a numeric Ad Account ID, optionally prefixed with act_.");

    // Marketing API version is independent of the messaging integrations.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const unexpected = "Unexpected Meta response. Ad account access could not be verified.";
    const limited = "Meta rate limit reached. Try again later.";
    try {
      const response = await fetch(`https://graph.facebook.com/v27.0/act_${id}?fields=id,account_id`, {
        method: "GET", redirect: "error", cache: "no-store", signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      if (response.status === 429) return fail(limited);
      if (response.status >= 500) return fail("Meta is temporarily unavailable.");
      if (!response.body || response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
        return fail(unexpected);
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 32 * 1024) return fail(unexpected);
        chunks.push(value);
      }
      const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const code = result?.error?.code;
      if ([4, 17, 341, 80004].includes(code)) return fail(limited);
      if (code === 190 || response.status === 401) return fail("Meta rejected the access token. Check its validity and expiry.");
      if (code === 100) return fail("Check the Meta ad account ID or access to this account.");
      if (code === 10 || (Number.isInteger(code) && code >= 200 && code <= 299) || response.status === 403)
        return fail("Meta denied permission. Check ads_read and access to this ad account.");
      if (response.status !== 200 || result?.error !== undefined ||
          typeof result?.id !== "string" || typeof result.account_id !== "string") return fail(unexpected);
      if (result.id !== "act_" + id || result.account_id !== id) return fail("Meta ad account ID mismatch.");
      res.json({ success: true, verified: true, simulated: false, status: "verified",
        message: "Meta ad account read access verified. Lead Ads, Conversions API and ad publishing were not tested." });
    } catch (error) {
      if (error instanceof SyntaxError) return fail(unexpected);
      fail(controller.signal.aborted ? "Meta verification timed out." : "Network error during Meta verification.");
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    return;
  }

  if (integrationKey === "openai") {
    if (!config.apiKey) {
      res.json({ success: false, message: "OpenAI API key is not configured" });
      return;
    }
    try {
      const client = new OpenAI({ apiKey: String(config.apiKey), timeout: 15_000, maxRetries: 0 });
      await client.models.retrieve(String(config.model || "gpt-6.1-sol"));
      res.json({ success: true, message: "Connection test passed — OpenAI API key and selected model are available" });
    } catch (err: any) {
      const msg = err?.status === 401
        ? "Invalid OpenAI API key"
        : err?.status === 429
          ? "Rate limited. Try again later."
          : err?.status === 404
            ? "The selected OpenAI model is not available to this project"
            : "Connection could not be verified";
      res.json({ success: false, message: msg });
    }
    return;
  }

  if (integrationKey === "openweather") {
    if (!config.apiKey) {
      res.json({ success: false, message: "OpenWeather API key is not configured" });
      return;
    }
    try {
      await testOpenWeatherConnection(String(config.apiKey));
      res.json({ success: true, message: "OpenWeather connection verified successfully" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "";
      const code = ["weather_provider_http_401", "weather_provider_http_429", "weather_hourly_quota_exhausted"].includes(detail)
        ? detail : "weather_sync_failed";
      const message = code === "weather_provider_http_401"
        ? "OpenWeather rejected the API key"
        : code === "weather_provider_http_429"
          ? "OpenWeather rate limit reached; try again later"
          : code === "weather_hourly_quota_exhausted"
            ? "The local hourly OpenWeather quota is full; try again after the rolling window resets"
          : "OpenWeather connection could not be verified";
      res.json({ success: false, message, code });
    }
    return;
  }

  if (isAnthropicConnectionKey(String(req.params.key).trim().toLowerCase())) {
    if (!config.apiKey) {
      res.json({ success: false, message: "API key is not configured" });
      return;
    }
    try {
      const client = new Anthropic({ apiKey: config.apiKey, timeout: 15_000, maxRetries: 0 });
      await client.models.retrieve(String(config.model || "claude-sonnet-5-5"));
      res.json({ success: true, message: "Connection test passed — Anthropic API key and selected model are available" });
    } catch (err: any) {
      const msg = err?.status === 401
        ? "Invalid API key"
        : err?.status === 429
          ? "Rate limited. Try again later."
          : err?.status === 404
            ? "The selected Anthropic model is not available to this workspace"
          : "Connection could not be verified";
      res.json({ success: false, message: msg });
    }
    return;
  }

  if (String(req.params.key) === "smtp") {
    if (!config.host || !config.username || !config.password) {
      res.json({ success: false, message: "SMTP host, username, and password are required" });
      return;
    }
    try {
      await verifyEmailSenderConnection(0, {
        host: config.host,
        port: parseInt(config.port, 10) || 587,
        username: config.username,
        password: config.password,
      }, undefined, 15_000, "connection-test");
      res.json({ success: true, verificationExecuted: true, code: "SMTP_CONNECTION_VERIFIED", message: "SMTP connection verified successfully" });
    } catch (err: any) {
      res.status(err instanceof EmailLibraryError ? err.status : 503).json({ success: false,
        error: err instanceof EmailLibraryError ? err.code : "SMTP_CONNECTION_FAILED" });
    }
    return;
  }

  if (String(req.params.key) === "whatsapp") {
    if (!isLiveIntegrationsEnabled()) {
      res.json(simulatedIntegrationTestResult("Live credential check was skipped; simulated mode is not health evidence."));
      return;
    }
    if (!config.phoneNumberId || !config.accessToken) {
      res.json({ success: false, message: "Phone Number ID and Access Token are required" });
      return;
    }
    try {
      const r = await fetch(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(config.phoneNumberId)}`,
        { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${config.accessToken}` } },
      );
      await r.body?.cancel();
      res.json({ success: r.ok, message: r.ok ? "WhatsApp Cloud API credentials verified" : "WhatsApp credentials could not be verified" });
    } catch {
      res.json({ success: false, message: "WhatsApp connection failed" });
    }
    return;
  }

  if (String(req.params.key) === "facebook_messenger") {
    if (!isLiveIntegrationsEnabled()) {
      res.json(simulatedIntegrationTestResult("Live credential check was skipped; simulated mode is not health evidence."));
      return;
    }
    if (!config.pageId || !config.pageAccessToken) {
      res.json({ success: false, message: "Page ID and Page Access Token are required" });
      return;
    }
    try {
      const r = await fetch(
        `https://graph.facebook.com/${META_API_VERSION}/${encodeURIComponent(config.pageId)}?fields=name`,
        { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${config.pageAccessToken}` } },
      );
      await r.body?.cancel();
      res.json({ success: r.ok, message: r.ok ? "Messenger credentials verified" : "Messenger credentials could not be verified" });
    } catch {
      res.json({ success: false, message: "Messenger connection failed" });
    }
    return;
  }

  if (String(req.params.key) === "instagram") {
    if (!isLiveIntegrationsEnabled()) {
      res.json(simulatedIntegrationTestResult("Live credential check was skipped; simulated mode is not health evidence."));
      return;
    }
    if (!config.igBusinessAccountId || !config.pageAccessToken) {
      res.json({ success: false, message: "Instagram Business Account ID and Page Access Token are required" });
      return;
    }
    try {
      const r = await fetch(
        `https://graph.facebook.com/${META_API_VERSION}/${encodeURIComponent(config.igBusinessAccountId)}?fields=username`,
        { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${config.pageAccessToken}` } },
      );
      await r.body?.cancel();
      res.json({ success: r.ok, message: r.ok ? "Instagram credentials verified" : "Instagram credentials could not be verified" });
    } catch {
      res.json({ success: false, message: "Instagram connection failed" });
    }
    return;
  }

  if (String(req.params.key) === "web_form") {
    if (!config.formId || !config.secret) {
      res.json({ success: false, message: "Web form has no formId/secret yet — save first to generate" });
      return;
    }
    if (!isLiveIntegrationsEnabled()) {
      res.json(simulatedIntegrationTestResult("Web form configuration exists, but live submission was not verified."));
      return;
    }
    res.json({ success: true, verified: true, simulated: false, status: "verified", message: "Web form is live — submissions will be accepted." });
    return;
  }

  if (String(req.params.key) === "zernio") {
    if (!config.apiKey || !config.webhookSecret) {
      res.json({ success: false, message: "API Key and Webhook Secret are required" });
      return;
    }
    if (!isLiveIntegrationsEnabled()) {
      res.json(simulatedIntegrationTestResult("Live credential check was skipped; simulated mode is not health evidence."));
      return;
    }
    try {
      const acct = await resolveZernioWhatsAppAccount();
      if (!acct) {
        res.json({ success: false, message: "Zernio accountId çözülemedi — önce WhatsApp channel account'ı kaydet/bağla." });
        return;
      }
      const outcome = await listZernioWhatsAppTemplates(acct.externalAccountId);
      if (outcome.ok) {
        res.json({ success: true, message: "Zernio API key doğrulandı (WhatsApp templates erişilebilir)." });
      } else {
        res.json({ success: false, message: "Zernio credentials could not be verified" });
      }
    } catch {
      res.json({ success: false, message: "Zernio connection failed" });
    }
    return;
  }

  res.json(unsupportedIntegrationTestResult("No real connection verifier is implemented for this integration."));
});

router.use(handleWriteAuthorityError);
export default router;
