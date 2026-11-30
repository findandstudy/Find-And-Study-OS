import { apiFetch } from "./apiFetch";
import { sanitizeFileName } from "./fileUploadValidation";

export async function loadApplicationStageDocument(
  applicationId: number,
  documentId: number,
) {
  if (
    ![applicationId, documentId].every(
      (id) => Number.isSafeInteger(id) && id > 0,
    )
  )
    throw Error("Invalid document");
  const response = await apiFetch(
    `/api/applications/${applicationId}/stage-documents/${documentId}/download`,
    { redirect: "error" },
  );
  if (
    !response.ok ||
    /(?:text\/html|application\/json)/i.test(
      response.headers.get("content-type") ?? "",
    )
  )
    throw Error("Document unavailable");
  const blob = await response.blob();
  if (!blob.size || blob.size > 25 * 1024 * 1024)
    throw Error("Invalid document size");
  return blob;
}

export async function downloadApplicationStageDocument(
  applicationId: number,
  documentId: number,
  fileName: string,
) {
  const blob = await loadApplicationStageDocument(applicationId, documentId);
  const url = URL.createObjectURL(blob),
    anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sanitizeFileName(fileName);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
