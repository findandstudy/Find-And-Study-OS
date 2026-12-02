import { createHash } from "node:crypto";
import { classifyEmailTransportReceipt, isEmailMailbox } from "../emailDeliveryPolicy";
import { smtpConnectionErrorCode, smtpConnectionTestAllowed } from "../smtpConnectionPolicy";
import { EmailLibraryError } from "./emailTemplateLibrary";

export function smtpTestDomains(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = (env.SMTP_TEST_EMAIL_ALLOWED_DOMAINS ?? "").split(",").map(x => x.trim().toLowerCase());
  return values.length <= 10 && values.every(x => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(x)) ? [...new Set(values)] : [];
}
export function smtpTestEmailAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" && env.SMTP_TEST_EMAIL_ENABLED === "true" && smtpConnectionTestAllowed(env) && smtpTestDomains(env).length > 0;
}
export type TestSmtpContext = { token: string; config: { host: string; port: number; username: string; password: string; fromEmail: string; fromName: string } };
export function smtpTestToken(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
type Transport = { sendMail(input: object): Promise<unknown>; close(): void };
type Result = { status: "accepted" | "rejected" | "unknown"; recipient: string; testId: string; code?: string };
// Diagnostic-only, fixed-content, explicitly gated traffic. Never runs the normal queue.
const attempts = new Map<string, { fingerprint: string; created: number; result: Promise<Result> }>();
const actorTimes = new Map<number, number>();
let pending = 0;
export async function sendSmtpTestEmail(actor: number, input: { recipient: unknown; requestId: unknown; expectedToken: unknown },
  resolve: () => Promise<TestSmtpContext>, create?: (config: TestSmtpContext["config"]) => Promise<Transport>, timeoutMs = 15_000): Promise<Result> {
  if (!smtpTestEmailAllowed()) throw new EmailLibraryError("SMTP_TEST_EMAIL_DISABLED", 409);
  const { recipient, requestId, expectedToken } = input;
  if (!isEmailMailbox(recipient) || !smtpTestDomains().includes(recipient.split("@")[1].toLowerCase())) throw new EmailLibraryError("SMTP_TEST_RECIPIENT_INVALID", 400);
  if (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
    || typeof expectedToken !== "string" || !/^[a-f0-9]{64}$/.test(expectedToken)) throw new EmailLibraryError("SMTP_TEST_REQUEST_INVALID", 400);
  const now = Date.now();
  for (const [key, item] of attempts) if (now - item.created > 3_600_000) attempts.delete(key);
  for (const [key, time] of actorTimes) if (now - time > 60_000) actorTimes.delete(key);
  const key = actor + ":" + requestId, fingerprint = smtpTestToken([recipient, expectedToken]);
  const previous = attempts.get(key);
  if (previous) { if (previous.fingerprint !== fingerprint) throw new EmailLibraryError("SMTP_TEST_REQUEST_CONFLICT", 409); return previous.result; }
  if (pending >= 2 || actorTimes.has(actor) || attempts.size >= 20) throw new EmailLibraryError("SMTP_TEST_RATE_LIMITED", 429);
  actorTimes.set(actor, now); pending++;
  let transport: Transport | undefined, closed: Transport | undefined, expired = false, sending = false, timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => { if (!transport || closed === transport) return; closed = transport; try { transport.close(); } catch { /* Never expose provider errors. */ } };
  const result = (async (): Promise<Result> => {
    const work = (async (): Promise<Result> => {
      const context = await resolve();
      if (context.token !== expectedToken) throw new EmailLibraryError("SMTP_TEST_CONFIG_CHANGED", 409);
      if (expired || !smtpTestEmailAllowed()) throw new EmailLibraryError("SMTP_TEST_EMAIL_DISABLED", 409);
      if (!isEmailMailbox(context.config.fromEmail) || /[\r\n\x00]/.test(context.config.fromName)) throw new EmailLibraryError("EMAIL_SENDER_INVALID", 400);
      transport = create ? await create(context.config) : await (await import("../email")).createSmtpTransporter(context.config);
      const latest = await resolve();
      if (expired || !smtpTestEmailAllowed()) throw new EmailLibraryError("SMTP_TEST_EMAIL_DISABLED", 409);
      if (latest.token !== expectedToken) throw new EmailLibraryError("SMTP_TEST_CONFIG_CHANGED", 409);
      const messageId = `<smtp-test-${requestId}@staging.findandstudy.com>`;
      sending = true;
      const receipt = await transport.sendMail({ from: { name: context.config.fromName, address: context.config.fromEmail }, to: recipient,
        envelope: { from: context.config.fromEmail, to: [recipient] }, messageId,
        subject: `Find & Study SMTP test [${requestId.slice(0, 8)}]`,
        text: "This is a manually requested SMTP test from Find & Study. No student data or attachments are included. SMTP acceptance does not confirm inbox delivery.\nBu e-posta yoneticinin istedigi SMTP testidir. Ogrenci bilgisi veya ek icermez.",
        disableFileAccess: true, disableUrlAccess: true });
      const outcome = classifyEmailTransportReceipt(receipt, recipient, messageId);
      return { status: outcome.status === "sent" ? "accepted" : outcome.status === "failed" ? "rejected" : "unknown", recipient, testId: requestId, ...(outcome.code ? { code: outcome.code } : {}) };
    })().finally(() => { close(); pending--; });
    try { return await Promise.race([work, new Promise<Result>((resolveTimeout) => { timer = setTimeout(() => {
      expired = true; close(); resolveTimeout({ status: "unknown", recipient, testId: requestId, code: "SMTP_TEST_TIMEOUT" });
    }, timeoutMs); })]); }
    catch (error) {
      if (error instanceof EmailLibraryError) throw error;
      const code = smtpConnectionErrorCode(error);
      return { status: sending && !["SMTP_AUTH_FAILED", "SMTP_TLS_FAILED"].includes(code) ? "unknown" : "rejected", recipient, testId: requestId, code };
    } finally { if (timer) clearTimeout(timer); }
  })();
  attempts.set(key, { fingerprint, created: now, result });
  return result;
}
