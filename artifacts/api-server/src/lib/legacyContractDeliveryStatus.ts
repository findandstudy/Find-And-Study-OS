import { createHash } from "node:crypto";
import { pool } from "@workspace/db";
import type { ContractDeliverySummary } from "./contractDeliveryStatus";
/** Read-only compatibility for a future reviewed data import; never enrolls/sends. */
export async function readLegacyContractDeliveryStatus(sessionId: number, agentId: number | undefined,
  readPdf: (key: string) => Promise<Buffer>): Promise<ContractDeliverySummary> {
  const unknown: ContractDeliverySummary = { state: "unconfirmed", acceptedAt: null };
  if (process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED !== "true" || !Number.isSafeInteger(sessionId) || sessionId <= 0
    || (agentId !== undefined && (!Number.isSafeInteger(agentId) || agentId <= 0))) return unknown;
  try {
    const exists = await pool.query("SELECT to_regclass('public.signed_contract_deliveries') IS NOT NULL AS present");
    if (!exists.rows[0]?.present) return unknown;
    const result = await pool.query(`SELECT d.state,d.accepted_at,d.pdf_object_key,d.pdf_sha256,d.message_id,d.receipt,
      (sc.emailed_at=d.accepted_at AND d.accepted_at>=sc.signed_at AND sc.pdf_object_key=d.pdf_object_key AND sc.evidence_hash=d.evidence_hash
        AND lower(btrim(sc.signer_email))=d.recipient AND d.receipt->>'recipient'=d.recipient
        AND d.receipt->>'messageId'=d.message_id) AS accepted_proven
      FROM public.signed_contract_deliveries d JOIN signed_contracts sc ON sc.id=d.signed_contract_id
      JOIN signing_sessions ss ON ss.id=d.signing_session_id AND ss.id=sc.signing_session_id
      WHERE d.signing_session_id=$1 AND ss.status='signed' AND ss.revoked_at IS NULL
        AND ss.agent_id IS NOT DISTINCT FROM sc.agent_id
        AND lower(btrim(ss.signer_email))=lower(btrim(sc.signer_email))
        AND (ss.expected_email IS NULL OR lower(btrim(ss.expected_email))=lower(btrim(sc.signer_email)))
        AND (ss.verified_email IS NULL OR lower(btrim(ss.verified_email))=lower(btrim(sc.signer_email)))
        AND ($2::integer IS NULL OR sc.agent_id=$2) LIMIT 2`, [sessionId, agentId ?? null]);
    const row = result.rows[0];
    if (result.rows.length !== 1 || !row) return unknown;
    if (row.state === "accepted") {
      const time = new Date(row.accepted_at);
      if (row.accepted_proven !== true || !row.accepted_at || !Number.isFinite(time.getTime())
        || !/^[a-f0-9]{64}$/.test(row.pdf_sha256 ?? "") || !/^[a-f0-9]{64}$/.test(row.receipt?.responseSha256 ?? "")
        || typeof row.message_id !== "string" || !/^<[^<>\s]+@[^<>\s@]+>$/.test(row.message_id)) return unknown;
      const bytes = await readPdf(row.pdf_object_key);
      if (bytes.length > 10 * 1024 * 1024 || bytes.subarray(0,5).toString("ascii") !== "%PDF-"
        || createHash("sha256").update(bytes).digest("hex") !== row.pdf_sha256) return unknown;
      return { state: "sent", acceptedAt: row.accepted_at };
    }
    return ["waiting_pdf", "preparing", "ready", "sending"].includes(row.state)
      ? { state: "pending", acceptedAt: null } : ["rejected", "ambiguous", "failed"].includes(row.state)
        ? { state: "attention", acceptedAt: null } : unknown;
  } catch { return unknown; }
}
