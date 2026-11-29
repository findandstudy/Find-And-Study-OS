import assert from "node:assert/strict";
import test from "node:test";
import { visaDocumentBytes } from "../src/lib/visaPreparation/documentEvidence";

test("PDF JPEG PNG are bounded and MIME-bound, never inferred from extension", async () => {
  for (const [mimeType, buffer] of [
    ["application/pdf", Buffer.from("%PDF-1.7 TEST")],
    ["image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
    ["image/jpeg", Buffer.from([255, 216, 255, 1])],
  ] as const) {
    const result = await visaDocumentBytes(
      { name: "TEST evidence", mimeType, fileData: buffer.toString("base64") },
      async (_s, limits) => {
        assert.equal(limits.maxBytes, 2097152);
        assert.equal(limits.readTimeoutMs, 5000);
        return { buffer };
      },
    );
    assert.equal(result.hash.length, 64);
    await assert.rejects(
      () =>
        visaDocumentBytes(
          { name: "TEST evidence", mimeType: "text/html" },
          async () => ({ buffer }),
        ),
      /synthetic_document_required/,
    );
  }
  for (const buffer of [Buffer.from("<script>"), Buffer.alloc(2097153)])
    await assert.rejects(
      () =>
        visaDocumentBytes(
          { name: "TEST evidence", mimeType: "application/pdf" },
          async () => ({ buffer }),
        ),
      /synthetic_document_required/,
    );
});
test("owned local storage references work; URLs never become network fetches", async () => {
  const prior = process.env.STORAGE_DRIVER;
  process.env.STORAGE_DRIVER = "local";
  try {
    let seen: any;
    const load = async (source: unknown) => {
      seen = source;
      return { buffer: Buffer.from("%PDF-1.7 TEST") };
    };
    await visaDocumentBytes(
      {
        name: "TEST evidence",
        mimeType: "application/pdf",
        fileUrl:
          "https://staging.findandstudy.com/api/storage/objects/test.pdf",
      },
      load,
    );
    assert.equal(seen.fileKey, "/objects/test.pdf");
    assert.equal(seen.fileUrl, undefined);
    for (const fileUrl of [
      "https://evil.test/private.pdf",
      "http://169.254.169.254/secret",
      "https://staging.findandstudy.com/api/storage/objects/test.pdf?token=secret",
    ])
      await assert.rejects(
        () => visaDocumentBytes({ name: "TEST evidence", fileUrl }, load),
        /local_document_required/,
      );
    for (const fileKey of [
      "../outside",
      "https://evil.test/object",
      "/objects/%2e%2e/test",
    ])
      await assert.rejects(
        () => visaDocumentBytes({ name: "TEST evidence", fileKey }, load),
        /synthetic_document_required/,
      );
    await assert.rejects(
      () =>
        visaDocumentBytes(
          { name: "Live evidence", fileKey: "/objects/test" },
          load,
        ),
      /synthetic_document_required/,
    );
    process.env.STORAGE_DRIVER = "gcs";
    await assert.rejects(
      () =>
        visaDocumentBytes(
          { name: "TEST evidence", fileKey: "/objects/test" },
          load,
        ),
      /local_document_required/,
    );
  } finally {
    if (prior === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = prior;
  }
});
test("missing storage and changed content cannot masquerade as verified evidence", async () => {
  const input = {
    name: "TEST evidence",
    mimeType: "application/pdf",
    fileData: "TEST",
  };
  await assert.rejects(
    () => visaDocumentBytes(input, async () => null),
    /synthetic_document_required/,
  );
  const one = await visaDocumentBytes(input, async () => ({
    buffer: Buffer.from("%PDF-1.7 one"),
  }));
  const two = await visaDocumentBytes(input, async () => ({
    buffer: Buffer.from("%PDF-1.7 two"),
  }));
  assert.notEqual(one.hash, two.hash);
});
