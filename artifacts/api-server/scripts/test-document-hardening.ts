import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { PDFDocument } from "pdf-lib";
import express from "express";
import { spawnSync } from "node:child_process";
import { createDocumentOperationAdmission, DOCUMENT_OPERATION_LIMITS as L } from "../src/lib/documentOperationBudget";
import { runDocumentOperationWorker, documentOperationWorkerSnapshot } from "../src/lib/documentOperationWorker";
import { readBoundedDocumentStream } from "../src/lib/documentByteLimits";
import { operationalErrorHandler, runWithOperationalTrace, setOperationalLogTestSink, installOperationalConsoleProtection, logOperationalError } from "../src/lib/operationalLog";

test("production bootstrap protects legacy console calls without opt-in", () => {
  const module = new URL("../src/lib/operationalLog.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `await import(${JSON.stringify(module)}); console.error('private-email-SECRET', new Error('private-SQL-SECRET')); console.warn({token:'private-SECRET'});`],
    { env: { ...process.env, NODE_ENV: "production" }, encoding: "utf8", timeout: 10_000, maxBuffer: 65536 });
  assert.equal(child.status, 0, child.stderr); assert.ok(!child.stderr.includes("SECRET"));
  const rows = child.stderr.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.map(r=>r.event), ["legacy.console_error","legacy.console_warn"]);
});

test("operational logs discard SQL, secrets, hostile properties and caller IDs", async () => {
  process.env.NODE_ENV = "test";
  const records: Record<string, unknown>[] = [], restore = setOperationalLogTestSink(r => records.push(r));
  const protect = installOperationalConsoleProtection();
  try {
    const canary = "private@example.invalid passport-SECRET token-SECRET SELECT params-SECRET";
    const error = Object.assign(new Error(canary), { code: "23505", cause: { query: canary, params: [canary] } });
    runWithOperationalTrace(() => { console.error(canary, error); console.warn({ secret: canary }); logOperationalError(canary, error, 500); });
    logOperationalError("http.request_failed", Object.defineProperty({}, "name", { get() { throw Error(canary); } }));
    assert.equal(records.length, 4); assert.ok(!JSON.stringify(records).includes("SECRET"));
    assert.ok(!JSON.stringify(records).includes("example.invalid")); assert.equal(records[0].code, "23505");
    assert.match(String(records[0].traceId), /^[0-9a-f-]{36}$/);
    assert.equal(records[0].traceId, records[2].traceId);
    const app = express();
    app.use((_req, res, next) => runWithOperationalTrace(id => { res.setHeader("X-Trace-ID", id); next(); }));
    app.get("/:status", (req, _res, next) => next(Object.assign(new Error(canary), { status: Number(req.params.status) })));
    app.use(operationalErrorHandler);
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    try { for (const status of [400, 500, 200, 999]) {
      const res = await fetch(`http://127.0.0.1:${(server.address() as any).port}/${status}`, { headers: { "X-Request-ID": canary } });
      assert.equal(res.status, [400, 500].includes(status) ? status : 500);
      assert.ok(!(await res.text()).includes("SECRET"));
      assert.equal(records.at(-1)?.traceId, res.headers.get("x-trace-id"));
    }} finally { await new Promise<void>(r => server.close(() => r())); }
  } finally { protect(); restore(); }
});

test("admission bounds active bytes, queue, cancellation and actual cleanup", async () => {
  const gate = createDocumentOperationAdmission({ maxActive: 1, maxQueued: 1, maxReservedBytes: 100, queueTimeoutMs: 30 });
  const signal = new AbortController().signal;
  let release!: () => void, entered = false;
  const first = gate.run(100, signal, () => new Promise<void>(r => { release = r; }));
  await delay(1);
  const queued = gate.run(100, signal, async () => { entered = true; });
  await assert.rejects(gate.run(1, signal, async () => {}), { reason: "busy" });
  await assert.rejects(queued, { reason: "busy" }); assert.equal(entered, false);
  const abort = new AbortController(); const pending = gate.run(50, abort.signal, async () => { entered = true; });
  abort.abort(); await assert.rejects(pending, { reason: "aborted" });
  assert.deepEqual(gate.snapshot(), { active: 1, queued: 0, reservedBytes: 100 });
  release(); await first; assert.equal(gate.snapshot().reservedBytes, 0);
  await assert.rejects(gate.run(101, signal, async () => {}), { reason: "too_large" });
});

