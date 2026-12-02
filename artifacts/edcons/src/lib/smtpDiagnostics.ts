const codes = new Set(["SMTP_AUTH_FAILED", "SMTP_TLS_FAILED", "SMTP_DNS_FAILED", "SMTP_CONNECTION_TIMEOUT", "SMTP_CONNECTION_FAILED",
  "SMTP_DESTINATION_BLOCKED", "SMTP_PORT_INVALID", "EMAIL_VERIFICATION_DISABLED", "EMAIL_VERIFICATION_TIMEOUT", "EMAIL_VERIFICATION_BUSY",
  "EMAIL_VERIFICATION_RATE_LIMITED", "EMAIL_SENDER_REVISION_CONFLICT", "EMAIL_INTEGRATION_CHANGED", "EMAIL_SENDER_INVALID"]);
export function smtpDiagnosticCode(error: unknown): string {
  const data = (error as { data?: { error?: unknown } })?.data;
  return typeof data?.error === "string" && codes.has(data.error) ? data.error : "SMTP_CONNECTION_FAILED";
}
export function smtpDiagnosticMessage(code: string, t: (key: string) => string): string {
  const key = code === "SMTP_AUTH_FAILED" ? "authFailed" : code === "SMTP_TLS_FAILED" ? "tlsFailed"
    : code === "SMTP_DNS_FAILED" ? "dnsFailed" : ["EMAIL_VERIFICATION_TIMEOUT", "SMTP_CONNECTION_TIMEOUT"].includes(code) ? "timeout"
      : code === "EMAIL_VERIFICATION_DISABLED" ? "disabled" : "failed";
  return `${t(`smtpDiagnostics.${key}`)} (${codes.has(code) ? code : "SMTP_CONNECTION_FAILED"})`;
}
