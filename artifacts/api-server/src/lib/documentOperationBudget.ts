export class DocumentOperationError extends Error {
  constructor(readonly reason: "too_large" | "too_many" | "too_many_pages" | "invalid_pdf" | "missing_file" | "aborted" | "timeout" | "busy" | "binding_changed") {
    super("Document operation rejected"); this.name = "DocumentOperationError";
  }
}

const MiB = 1024 * 1024;
export const DOCUMENT_OPERATION_LIMITS = Object.freeze({
  zip: Object.freeze({ maxFiles: 50, maxInputBytes: 50 * MiB, maxOutputBytes: 55 * MiB }),
  pdf: Object.freeze({ maxFiles: 20, maxInputBytes: 25 * MiB, maxOutputBytes: 25 * MiB }),
  maxFileBytes: 25 * MiB, maxPages: 500, readTimeoutMs: 10_000, operationTimeoutMs: 30_000,
  workerHeapMb: 128, maxActive: 2, maxQueued: 4, queueTimeoutMs: 5_000, maxReservedBytes: 768 * MiB,
});

export function throwIfDocumentOperationAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof DocumentOperationError ? signal.reason : new DocumentOperationError("aborted");
}

/** Queued jobs hold no document bytes. Slots remain owned until cleanup finishes. */
export function createDocumentOperationAdmission(limits: { maxActive: number; maxQueued: number; maxReservedBytes: number; queueTimeoutMs: number }) {
  for (const key of ["maxActive", "maxQueued", "maxReservedBytes", "queueTimeoutMs"] as const) {
    const n = limits[key];
    if (!Number.isSafeInteger(n) || n < (key === "maxQueued" ? 0 : 1)) throw new Error("Invalid document admission limits");
  }
  let active = 0, reservedBytes = 0;
  type Waiter = { bytes: number; resolve: (release: () => void) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; signal: AbortSignal; abort: () => void };
  const queue: Waiter[] = [];
  const canStart = (bytes: number) => active < limits.maxActive && bytes <= limits.maxReservedBytes - reservedBytes;
  function reserve(bytes: number) {
    active++; reservedBytes += bytes; let done = false;
    return () => { if (done) return; done = true; active--; reservedBytes -= bytes; drain(); };
  }
  function remove(waiter: Waiter) { clearTimeout(waiter.timer); waiter.signal.removeEventListener("abort", waiter.abort); const i = queue.indexOf(waiter); if (i >= 0) queue.splice(i, 1); }
  function drain() {
    while (queue[0] && canStart(queue[0].bytes)) {
      const waiter = queue[0]; remove(waiter);
      if (waiter.signal.aborted) { waiter.reject(new DocumentOperationError("aborted")); continue; }
      waiter.resolve(reserve(waiter.bytes));
    }
  }
  async function acquire(bytes: number, signal: AbortSignal): Promise<() => void> {
    throwIfDocumentOperationAborted(signal);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > limits.maxReservedBytes) throw new DocumentOperationError("too_large");
    if (!queue.length && canStart(bytes)) return reserve(bytes);
    if (queue.length >= limits.maxQueued) throw new DocumentOperationError("busy");
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { bytes, resolve, reject, signal,
        timer: setTimeout(() => { remove(waiter); reject(new DocumentOperationError("busy")); drain(); }, limits.queueTimeoutMs),
        abort: () => { remove(waiter); reject(new DocumentOperationError("aborted")); drain(); } };
      queue.push(waiter); signal.addEventListener("abort", waiter.abort, { once: true });
      if (signal.aborted) waiter.abort();
    });
  }
  return {
    async run<T>(bytes: number, signal: AbortSignal, operation: () => Promise<T>) {
      const release = await acquire(bytes, signal);
      try { throwIfDocumentOperationAborted(signal); return await operation(); } finally { release(); }
    },
    snapshot: () => ({ active, queued: queue.length, reservedBytes }),
  };
}
