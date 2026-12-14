import type { PoolClient } from "pg";

// A failed rollback leaves the transaction (including its local tenant settings)
// in an unknown state. Never lend that connection to the next request.
export async function discardAfterRollback(client: Pick<PoolClient, "query"> | null): Promise<boolean> {
  if (!client) return false;
  try {
    await client.query("ROLLBACK");
    return false;
  } catch {
    // Preserve the original error. pg.release(true) destroys the connection.
    return true;
  }
}
