import { z } from "zod";

export const ZERNIO_SANDBOX_KEY = "zernio_whatsapp_sandbox";
export const ZERNIO_SANDBOX_STAGING_ORIGIN = "https://staging.findandstudy.com";

export function zernioSandboxAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "production" || env.APP_BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN
    || env.BASE_URL !== ZERNIO_SANDBOX_STAGING_ORIGIN
    || !/^staging-\d{8}T\d{6}Z-[a-f0-9]{12}$/.test(env.RELEASE_ID ?? "")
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

const base = "https://zernio.com/api/v1";
const numbersPath = "/phone-numbers";
const sessionsPath = "/whatsapp/sandbox/sessions";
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
    | "sandbox_rate_limited", readonly httpStatus: number) {
    super(code);
  }
}

async function providerJson(
  apiKey: string,
  path: typeof numbersPath | typeof sessionsPath,
  phone?: string,
): Promise<unknown> {
  const failure = phone
    ? new ZernioSandboxError("sandbox_activation_unknown", 502)
    : new ZernioSandboxError("provider_unavailable", 502);
  const signal = AbortSignal.timeout(5_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(base + path, {
      method: phone ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + apiKey,
        Accept: "application/json",
        ...(phone ? { "Content-Type": "application/json" } : {}),
      },
      body: phone ? JSON.stringify({ phone }) : undefined,
      redirect: "error",
      signal,
    });
    if (response.body) reader = response.body.getReader();
    if (response.status === 401 || response.status === 403) throw new ZernioSandboxError("provider_denied", 422);
    if (response.status === 429) throw new ZernioSandboxError("sandbox_rate_limited", 429);
    if (phone && response.status === 400) throw new ZernioSandboxError("sandbox_activation_rejected", 422);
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

export async function readZernioSandbox(apiKey: string, phone: string): Promise<SandboxStatus> {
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
  if (current.some(item => "+" + item.phoneE164 !== phone) || current.length > 1) return { status: "other_phone" };
  const match = current[0];
  if (match && (match.status === "pending" || match.status === "active")) {
    return { status: match.status, expiresAt: match.expiresAt };
  }
  return { status: "ready" };
}

export async function activateZernioSandbox(
  apiKey: string,
  phone: string,
  reserveActivation: () => Promise<boolean>,
): Promise<SandboxStatus> {
  const current = await readZernioSandbox(apiKey, phone);
  if (current.status !== "ready") return current;
  if (!await reserveActivation()) throw new ZernioSandboxError("sandbox_rate_limited", 429);
  const result = await providerJson(apiKey, sessionsPath, phone);
  const started = z.object({ session }).safeParse(result);
  if (started.success) {
    const { phoneE164, status, expiresAt } = started.data.session;
    if ("+" + phoneE164 === phone && Date.parse(expiresAt) > Date.now() && (status === "pending" || status === "active")) {
      return { status, expiresAt };
    }
  }
  throw new ZernioSandboxError("sandbox_activation_unknown", 502);
}
