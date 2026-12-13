import { pool } from "@workspace/db";
import type { EmailAttachment } from "./email";
import { EMAIL_ATTACHMENT_LIMITS, isEmailMailbox } from "./emailDeliveryPolicy";
import { boundSignatureSql } from "./signedArtifactScope";
import { signedPdfPath } from "./signedPdfPath";
import { contractIdFromQueueKey, signedContractRollout } from "./signedContractRolloutPolicy";

// Resolve the intended recipient from the signature even when rollout is unset.
// A queue key alone does not authorize sending a signed document.
async function currentArtifact(key: string, recipient: string) {
  const mode = process.env.SIGNED_CONTRACT_DELIVERY_MODE;
  if (mode !== undefined && mode !== "send") return null;
  const id = contractIdFromQueueKey(key);
  if (!id || id > 2147483647 || !isEmailMailbox(recipient)) return null;
  const result = await pool.query(`SELECT id, signer_email, signed_at, delivery_requested_at,
      signing_session_id, pdf_object_key, evidence_hash
    FROM signed_contracts
    WHERE id = $1 AND emailed_at IS NULL AND ${boundSignatureSql}`, [id]);
  const row = result.rows[0];
  if (!row || row.id !== id || row.signer_email.trim() !== recipient || !row.pdf_object_key ||
      !/^[a-f0-9]{64}$/.test(row.evidence_hash) || signedContractRollout({
        id, signerEmail: row.signer_email, signedAt: new Date(row.signed_at),
        deliveryRequestedAt: row.delivery_requested_at ? new Date(row.delivery_requested_at) : null,
      }) !== "send") return null;
  const path = signedPdfPath(row.pdf_object_key, row.signing_session_id);
  return path ? { path, evidence: row.evidence_hash, sessionId: row.signing_session_id } : null;
}

/** Preflight before transport setup. Non-contract messages have their own policies. */
export async function contractQueueRolloutAllowed(key: string | null, recipient: string): Promise<boolean> {
  if (key?.startsWith("expiry:")) {
    try { return await (await import("./contractNoticeDelivery")).expiryMailCurrent(key, recipient); }
    catch { return false; }
  }
  if (!key?.startsWith("signed-contract:")) return true;
  try { return !!await currentArtifact(key, recipient); } catch { return false; }
}

/** Recheck after DNS and check the exact attachment immediately before SMTP.
 * evidence_hash describes the evidence, not the bytes of the rendered PDF. */
export async function contractQueuePayloadAllowed(
  key: string | null, recipient: string, attachments: EmailAttachment[] | undefined,
): Promise<boolean> {
  if (key?.startsWith("expiry:")) return !attachments?.length && contractQueueRolloutAllowed(key, recipient);
  if (!key?.startsWith("signed-contract:")) return true;
  try {
    if (attachments?.length !== 1 || attachments[0].contentType !== "application/pdf") return false;
    const bytes = attachments[0].content;
    if (!Buffer.isBuffer(bytes) || bytes.length < 8 || bytes.length > EMAIL_ATTACHMENT_LIMITS.totalBytes ||
        !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return false;
    const before = await currentArtifact(key, recipient);
    if (!before) return false;
    const { readObjectBuffer } = await import("./signContract");
    const stored = await readObjectBuffer(before.path, bytes.length);
    if (!stored?.equals(bytes)) return false;
    const after = await currentArtifact(key, recipient);
    return !!after && after.path === before.path && after.sessionId === before.sessionId && after.evidence === before.evidence;
  } catch { return false; }
}
