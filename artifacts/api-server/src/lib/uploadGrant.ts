import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import { logOperationalError } from "./operationalLog";
import { canonicalizeKey } from "./objectAuthz";

export const UPLOAD_GRANT_TTL_MS = 15 * 60 * 1000;

function normalizedContentType(value: string): string {
  const mime = typeof value === "string" ? value.split(";", 1)[0].trim().toLowerCase() : "";
  return mime.length <= 200 && /^[a-z0-9!#  return value.split(";", 1)[0].trim().toLowerCase();
}^_.+-]+\/[a-z0-9!#  return value.split(";", 1)[0].trim().toLowerCase();
}^_.+-]+$/.test(mime) ? mime : "";
}

type GrantExecutor = Pick<typeof db, "execute">;

function activeOwner(objectKey: string, userId: number) {
  return sql`exists (
    select 1 from object_owners o join users u on u.id=o.uploaded_by
    where o.object_key=${objectKey} and o.uploaded_by=${userId} and u.is_active and u.deleted_at is null
    for share of u, o
  )`;
}

export async function issueUploadGrant(input: {
  objectPath: string;
  uploadedBy: number;
  expectedSize: number;
  expectedContentType: string;
  now?: Date;
}, executor: GrantExecutor = db): Promise<boolean> {
  const objectKey = canonicalizeKey(input.objectPath);
  const contentType = normalizedContentType(input.expectedContentType);
  if (!objectKey || !Number.isSafeInteger(input.uploadedBy) || input.uploadedBy < 1 || !Number.isSafeInteger(input.expectedSize) || input.expectedSize <= 0
    || input.expectedSize > 25 * 1024 * 1024 || contentType.length < 3 || contentType.length > 200) {
    return false;
  }
  const now = input.now ?? new Date();
  try {
    const result = await executor.execute(sql`
      INSERT INTO object_upload_grants
        (object_key, uploaded_by, expected_size, expected_content_type, expires_at)
      SELECT ${objectKey}, ${input.uploadedBy}, ${input.expectedSize}, ${contentType},
             ${new Date(now.getTime() + UPLOAD_GRANT_TTL_MS)}
      WHERE ${activeOwner(objectKey, input.uploadedBy)}
      ON CONFLICT (object_key) DO NOTHING
      RETURNING object_key
    `);
    return result.rowCount === 1;
  } catch (error) {
    logOperationalError("documents.upload_failed", error);
    return false;
  }
}

export type UploadGrantFinalizeResult =
  | { ok: true; replayed: boolean; sha256: string }
  | { ok: false; reason: "invalid" | "not_found" | "expired" | "metadata_mismatch" | "conflict" };

type QueryExecutor = {
  query: (text: string, values?: unknown[]) => Promise<{ rowCount: number | null }>;
};

export async function consumeFinalizedUploadGrant(
  executor: QueryExecutor,
  input: {
    objectPath: string;
    uploadedBy: number;
    bytes: Buffer;
    contentType: string;
    now?: Date;
  },
): Promise<boolean> {
  const objectKey = canonicalizeKey(input.objectPath);
  const contentType = normalizedContentType(input.contentType);
  if (!objectKey || !Number.isSafeInteger(input.uploadedBy) || input.uploadedBy < 1 || input.bytes.length <= 0 || input.bytes.length > 25 * 1024 * 1024 || !contentType) {
    return false;
  }
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const result = await executor.query(
    `UPDATE object_upload_grants
     SET status = 'CONSUMED', consumed_at = $6
     WHERE object_key = $1 AND uploaded_by = $2 AND status = 'FINALIZED'
       AND final_size = $3 AND final_content_type = $4 AND content_sha256 = $5
       AND EXISTS (SELECT 1 FROM object_owners o JOIN users u ON u.id=o.uploaded_by
         WHERE o.object_key=$1 AND o.uploaded_by=$2 AND u.is_active AND u.deleted_at IS NULL FOR SHARE OF u, o)`,
    [objectKey, input.uploadedBy, input.bytes.length, contentType, sha256, input.now ?? new Date()],
  );
  return result.rowCount === 1;
}

