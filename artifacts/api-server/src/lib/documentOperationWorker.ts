import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { DOCUMENT_OPERATION_LIMITS as L, DocumentOperationError, throwIfDocumentOperationAborted } from "./documentOperationBudget";
const moduleRequire = createRequire(typeof __filename === "string" ? __filename : import.meta.url);
const activeWorkers = new Set<Worker>();

// Only this reviewed fixed program is executed; no client code or module path.
const source = `
const { parentPort, workerData: d } = require('node:worker_threads');
(async () => {
 try {
  let bytes;
  if (d.mode === 'zip') {
   const factory = require(d.archiveModule);
   const archive = (typeof factory === 'function' ? factory : factory.default)('zip', { zlib: { level: 5 } });
   const { Writable } = require('node:stream');
   const target = Buffer.allocUnsafeSlow(d.maxOutputBytes); let length = 0;
   await new Promise((resolve, reject) => {
    const sink = new Writable({ write(chunk, _encoding, callback) {
     if (chunk.length > target.length - length) { callback(new Error('too_large')); return; }
     target.set(chunk, length); length += chunk.length; callback();
    }});
    sink.once('finish', resolve); sink.once('error', reject); archive.once('error', reject); archive.once('warning', reject);
    archive.pipe(sink);
    for (const file of d.files) archive.append(Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength), { name: file.name });
    archive.finalize().catch(reject);
   });
   bytes = Uint8Array.from(target.subarray(0, length));
  } else if (d.mode === 'pdf-inspect') {
   const { PDFDocument } = require(d.pdfModule);
   const pdf = await PDFDocument.load(d.files[0].bytes, { updateMetadata: false, throwOnInvalidObject: true });
   const pages = pdf.getPageCount();
   if (pages > d.maxPages) throw new Error('too_many_pages');
   if (!pages) throw new Error('invalid_pdf');
   bytes = Uint8Array.of(pages);
  } else {
   const { PDFDocument } = require(d.pdfModule);
   const merged = await PDFDocument.create(); let pages = 0;
   for (const file of d.files) {
    const pdf = await PDFDocument.load(file.bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const count = pdf.getPageCount(); pages += count;
    if (pages > d.maxPages) throw new Error('too_many_pages');
    const copies = await merged.copyPages(pdf, pdf.getPageIndices());
    for (const page of copies) merged.addPage(page);
   }
   if (!pages) throw new Error('invalid_pdf');
   bytes = await merged.save();
   if (bytes.byteLength > d.maxOutputBytes) throw new Error('too_large');
  }
  parentPort.postMessage({ bytes }, [bytes.buffer]);
 } catch (error) {
  const reason = ['too_large','too_many_pages'].includes(error?.message) ? error.message : 'invalid_pdf';
  parentPort.postMessage({ reason });
 }
})().catch(() => parentPort.postMessage({ reason: 'invalid_pdf' }));
`;

export async function runDocumentOperationWorker(mode: "zip" | "pdf" | "pdf-inspect", files: { name: string; bytes: Buffer }[], signal: AbortSignal, timeoutMs: number = L.operationTimeoutMs): Promise<Buffer> {
  throwIfDocumentOperationAborted(signal);
  const limits = mode === "pdf-inspect" ? L.pdf : L[mode];
  if (!files.length || files.length > (mode === "pdf-inspect" ? 1 : limits.maxFiles)) throw new DocumentOperationError("too_many");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > L.operationTimeoutMs) throw new Error("Invalid document worker deadline");
  let total = 0;
  for (const file of files) {
    total += file.bytes.length;
    if (!file.bytes.length || file.bytes.length > L.maxFileBytes || total > limits.maxInputBytes) throw new DocumentOperationError("too_large");
    if (!file.name || file.name.length > 240 || /[\\/\x00-\x1f]/.test(file.name)) throw new DocumentOperationError("invalid_pdf");
  }
  const inputs = files.map(file => ({ name: file.name, bytes: Uint8Array.from(file.bytes) }));
  let worker: Worker | undefined, timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  try {
    worker = new Worker(source, { eval: true, execArgv: [], stdout: true, stderr: true,
      workerData: { mode, files: inputs, maxOutputBytes: limits.maxOutputBytes, maxPages: mode === "pdf-inspect" ? 30 : L.maxPages,
        archiveModule: moduleRequire.resolve("archiver"), pdfModule: moduleRequire.resolve("pdf-lib") },
      transferList: inputs.map(file => file.bytes.buffer),
      resourceLimits: { maxOldGenerationSizeMb: L.workerHeapMb, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } });
    activeWorkers.add(worker);
    // Library diagnostics can contain private PDF content. Drain without logging.
    worker.stdout?.resume(); worker.stderr?.resume();
    return await new Promise<Buffer>((resolve, reject) => {
      abort = () => reject(signal.reason instanceof DocumentOperationError ? signal.reason : new DocumentOperationError("aborted"));
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => reject(new DocumentOperationError("timeout")), timeoutMs);
      worker!.once("message", (reply: unknown) => {
        const r = reply as { bytes?: unknown; reason?: unknown };
        if (r?.bytes instanceof Uint8Array && r.bytes.byteLength > 0 && r.bytes.byteLength <= limits.maxOutputBytes) resolve(Buffer.from(r.bytes));
        else reject(new DocumentOperationError(r?.reason === "too_many_pages" ? "too_many_pages" : r?.reason === "too_large" ? "too_large" : "invalid_pdf"));
      });
      worker!.once("error", () => reject(new DocumentOperationError("too_large")));
      worker!.once("exit", () => reject(new DocumentOperationError("invalid_pdf")));
      if (signal.aborted) abort();
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
    if (worker) { await worker.terminate(); activeWorkers.delete(worker); }
  }
}

export function documentOperationWorkerSnapshot() { return { active: activeWorkers.size }; }
