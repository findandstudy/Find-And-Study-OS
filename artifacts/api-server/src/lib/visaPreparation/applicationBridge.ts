import type { PoolClient } from "pg";
import type { VisaCase, VisaTestApplication } from "@workspace/api-zod";
import { VisaPreparationError } from "./catalog";
import { visaHash } from "./workflow";
import { visaDocumentBytes } from "./documentEvidence";

const deny = () => {
  throw new VisaPreparationError(404, "synthetic_application_required");
};
export function assertSyntheticApplication(
  row: {
    name: string;
    email: string | null;
    notes: string | null;
    agentId: number | null;
  },
  verifiedSyntheticAgency = false,
) {
  if (
    !/^TEST\b/i.test(row.name) ||
    !/^test[-+][^@]+@example\.invalid$/i.test(row.email ?? "") ||
    !/TEST/i.test(row.notes ?? "") ||
    (row.agentId !== null && !verifiedSyntheticAgency)
  )
    deny();
}
export async function readSyntheticApplication(
  client: PoolClient,
  id: number,
  options: { existingCase?: boolean } = {},
) {
  const row = (
    await client.query(
      `SELECT a.id, a.student_id AS "studentId", a.stage,
    a.country, a.university_name AS institution, a.program_name AS program,
    a.agent_id AS "agentId", a.notes, s.first_name || ' ' || s.last_name AS name, s.email
    FROM applications a JOIN students s ON s.id=a.student_id AND s.branch_id=a.branch_id
    JOIN branches b ON b.id=a.branch_id AND b.archived_at IS NULL
    WHERE a.id=$1 AND a.deleted_at IS NULL AND s.deleted_at IS NULL FOR SHARE OF a,s,b`,
      [id],
    )
  ).rows[0];
  if (!row) deny();
  let verifiedSyntheticAgency = false;
  if (row.agentId !== null && !options.existingCase) {
    verifiedSyntheticAgency = Boolean(
      (
        await client.query(
          `SELECT g.id FROM agents g
      JOIN users u ON u.id=g.user_id JOIN students s ON s.id=$2
      JOIN agent_branches ab ON ab.agent_id=g.id AND ab.branch_id=s.branch_id
      WHERE g.id=$1 AND s.agent_id=g.id AND g.status='active' AND g.deleted_at IS NULL
        AND u.is_active=true AND u.deleted_at IS NULL AND u.email_verified=true
        AND g.access_tier='full'
        AND ((u.role='agent' AND g.parent_agent_id IS NULL) OR (u.role='sub_agent' AND g.parent_agent_id IS NOT NULL))
        AND u.email ~* '^test[-+][^@]+@example[.]invalid$'
        AND g.email ~* '^test[-+][^@]+@example[.]invalid$'
        AND g.notes ~* 'TEST' FOR SHARE OF g,u,s,ab`,
          [row.agentId, row.studentId],
        )
      ).rowCount,
    );
  }
  // Existing, server-bound TEST dossiers retain self access even when an agency
  // is detached, transferred, disabled or deleted. This does not authorize ANY
  // agency: portalIdentity resolves both live relationships afresh. New case
  // registration/activation retains the stricter current-chain qualification.
  assertSyntheticApplication(row, options.existingCase || verifiedSyntheticAgency);
  return row as {
    id: number;
    studentId: number;
    stage: string;
    country: string;
    institution: string;
    program: string;
    name: string;
    email: string;
    notes: string;
    agentId: number | null;
  };
}
export function finalDocumentDigest(
  row: {
    fileData: string | null;
    fileName: string;
    mimeType: string | null;
    validUntil: Date | null;
  },
  today: string,
) {
  if (
    !/^TEST\b/i.test(row.fileName) ||
    row.mimeType !== "application/pdf" ||
    !row.fileData ||
    row.fileData.length > 3_000_000 ||
    (row.validUntil && row.validUntil.toISOString().slice(0, 10) < today)
  )
    throw new VisaPreparationError(422, "final_document_required");
  const bytes = Buffer.from(row.fileData, "base64");
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")))
    throw new VisaPreparationError(422, "final_document_required");
  return visaHash({
    bytes: bytes.toString("base64"),
    validUntil: row.validUntil?.toISOString() ?? null,
  });
}
export async function readFinalDocument(
  client: PoolClient,
  applicationId: number,
  documentId: number,
  today: string,
) {
  const doc = (
    await client.query(
      `SELECT file_name AS "fileName",file_data AS "fileData",mime_type AS "mimeType",valid_until AS "validUntil"
    FROM application_stage_documents WHERE id=$1 AND application_id=$2 AND stage='final_acceptance' AND is_missing_doc_note IS NOT TRUE FOR SHARE`,
      [documentId, applicationId],
    )
  ).rows[0];
  if (!doc) throw new VisaPreparationError(422, "final_document_required");
  return finalDocumentDigest(doc, today);
}
export function bridgeApplication(
  row: Awaited<ReturnType<typeof readSyntheticApplication>>,
  context: {
    nationality: string;
    residence: string;
    applicationCountry: string;
    destination: string;
    visaType: string;
    consularRegion: string;
  },
  proof: NonNullable<VisaTestApplication["recordBinding"]>,
): VisaTestApplication {
  if (
    row.id !== proof.applicationId ||
    row.studentId !== proof.studentId ||
    row.agentId !== (proof.agentId ?? null)
  )
    deny();
  // Ordinary catalog labels are display-only. Synthetic names remain explicit.
  const contact = { verified: false, permission: false, suppressed: true };
  return {
    code: `TEST-APPLICATION-${row.id}`,
    studentCode: `TEST-RECORD-STUDENT-${row.studentId}`,
    studentActorId: 990000 + row.studentId,
    agentActorId: row.agentId === null ? null : 990000 + row.agentId,
    name: row.name,
    institution: `TEST ${row.institution}`,
    program: `TEST ${row.program}`,
    nationality: context.nationality,
    residence: context.residence,
    applicationCountry: context.applicationCountry,
    destination: context.destination,
    visaType: context.visaType,
    consularRegion: context.consularRegion,
    stageKey: row.stage,
    finalAcceptanceVerified: true,
    separatePaymentVerified: false,
    recordBinding: proof,
    contacts: {
      student: { email: { ...contact }, whatsapp: { ...contact } },
      agent: { email: { ...contact }, whatsapp: { ...contact } },
    },
  };
}
export async function validateApplicationBinding(
  client: PoolClient,
  item: VisaCase,
  today: string,
  options: { documents?: boolean } = {},
) {
  const binding = item.application.recordBinding;
  if (!binding) return;
  const row = await readSyntheticApplication(client, binding.applicationId, {
    existingCase: true,
  });
  const hash = await readFinalDocument(
    client,
    row.id,
    binding.finalDocumentId,
    today,
  );
  if (
    row.studentId !== binding.studentId ||
    hash !== binding.finalDocumentHash ||
    `TEST ${row.institution}` !== item.application.institution ||
    `TEST ${row.program}` !== item.application.program
  )
    throw new VisaPreparationError(409, "application_binding_changed");
  if (options.documents === false) return;
  const started = Date.now();
  for (const doc of item.documents.filter(
    (d) => !d.deleted && d.sourceDocumentId,
  )) {
    if (Date.now() - started > 10000)
      throw new VisaPreparationError(422, "workflow_limit");
    const record = (
      await client.query(
        `SELECT id,file_data AS "fileData",file_key AS "fileKey",file_url AS "fileUrl",mime_type AS "mimeType",name FROM documents WHERE id=$1 AND student_id=$2 AND deleted_at IS NULL AND (application_id IS NULL OR application_id=$3) FOR SHARE`,
        [doc.sourceDocumentId, row.studentId, row.id],
      )
    ).rows[0];
    if (
      !record ||
      !/^TEST\b/i.test(record.name) ||
      (await visaDocumentBytes(record)).hash !== doc.hash
    )
      throw new VisaPreparationError(409, "application_binding_changed");
  }
}
