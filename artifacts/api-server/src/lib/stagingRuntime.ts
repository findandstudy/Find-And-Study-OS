export const STAGING_ORIGIN = "https://staging.findandstudy.com";

/** Exact binding used by administrator sign-in and the staging SMTP path. */
export function isIsolatedStagingTarget(env: NodeJS.ProcessEnv): boolean {
  if (env.NODE_ENV !== "production"
    || env.APP_BASE_URL !== STAGING_ORIGIN || env.BASE_URL !== STAGING_ORIGIN
    || !/^staging-\d{8}T\d{6}Z-[a-f0-9]{12}(?:-guard)?$/.test(env.RELEASE_ID ?? "")
    || env.ALLOW_LIVE_INTEGRATIONS !== "false" || env.BACKGROUND_JOBS_ENABLED !== "false") return false;
  try {
    const url = new URL(env.DATABASE_URL ?? "");
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "db"
      && (url.port || "5432") === "5432" && url.pathname === "/fasos_staging"
      && url.username === "fas_app" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** Explicit opt-in with the existing email switch. No other channel is enabled. */
export function stagingSmtpEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EMAIL_DELIVERY_DISABLED === "false" && env.WORK_PIPELINES_ENV === "staging"
    && isIsolatedStagingTarget(env);
}

/** Preserve the original no-delivery mode, including isolated test fixtures. */
export function validStagingMailMode(env: NodeJS.ProcessEnv): boolean {
  return env.EMAIL_DELIVERY_DISABLED === "true" || stagingSmtpEnabled(env);
}
