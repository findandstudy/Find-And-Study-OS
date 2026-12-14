import { sql } from "drizzle-orm";

// This static correlation is shared by the Drizzle worker and the raw SQL mail
// queue. The outer table must be the unaliased signed_contracts table. The
// deadline on the link limits signing, not retrieval of a completed signature.
export const boundSignatureSql = `EXISTS (
  SELECT 1 FROM signing_sessions ss
  WHERE ss.id = signed_contracts.signing_session_id
    AND ss.status = 'signed' AND ss.revoked_at IS NULL
    AND ss.template_id = signed_contracts.template_id
    AND ss.agent_id IS NOT DISTINCT FROM signed_contracts.agent_id
    AND ss.subject_type IS NOT DISTINCT FROM signed_contracts.subject_type
    AND ss.subject_id IS NOT DISTINCT FROM signed_contracts.subject_id
    AND ss.signer_email = signed_contracts.signer_email
    AND (ss.subject_type IS DISTINCT FROM 'agent'
      OR (ss.agent_id IS NOT NULL AND ss.subject_id = ss.agent_id))
)`;
export const boundSignature = sql.raw(boundSignatureSql);

// The object key can be populated once and replaced only by an audited repair.
// A previous signing must never replace a newer contract on the agency profile.
export function newestAgentArtifact(contractId: number, key: string) {
  return sql`agents.deleted_at IS NULL AND ${contractId} = (
    SELECT newest.id FROM signed_contracts newest
    WHERE newest.agent_id = agents.id
    ORDER BY newest.signed_at DESC, newest.id DESC LIMIT 1
  ) AND EXISTS (
    SELECT 1 FROM signed_contracts
    WHERE signed_contracts.id = ${contractId} AND signed_contracts.agent_id = agents.id
      AND signed_contracts.pdf_object_key = ${key} AND ${boundSignature}
  )`;
}
