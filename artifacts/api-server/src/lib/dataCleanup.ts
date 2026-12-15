/**
 * Retired runtime entry point. The API has no data reset authority, even if
 * an old development flag survives a restart. No database access.
 */
export async function runDataCleanupOnce(): Promise<void> {
  if (process.env.ALLOW_DESTRUCTIVE_DATA_CLEANUP === "true") {
    throw new Error("Runtime data cleanup is disabled");
  }
}
