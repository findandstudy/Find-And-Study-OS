/**
 * Deployment-level outbound integration policy.
 * Returns true when live third-party integrations should be writable / sendable.
 *
 * - An explicit ALLOW_LIVE_INTEGRATIONS value allows only exact "true".
 *   False, empty and invalid values disable delivery in every environment.
 * - When unset, only non-staging production builds retain the production default.
 *
 * Webhooks (inbound) work in every environment regardless of this flag, so
 * developers can still test signature/HMAC verification and inbound flows.
 * Outbound calls (sending WhatsApp, etc.) are simulated when this is false.
 */
export function isLiveIntegrationsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ALLOW_LIVE_INTEGRATIONS !== undefined) {
    return env.ALLOW_LIVE_INTEGRATIONS === "true";
  }
  // A production build also runs on staging. Missing configuration must
  // not turn a simulated channel into a real delivery.
  const origin = "https://staging.findandstudy.com";
  if (env.APP_BASE_URL === origin || env.BASE_URL === origin ||
      env.RELEASE_ID?.startsWith("staging-")) return false;
  if (env.DATABASE_URL) {
    try {
      if (new URL(env.DATABASE_URL).pathname === "/fasos_staging") return false;
    } catch { return false; }
  }
  return env.NODE_ENV === "production";
}

export function liveModeReason(): string {
  if (isLiveIntegrationsEnabled()) return "live";
  return "simulated (live integrations disabled by environment policy)";
}
