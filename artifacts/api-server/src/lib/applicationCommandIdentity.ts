import { createHash } from "node:crypto";

export function parseApplicationIdempotencyKey(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw Object.assign(new Error("Idempotency-Key is required"), { status: 428 });
  const key = raw.trim();
  if (key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) throw Object.assign(new Error("Idempotency-Key is invalid"), { status: 400 });
  return key;
}

export function applicationCommandIdentity(input: {
  actorUserId: number; key: string; studentId: number; programId: number;
  notes: string | null; uploadedDocumentIds: number[]; season?: string;
}) {
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  return {
    keyHash: hash(`course-finder-apply:v1\0${input.actorUserId}\0${input.key}`),
    // Preserve v1 receipts without a season. Never hash a server default that can change on retry.
    requestHash: hash(JSON.stringify([1, input.studentId, input.programId, input.notes,
      [...input.uploadedDocumentIds].sort((a,b)=>a-b), ...(input.season ? [input.season] : [])])),
  };
}

export function positiveApplicationCommandId(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[0-9]+$/.test(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
