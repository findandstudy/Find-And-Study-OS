import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ErrorRequestHandler } from "express";

const context = new AsyncLocalStorage<{ traceId: string; area?: string }>();
const events = new Set([
  "http.request_failed", "audit.write_failed", "documents.operation_failed",
  "documents.upload_failed", "documents.post_commit_failed", "process.fatal",
  "legacy.console_error", "legacy.console_warn",
]);
const names = new Set(["Error", "TypeError", "SyntaxError", "RangeError", "AbortError", "DrizzleQueryError", "ZodError", "DocumentByteLimitError", "DocumentOperationError"]);
const codes = new Set(["23502", "23503", "23505", "23514", "40001", "40P01", "57014", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOENT", "ENOSPC", "ERR_WORKER_OUT_OF_MEMORY"]);
const components = new Set(["DOCUMENTS", "audit", "error", "fatal", "studentPhoto", "city-weather", "csrf", "public-render", "registration"]);
type Sink = (record: Record<string, unknown>) => void;
let errorSink: Sink = record => rawError(JSON.stringify(record));
let warnSink: Sink = record => rawWarn(JSON.stringify(record));
const rawError = console.error.bind(console), rawWarn = console.warn.bind(console);

function own(value: unknown, key: string): unknown {
  try { return value && typeof value === "object" ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined; }
  catch { return undefined; }
}

/** Never serializes message, stack, SQL, params, URLs, payloads or error causes. */
export function operationalErrorSummary(error: unknown) {
  const name = own(error, "name");
  let category = typeof name === "string" && names.has(name) ? name : "Error";
  // Native Error.name is normally inherited. Only accept known built-in types.
  try { if (error instanceof TypeError) category = "TypeError"; else if (error instanceof SyntaxError) category = "SyntaxError"; } catch {}
  let code = own(error, "code");
  if (!codes.has(String(typeof code === "string" ? code : ""))) code = own(own(error, "cause"), "code");
  return { category, ...(typeof code === "string" && codes.has(code) ? { code } : {}) };
}

export function runWithOperationalTrace<T>(operation: (traceId: string) => T, path = ""): T {
  const traceId = randomUUID();
  // Store only a fixed route group. No request path, parameters or user IDs.
  const area = path.startsWith("/assets/") ? "assets"
    : /^\/api\/(course-finder|webinars|social|public|students|auth|notifications|applications|documents|settings|website|integrations|inbox|work-pipelines|activity|dashboard|leads|pipelines|embed)(?:\/|$)/.exec(path)?.[1];
  return context.run(area ? { traceId, area } : { traceId }, () => operation(traceId));
}

export function logOperationalError(event: string, error: unknown, status?: number): void {
  errorSink({ event: events.has(event) ? event : "legacy.console_error", ...operationalErrorSummary(error),
    ...context.getStore(),
    ...(Number.isInteger(status) && status! >= 400 && status! <= 599 ? { status } : {}) });
}

/** Keep useful slow-request telemetry without request URLs or caller-provided IDs. */
export function logOperationalSlowRequest(method: string, status: number, durationMs: number): void {
  warnSink({ event: "http.slow_request", method: ["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS"].includes(method) ? method : "OTHER",
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 500,
    durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0,
    traceId: context.getStore()?.traceId });
}

function dbWarning(event: "db.pool_pressure" | "db.read_retry", data: unknown) {
  const fields = event === "db.pool_pressure"
    ? ["waitingCount", "totalCount", "idleCount", "max"]
    : ["attempt", "maxAttempts", "delayMs", "poolWaiting", "poolTotal"];
  const counts: Record<string, number> = {};
  for (const key of fields) {
    const value = own(data, key);
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) counts[key] = value;
  }
  const code = event === "db.read_retry" ? operationalErrorSummary(data).code : undefined;
  return { event, ...counts, ...(code ? { code } : {}), ...context.getStore() };
}

/** Protect legacy error/warning sites without inspecting or stringifying their payloads. */
export function installOperationalConsoleProtection(): () => void {
  const beforeError = console.error, beforeWarn = console.warn;
  const write = (event: string, args: unknown[], sink: Sink) => {
    if (event === "legacy.console_warn" && (args[0] === "db.pool_pressure" || args[0] === "db.read_retry")) {
      sink(dbWarning(args[0], args[1]));
      return;
    }
    let error: unknown;
    for (const arg of args.slice(0, 8)) { try { if (arg instanceof Error) { error = arg; break; } } catch {} }
    const prefix = typeof args[0] === "string" ? /^\[([A-Za-z-]{1,24})\]/.exec(args[0])?.[1] : undefined;
    sink({ event, ...operationalErrorSummary(error), ...(prefix && components.has(prefix) ? { component: prefix } : {}),
      ...context.getStore() });
  };
  console.error = (...args: unknown[]) => write("legacy.console_error", args, errorSink);
  console.warn = (...args: unknown[]) => write("legacy.console_warn", args, warnSink);
  return () => { console.error = beforeError; console.warn = beforeWarn; };
}

// A scoped sink supports exact no-leak tests without modifying production policy.
export function setOperationalLogTestSink(sink: Sink): () => void {
  if (process.env.NODE_ENV !== "test") throw new Error("Test log sink is disabled");
  const before = [errorSink, warnSink]; errorSink = warnSink = sink;
  return () => { [errorSink, warnSink] = before; };
}

if (process.env.NODE_ENV === "production") installOperationalConsoleProtection();

export const operationalErrorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const candidate = own(err, "status") || own(err, "statusCode");
  const status = typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
  const messages: Record<number, string> = { 400: "Invalid request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found", 409: "Conflict", 413: "Request body too large", 429: "Too many requests", 503: "Service unavailable" };
  logOperationalError("http.request_failed", err, status);
  if (res.headersSent) { res.destroy(); return; }
  res.status(status).json({ error: status >= 500 ? "Internal server error" : messages[status] || "Request failed" });
};
