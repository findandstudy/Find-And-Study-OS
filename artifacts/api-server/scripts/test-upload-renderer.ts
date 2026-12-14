import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";

test("renderer jobs isolate configuration, concurrent inputs and unsafe or stale outputs", {
  skip: process.platform !== "linux",
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "staging-renderer-"));
  const before = { ...process.env };
  try {
    Object.assign(process.env, {
      TMPDIR: dir, TARGET_MAX_BYTES: "60", STAGING_CANARY: "synthetic", GS_OPTIONS: "synthetic",
      PATH: fileURLToPath(new URL("./fixtures/isolated-pdf-tools", import.meta.url)) + delimiter + before.PATH,
    });
    const { processUpload } = await import("../src/lib/uploads/processUpload");
    await Promise.all(["first", "second", "link", "large", "bad", "stale"].map(async name => {
      const input = Buffer.from("%PDF-1.4\n" + name + "\n" + "x".repeat(210) + "\n%%EOF\n");
      const result = await processUpload(input, "synthetic.pdf", "application/pdf");
      const allowed = name === "first" || name === "second";
      assert.equal(result.meta.compressed, allowed, name);
      assert.deepEqual(result.buffer, allowed ? Buffer.from("%PDF-1.4\n" + name + "\n%%EOF\n") : input);
    }));
    assert.deepEqual((await readdir(dir)).filter(name => name.startsWith("pdf-compress-")), []);
  } finally {
    for (const key of ["TMPDIR", "TARGET_MAX_BYTES", "STAGING_CANARY", "GS_OPTIONS", "PATH"]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("staging Ghostscript compresses a readable PDF without modifying its page count", {
  skip: process.platform !== "linux" || process.env.STAGING_AUDIT_DISPOSABLE !== "1",
}, async () => {
  const previous = process.env.TARGET_MAX_BYTES;
  try {
    process.env.TARGET_MAX_BYTES = "30000";
    const { processUpload } = await import("../src/lib/uploads/processUpload");
    const doc = await PDFDocument.create();
    doc.addPage().drawText("Staging fixture");
    doc.addPage().drawText("Second page");
    const input = Buffer.from(await doc.save({ useObjectStreams: false }));
    const padded = Buffer.concat([input.subarray(0, input.lastIndexOf("%%EOF")),
      Buffer.from("%" + " ".repeat(50000) + "\n%%EOF\n")]);
    const result = await processUpload(padded, "sample.pdf", "application/pdf");
    assert.ok(result.meta.compressed && result.buffer.length < padded.length);
    assert.equal((await PDFDocument.load(result.buffer)).getPageCount(), 2);
  } finally {
    if (previous === undefined) delete process.env.TARGET_MAX_BYTES;
    else process.env.TARGET_MAX_BYTES = previous;
  }
});
