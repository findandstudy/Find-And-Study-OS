import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, rgb } from "pdf-lib";
import sharp from "sharp";
import { renderPortablePdfPhoto } from "../src/lib/studentPhotoPdfRenderer";

test("portable renderer needs no system binaries or writable temp and renders only page one", async () => {
  const pdf = await PDFDocument.create();
  for (const color of [rgb(1, 0, 0), rgb(0, 0, 1)]) {
    pdf.addPage([200, 800]).drawRectangle({ x: 0, y: 0, width: 200, height: 800, color });
  }
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP };
  try {
    process.env.PATH = "";
    process.env.TMPDIR = process.env.TEMP = "/does-not-exist/readonly";
    const image = await renderPortablePdfPhoto(Buffer.from(await pdf.save()));
    assert.ok(image);
    const metadata = await sharp(image).metadata();
    assert.equal(metadata.width, 128);
    assert.equal(metadata.height, 512);
    assert.ok(image.length <= 1024 * 1024);
    const stats = await sharp(image).stats();
    assert.ok(stats.channels[0].mean > stats.channels[2].mean * 2);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("invalid and oversized PDFs fail safely and a subsequent valid render still works", async () => {
  assert.equal(await renderPortablePdfPhoto(Buffer.alloc(0)), null);
  assert.equal(await renderPortablePdfPhoto(Buffer.alloc(25 * 1024 * 1024 + 1)), null);
  assert.equal(await renderPortablePdfPhoto(Buffer.from("%PDF-invalid")), null);
  const pdf = await PDFDocument.create();
  pdf.addPage([50, 50]);
  assert.ok(await renderPortablePdfPhoto(Buffer.from(await pdf.save())));
});
