import type { Request, Response } from "express";
import { db, documentsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { assertCanAccessStudent, documentApplicationScope } from "./studentAccess";
import { loadDocumentBytes } from "./documentBytes";
import { DocumentByteLimitError } from "./documentByteLimits";
import { DOCUMENT_OPERATION_LIMITS as L, DocumentOperationError, createDocumentOperationAdmission, throwIfDocumentOperationAborted } from "./documentOperationBudget";
import { runDocumentOperationWorker } from "./documentOperationWorker";
import { logOperationalError } from "./operationalLog";

export const DOCUMENT_EXPORT_COLUMNS = {
  id: documentsTable.id, studentId: documentsTable.studentId, applicationId: documentsTable.applicationId,
  type: documentsTable.type, mimeType: documentsTable.mimeType, fileKey: documentsTable.fileKey,
  hasInline: sql<boolean>`NULLIF(${documentsTable.fileData}, '') IS NOT NULL`,
  inlineBytes: sql<number>`COALESCE(octet_length(${documentsTable.fileData}),0)`,
};
export type DocumentExportSource = {
  id: number; studentId: number | null; applicationId: number | null; type: string; mimeType: string | null;
  fileKey: string | null; hasInline: boolean; inlineBytes: number; exportName: string;
};
const admission = createDocumentOperationAdmission(L);
export function documentExportSnapshot() { return admission.snapshot(); }

function binding(source: DocumentExportSource) {
  return and(eq(documentsTable.id, source.id), isNull(documentsTable.deletedAt),
    source.studentId === null ? isNull(documentsTable.studentId) : eq(documentsTable.studentId, source.studentId),
    source.applicationId === null ? isNull(documentsTable.applicationId) : eq(documentsTable.applicationId, source.applicationId),
    source.fileKey === null ? isNull(documentsTable.fileKey) : eq(documentsTable.fileKey, source.fileKey));
}

async function validateCurrentAccess(req: Request, sources: DocumentExportSource[], signal: AbortSignal) {
  const branches = new Map<number | null, number | null>();
  const scope = await documentApplicationScope(req);
  for (const source of sources) {
    throwIfDocumentOperationAborted(signal);
    if (!branches.has(source.studentId)) {
      if (source.studentId === null) {
        if (req.user!.role !== "super_admin") throw new DocumentOperationError("binding_changed");
        branches.set(null, null);
      } else {
        const access = await assertCanAccessStudent(req, source.studentId, "document");
        if (!access.ok) throw new DocumentOperationError("binding_changed");
        branches.set(source.studentId, access.student.branchId);
      }
    }
    const [current] = await db.select({ id: documentsTable.id }).from(documentsTable).where(and(binding(source), scope));
    if (!current) throw new DocumentOperationError("binding_changed");
  }
  return Object.fromEntries(sources.map(source => [source.id, branches.get(source.studentId) ?? null]));
}

async function readSources(sources: DocumentExportSource[], maxTotal: number, signal: AbortSignal) {
  let total = 0;
  const files: { name: string; bytes: Buffer }[] = [];
  for (const source of sources) {
    throwIfDocumentOperationAborted(signal);
    const maxBytes = Math.min(L.maxFileBytes, maxTotal - total);
    if (maxBytes <= 0) throw new DocumentOperationError("too_large");
    const maxEncoded = 4 * Math.ceil(maxBytes / 3);
    if (!source.fileKey && Number(source.inlineBytes) > maxEncoded) throw new DocumentOperationError("too_large");
    // Never select an unbounded legacy base64 payload. For fileKey rows the
    // legacy fallback is optional and bounded as well; stale metadata is not trusted.
    const [current] = await db.select({ fileData: sql<string | null>`CASE WHEN octet_length(${documentsTable.fileData}) <= ${maxEncoded} THEN ${documentsTable.fileData} ELSE NULL END` })
      .from(documentsTable).where(binding(source));
    if (!current) throw new DocumentOperationError("binding_changed");
    const loaded = await loadDocumentBytes({ fileKey: source.fileKey, fileData: current.fileData, mimeType: source.mimeType },
      { maxBytes, readTimeoutMs: L.readTimeoutMs, signal, compact: true });
    throwIfDocumentOperationAborted(signal);
    if (!loaded?.buffer.length) throw new DocumentOperationError("missing_file");
    total += loaded.buffer.length;
    if (total > maxTotal) throw new DocumentOperationError("too_large");
    files.push({ name: source.exportName, bytes: loaded.buffer });
  }
  return files;
}

/** Keep the slot and output reservation while a slow client owns the response. */
function sendBuffer(res: Response, bytes: Buffer, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => { cleanup(); resolve(); };
    const close = () => { cleanup(); reject(new DocumentOperationError("aborted")); };
    const abort = () => { res.destroy(); };
    const cleanup = () => { res.removeListener("finish", finish); res.removeListener("close", close); signal.removeEventListener("abort", abort); };
    res.once("finish", finish); res.once("close", close); signal.addEventListener("abort", abort, { once: true });
    if (res.destroyed) { close(); return; }
    if (signal.aborted) { abort(); return; }
    res.setHeader("Content-Length", bytes.length); res.end(bytes);
  });
}

export async function sendDocumentExport(req: Request, res: Response, mode: "zip" | "pdf", sources: DocumentExportSource[],
  filename: string, audit: (branches: Record<string, number | null>) => Promise<void>): Promise<void> {
  const controller = new AbortController();
  const disconnect = () => { if (!res.writableFinished) controller.abort(new DocumentOperationError("aborted")); };
  res.once("close", disconnect);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const limits = L[mode];
    if (!sources.length || sources.length > limits.maxFiles) throw new DocumentOperationError("too_many");
    const reservation = 2 * limits.maxInputBytes + 2 * limits.maxOutputBytes + L.workerHeapMb * 1024 * 1024 + L.maxFileBytes;
    await admission.run(reservation, controller.signal, async () => {
      timer = setTimeout(() => controller.abort(new DocumentOperationError("timeout")), L.operationTimeoutMs);
      await validateCurrentAccess(req, sources, controller.signal);
      const files = await readSources(sources, limits.maxInputBytes, controller.signal);
      const bytes = await runDocumentOperationWorker(mode, files, controller.signal);
      const branches = await validateCurrentAccess(req, sources, controller.signal);
      throwIfDocumentOperationAborted(controller.signal);
      await audit(branches);
      throwIfDocumentOperationAborted(controller.signal);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Type", mode === "zip" ? "application/zip" : "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
      await sendBuffer(res, bytes, controller.signal);
    });
  } catch (error) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(); return; }
    const reason = error instanceof DocumentOperationError ? error.reason
      : error instanceof DocumentByteLimitError ? error.reason === "too_large" ? "too_large" : "timeout" : "unexpected";
    const status = ["too_large", "too_many", "too_many_pages"].includes(reason) ? 413 : reason === "busy" || reason === "timeout" ? 503
      : reason === "binding_changed" ? 409 : reason === "missing_file" ? 404 : reason === "invalid_pdf" ? 422 : 500;
    if (status === 503) res.setHeader("Retry-After", "5");
    logOperationalError("documents.operation_failed", error, status);
    res.status(status).json({ error: mode === "zip" ? "Failed to download ZIP" : "Failed to merge PDFs",
      code: status === 413 ? "DOCUMENT_OPERATION_LIMIT" : status === 503 ? "DOCUMENT_OPERATION_BUSY" : "DOCUMENT_OPERATION_FAILED" });
  } finally { if (timer) clearTimeout(timer); res.removeListener("close", disconnect); }
}