test("bounded streams reject overflow, timeout and abort, retaining slot through destroy", async () => {
  await assert.rejects(readBoundedDocumentStream(Readable.from([Buffer.alloc(11)]), { maxBytes: 10, readTimeoutMs: 100 }), { reason: "too_large" });
  let closed = false;
  const slow = new Readable({ read() {}, destroy(error, cb) { setTimeout(() => { closed = true; cb(error); }, 20); } });
  await assert.rejects(readBoundedDocumentStream(slow, { maxBytes: 10, readTimeoutMs: 5 }), { reason: "read_timeout" });
  assert.ok(closed && slow.closed);
  const abort = new AbortController(), stalled = new Readable({ read() {} });
  const read = readBoundedDocumentStream(stalled, { maxBytes: 10, readTimeoutMs: 500, signal: abort.signal });
  abort.abort(); await assert.rejects(read, { reason: "read_timeout" }); assert.ok(stalled.closed);
  const bytes = await readBoundedDocumentStream(Readable.from([Buffer.from("ok")]), { maxBytes: 1024 * 1024, readTimeoutMs: 100, compact: true });
  assert.equal(bytes.toString(), "ok"); assert.ok(bytes.buffer.byteLength < 1024 * 1024);
});

test("real ZIP worker produces complete archive, no traversal and no leaked workers", async () => {
  const signal = new AbortController().signal;
  const zip = await runDocumentOperationWorker("zip", [{ name: "first.txt", bytes: Buffer.from("first") }, { name: "second.txt", bytes: Buffer.from("second") }], signal);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const eocd = zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  assert.ok(eocd > 0); assert.equal(zip.readUInt16LE(eocd + 10), 2);
  assert.ok(zip.includes(Buffer.from("first.txt"))); assert.ok(zip.includes(Buffer.from("second.txt")));
  await assert.rejects(runDocumentOperationWorker("zip", [{ name: "../private", bytes: Buffer.from("x") }], signal));
  await assert.rejects(runDocumentOperationWorker("zip", Array(51).fill({ name: "x", bytes: Buffer.from("x") }), signal), { reason: "too_many" });
  assert.equal(documentOperationWorkerSnapshot().active, 0);
});

test("real PDF worker preserves page order, enforces pages and terminates timeout/abort", async () => {
  const signal = new AbortController().signal;
  const a = await PDFDocument.create(); a.addPage([111,222]);
  const b = await PDFDocument.create(); b.addPage([333,444]); b.addPage([555,666]);
  const files = [{ name: "a.pdf", bytes: Buffer.from(await a.save()) }, { name: "b.pdf", bytes: Buffer.from(await b.save()) }];
  const result = await PDFDocument.load(await runDocumentOperationWorker("pdf", files, signal));
  assert.equal((await runDocumentOperationWorker("pdf-inspect", files.slice(0, 1), signal))[0], 1);
  await assert.rejects(runDocumentOperationWorker("pdf-inspect", files, signal), { reason: "too_many" });
  assert.deepEqual(result.getPages().map(p => p.getWidth()), [111,333,555]);
  await assert.rejects(runDocumentOperationWorker("pdf", [{ name: "bad.pdf", bytes: Buffer.from("private broken PDF") }], signal), { reason: "invalid_pdf" });
  const big = await PDFDocument.create(); for (let n=0;n<=L.maxPages;n++) big.addPage();
  await assert.rejects(runDocumentOperationWorker("pdf", [{ name: "big.pdf", bytes: Buffer.from(await big.save()) }], signal), { reason: "too_many_pages" });
  await assert.rejects(runDocumentOperationWorker("pdf", files, signal, 1), { reason: "timeout" });
  const abort = new AbortController(); const work = runDocumentOperationWorker("pdf", files, abort.signal); abort.abort();
  await assert.rejects(work, { reason: "aborted" });
  assert.equal(documentOperationWorkerSnapshot().active, 0);
});
