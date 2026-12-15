import { EMBED_DOCUMENT_MANIFEST_LIMIT } from "./embedDocumentManifest";
import { APPLICATION_DOCUMENT_MAX_SIZE, isAllowedMimeType, isPdf, validateStudentDocumentFile, validateStudentDocumentBuffer } from "./fileUploadValidation";
import { processUpload, UploadTooLargeError } from "./uploads/processUpload";

export type PreparedEmbedDocument = {
  label: string;
  data: string;
  mediaType: string;
  sizeBytes?: number | null;
};

export async function prepareApplicationDocuments(rawDocuments: unknown): Promise<{
  validDocs: PreparedEmbedDocument[];
  warnings: string[];
  inputCount: number;
}> {
  const rawDocs = Array.isArray(rawDocuments)
    ? rawDocuments.slice(0, EMBED_DOCUMENT_MANIFEST_LIMIT)
    : [];
  const docArray = rawDocs
    .filter((d: any) => d && typeof d === "object" && d.label && d.data && typeof d.data === "string")
    .map((d: any) => ({ ...d }));

  for (const doc of docArray) {
    const rawData = String(doc.data || "");
    if (/^data:/i.test(rawData) && rawData.includes(",")) {
      const commaIdx = rawData.indexOf(",");
      doc.data = rawData.slice(commaIdx + 1);
      if (!doc.mediaType) {
        const match = /^data:([^;,]+)/i.exec(rawData.slice(0, commaIdx));
        if (match?.[1]) doc.mediaType = match[1].trim().toLowerCase();
      }
    }
    doc.data = String(doc.data || "").replace(/\s/g, "");
  }

  const validDocs: PreparedEmbedDocument[] = [];
  const warnings: string[] = [];
  for (const doc of docArray) {
    const mime = String(doc.mediaType || "");
    const label = String(doc.label || "document");
    if (!mime || !isAllowedMimeType(mime)) {
      warnings.push(`${label}: Sadece PDF, JPG, JPEG ve PNG dosyaları yükleyebilirsiniz.`);
      continue;
    }
    const syntheticExt = isPdf(mime) ? ".pdf" : mime === "image/png" ? ".png" : ".jpg";
    const syntheticFileName = `document${syntheticExt}`;
    let buffer: Buffer;
    try {
      buffer = Buffer.from(doc.data || "", "base64");
    } catch {
      warnings.push(`${label}: Invalid base64 file data`);
      continue;
    }
    const intakeValidationError = validateStudentDocumentFile(label, syntheticFileName, mime, buffer.length);
    if (intakeValidationError) {
      warnings.push(`${label}: ${intakeValidationError.message}`);
      continue;
    }
    const validationError = await validateStudentDocumentBuffer(label, syntheticFileName, mime, buffer);
    if (validationError) {
      warnings.push(`${label}: ${validationError.message}`);
      continue;
    }
    try {
      const processed = await processUpload(buffer, syntheticFileName, mime);
      if (processed.meta.compressed) {
        doc.data = processed.buffer.toString("base64");
        doc.mediaType = processed.mime;
        doc.sizeBytes = processed.buffer.length;
      } else {
        doc.sizeBytes = buffer.length;
      }
    } catch (err) {
      if (err instanceof UploadTooLargeError) {
        warnings.push(`${label}: ${err.message}`);
        continue;
      }
      console.error("[intake] Upload optimization failed, retaining validated file");
      doc.sizeBytes = buffer.length;
    }
    validDocs.push({
      label: label.toLowerCase(),
      data: doc.data,
      mediaType: doc.mediaType,
      sizeBytes: Number(doc.sizeBytes) || buffer.length,
    });
  }

  const totalDocSize = validDocs.reduce((sum, doc) => sum + (doc.sizeBytes || 0), 0);
  if (totalDocSize > APPLICATION_DOCUMENT_MAX_SIZE * 4) {
    warnings.push("Documents too large. Maximum total size is 20 MB.");
    validDocs.length = 0;
  }

  return { validDocs, warnings, inputCount: docArray.length };
}
