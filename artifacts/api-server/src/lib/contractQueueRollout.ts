import { pool } from "@workspace/db";
import { contractIdFromQueueKey, signedContractRollout } from "./signedContractRolloutPolicy";
/** Existing shared queue stays the sole SMTP owner. No second sender/consumer. */
export async function contractQueueRolloutAllowed(key: string | null, recipient: string): Promise<boolean> {
  if (!key?.startsWith("signed-contract:")) return true;
  if (process.env.SIGNED_CONTRACT_DELIVERY_MODE === undefined) return true;
  if (process.env.SIGNED_CONTRACT_DELIVERY_MODE !== "send") return false;
  const id = contractIdFromQueueKey(key);
  if (id === null) return false;
  try {
    const result = await pool.query(`SELECT sc.id,sc.signer_email,sc.signed_at,sc.delivery_requested_at FROM signed_contracts sc
      JOIN signing_sessions ss ON ss.id=sc.signing_session_id
      WHERE sc.id=$1 AND ss.status='signed' AND ss.revoked_at IS NULL`, [id]);
    const row = result.rows[0];
    return !!row && row.signer_email === recipient && signedContractRollout({ id: row.id, signerEmail: row.signer_email, signedAt: new Date(row.signed_at), deliveryRequestedAt: row.delivery_requested_at ? new Date(row.delivery_requested_at) : null }) === "send";
  } catch { return false; }
}
