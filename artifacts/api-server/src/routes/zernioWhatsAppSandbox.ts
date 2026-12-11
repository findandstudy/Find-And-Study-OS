import { Router, type IRouter, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { db, auditLogsTable, integrationsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole } from "../lib/auth";
import { decryptString, encryptString, isEncrypted, isEncryptionKeyConfigured } from "../lib/encryption";
import { checkAndIncrementRateLimit } from "../lib/pgRateLimiter";
import {
  activateZernioSandbox, readZernioSandbox, readZernioSandboxChat, sandboxApiKey, sandboxPhone,
  sendZernioSandboxChat, ZernioSandboxError,
  ZERNIO_SANDBOX_KEY, ZERNIO_SANDBOX_STAGING_ORIGIN, zernioSandboxAllowed,
} from "../lib/inbox/zernioWhatsAppSandbox";

const router: IRouter = Router();
const condition = eq(integrationsTable.key, ZERNIO_SANDBOX_KEY);
const configSchema = z.object({ apiKey: sandboxApiKey, phone: sandboxPhone }).strict();
const setupIdSchema = z.string().uuid();
const storedConfigSchema = configSchema.extend({ setupId: setupIdSchema });
const activationSchema = z.object({ setupId: setupIdSchema }).strict();
const chatCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), setupId: setupIdSchema }).strict(),
  z.object({ action: z.literal("reply"), setupId: setupIdSchema, requestId: z.string().uuid(),
    message: z.string().trim().min(1).max(4096) }).strict(),
]);
const remoteWindowMs = 60_000;

export function canManageZernioSandbox(req: Request): boolean {
  return req.user?.isActive === true && req.user.role === "super_admin"
    && !req.apiTokenAuth && zernioSandboxAllowed();
}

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

function readConfig(config: unknown) {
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

function handleProviderError(res: Response, error: unknown) {
  if (!(error instanceof ZernioSandboxError)) throw error;
  res.status(error.httpStatus).json({ error: error.code });
}

router.get("/", async (_req, res) => {
  const [row] = await db.select({ config: integrationsTable.config }).from(integrationsTable).where(condition);
  const config = readConfig(row?.config);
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
  const config = readConfig(row?.config);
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
      const config = readConfig(row?.config);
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
  const config = readConfig(row?.config);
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

router.post("/chat", limitProviderRequests, async (req, res) => {
  const command = chatCommand.safeParse(req.body);
  if (!command.success) {
    res.status(400).json({ error: "sandbox_chat_input_invalid" });
    return;
  }
  try {
    const accepted = await db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2000ms'`);
      const [row] = await tx.select().from(integrationsTable).where(condition).for("update");
      const config = readConfig(row?.config);
      if (!row || !config || command.data.setupId !== config.setupId) return false;
      await sendZernioSandboxChat(config.apiKey, config.phone, command.data, () =>
        checkAndIncrementRateLimit("zernio-wa-sandbox:chat-start", 1, remoteWindowMs));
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
