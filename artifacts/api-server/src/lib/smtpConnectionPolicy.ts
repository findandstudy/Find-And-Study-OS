/** A connection/authentication probe never authorizes email delivery or sender activation. */
export function smtpConnectionTestAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === "test") return false;
  if (env.SMTP_CONNECTION_TEST_ENABLED !== undefined)
    return env.NODE_ENV === "production" && env.SMTP_CONNECTION_TEST_ENABLED === "true";
  return env.ALLOW_LIVE_INTEGRATIONS !== undefined
    ? env.ALLOW_LIVE_INTEGRATIONS === "true" : env.NODE_ENV === "production";
}

/** Allowlisted diagnostics only: never expose SMTP responses, credentials or hostnames. */
export function smtpConnectionErrorCode(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (e?.code === "EAUTH") return "SMTP_AUTH_FAILED";
  if (["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID", "ESOCKET"].includes(String(e?.code))
    && (e?.code !== "ESOCKET" || /cert|tls/i.test(String(e.message)))) return "SMTP_TLS_FAILED";
  if (["ENOTFOUND", "EAI_AGAIN"].includes(String(e?.code)) || e?.message === "smtp_host_unresolvable") return "SMTP_DNS_FAILED";
  if (e?.code === "ETIMEDOUT") return "SMTP_CONNECTION_TIMEOUT";
  if (e?.message === "unsafe_smtp_destination") return "SMTP_DESTINATION_BLOCKED";
  if (e?.message === "unsupported_smtp_port") return "SMTP_PORT_INVALID";
  if (["ECONNREFUSED", "ECONNRESET", "ECONNECTION", "ESOCKET"].includes(String(e?.code))) return "SMTP_CONNECTION_FAILED";
  return "SMTP_CONNECTION_FAILED";
}