export async function consumeFinalizedUploadGrantInDrizzle(
  executor: { execute: (query: SQL) => Promise<{ rowCount?: number | null }> },
  input: {
    objectPath: string;
    uploadedBy: number;
    bytes: Buffer;
    contentType: string;
    now?: Date;
  },
): Promise<boolean> {
  const objectKey = canonicalizeKey(input.objectPath);
  const contentType = normalizedContentType(input.contentType);
  if (!objectKey || !Number.isSafeInteger(input.uploadedBy) || input.uploadedBy < 1 || input.bytes.length <= 0 || input.bytes.length > 25 * 1024 * 1024 || !contentType) {
    return false;
  }
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const result = await executor.execute(sql`
    UPDATE object_upload_grants
    SET status = 'CONSUMED', consumed_at = ${input.now ?? new Date()}
    WHERE object_key = ${objectKey} AND uploaded_by = ${input.uploadedBy}
      AND status = 'FINALIZED' AND final_size = ${input.bytes.length}
      AND final_content_type = ${contentType} AND content_sha256 = ${sha256}
      AND ${activeOwner(objectKey, input.uploadedBy)}
  `);
  return result.rowCount === 1;
}

export async function finalizeUploadGrant(input: {
  objectPath: string;
  uploadedBy: number;
  declaredSize: number;
  declaredContentType: string;
  bytes: Buffer;
  contentType: string;
  now?: Date;
}, executor: GrantExecutor = db): Promise<UploadGrantFinalizeResult> {
  const objectKey = canonicalizeKey(input.objectPath);
  const contentType = normalizedContentType(input.contentType);
  const declaredContentType = normalizedContentType(input.declaredContentType);
  if (!objectKey || !Number.isSafeInteger(input.uploadedBy) || input.uploadedBy < 1 || input.bytes.length <= 0 || input.bytes.length > 25 * 1024 * 1024 || !contentType) {
    return { ok: false, reason: "invalid" };
  }
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const now = input.now ?? new Date();
  if (!declaredContentType || !Number.isSafeInteger(input.declaredSize) ||
      input.declaredSize < 1 || input.declaredSize > 25 * 1024 * 1024) return { ok: false, reason: "invalid" };
  const updated = await executor.execute(sql`
    UPDATE object_upload_grants
       SET status = 'FINALIZED', final_size = ${input.bytes.length}, final_content_type = ${contentType},
           content_sha256 = ${sha256}, finalized_at = ${now}
     WHERE object_key = ${objectKey} AND uploaded_by = ${input.uploadedBy} AND status = 'ISSUED'
       AND expires_at >= ${now} AND expected_size = ${input.declaredSize}
       AND expected_content_type = ${declaredContentType}
       AND ${activeOwner(objectKey, input.uploadedBy)}
     RETURNING object_key
  `);
  if (updated.rowCount === 1) {
    return { ok: true, replayed: false, sha256 };
  }

  const selected = await executor.execute<{
      uploaded_by: number; expected_size: number; expected_content_type: string;
      status: string; expires_at: Date; final_size: number | null;
      final_content_type: string | null; content_sha256: string | null;
    }>(sql`
      SELECT uploaded_by, expected_size, expected_content_type, status, expires_at,
             final_size, final_content_type, content_sha256
        FROM object_upload_grants
       WHERE object_key = ${objectKey} AND uploaded_by = ${input.uploadedBy}
         AND ${activeOwner(objectKey, input.uploadedBy)}
       FOR SHARE
    `);
  const grant = selected.rows[0];
  if (!grant || grant.uploaded_by !== input.uploadedBy) {
    return { ok: false, reason: "not_found" };
  }
  if (new Date(grant.expires_at).getTime() < now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  if (grant.status !== "ISSUED") {
    // A local encoder can change size/MIME. The explicit finalize call can
    // present the published metadata; a retry must fit one complete pair.
    const original = grant.expected_size === input.declaredSize && grant.expected_content_type === declaredContentType;
    const published = grant.final_size === input.declaredSize && grant.final_content_type === declaredContentType;
    const replayed = (original || published) && grant.status === "FINALIZED"
      && grant.final_size === input.bytes.length
      && grant.final_content_type === contentType
      && grant.content_sha256 === sha256;
    return replayed ? { ok: true, replayed: true, sha256 } : { ok: false, reason: "conflict" };
  }
  if (grant.expected_size !== input.declaredSize || grant.expected_content_type !== declaredContentType) {
    return { ok: false, reason: "metadata_mismatch" };
  }
  return { ok: false, reason: "conflict" };
}
