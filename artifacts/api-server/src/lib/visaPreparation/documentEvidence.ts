import { VisaPreparationError } from "./catalog";
import { visaHash } from "./workflow";

export type VisaEvidenceSource = {
  name: string;
  fileData?: string | null;
  fileKey?: string | null;
  fileUrl?: string | null;
  mimeType?: string | null;
};
/** A document is selected by an authorized, owned DB row before calling this
 * reader. Never fetch fileUrl over HTTP or accept a request-provided object key. */
type VisaByteLoader = (
  source: {
    fileKey?: string | null;
    fileData?: string | null;
    mimeType?: string | null;
  },
  limits: { maxBytes: number; readTimeoutMs: number },
) => Promise<{ buffer: Buffer } | null>;
const defaultLoader: VisaByteLoader = async (source, limits) => {
  const { loadDocumentBytes } = await import("../documentBytes");
  return loadDocumentBytes(source, limits);
};
export async function visaDocumentBytes(
  source: VisaEvidenceSource,
  load: VisaByteLoader = defaultLoader,
) {
  if (!/^TEST\b/i.test(source.name))
    throw new VisaPreparationError(422, "synthetic_document_required");
  let fileKey = source.fileKey;
  if (!fileKey && !source.fileData && source.fileUrl) {
    const origin = new URL(
      process.env.BASE_URL || "https://staging.findandstudy.com",
    ).origin;
    let url: URL;
    try {
      url = new URL(source.fileUrl, origin);
    } catch {
      throw new VisaPreparationError(422, "local_document_required");
    }
    if (
      url.origin !== origin ||
      url.search ||
      url.hash ||
      !url.pathname.startsWith("/api/storage/objects/")
    )
      throw new VisaPreparationError(422, "local_document_required");
    fileKey = "/objects/" + url.pathname.slice("/api/storage/objects/".length);
  }
  if (fileKey && (/[:\\%]|\.\./.test(fileKey) || fileKey.length > 1024))
    throw new VisaPreparationError(422, "synthetic_document_required");
  if (fileKey && process.env.STORAGE_DRIVER !== "local")
    throw new VisaPreparationError(422, "local_document_required");
  const loaded = await load(
    { fileKey, fileData: source.fileData, mimeType: source.mimeType },
    {
      maxBytes: 2 * 1024 * 1024,
      readTimeoutMs: 5000,
    },
  );
  if (!loaded)
    throw new VisaPreparationError(422, "synthetic_document_required");
  const bytes = loaded.buffer;
  if (bytes.length > 2 * 1024 * 1024)
    throw new VisaPreparationError(422, "synthetic_document_required");
  const pdf = bytes.subarray(0, 5).equals(Buffer.from("%PDF-"));
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg =
    bytes.length >= 3 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255;
  if (
    !(
      (pdf && source.mimeType === "application/pdf") ||
      (png && source.mimeType === "image/png") ||
      (jpeg && source.mimeType === "image/jpeg")
    )
  )
    throw new VisaPreparationError(422, "synthetic_document_required");
  return {
    bytes,
    hash: visaHash(bytes.toString("base64")),
    mimeType: source.mimeType!,
  };
}
