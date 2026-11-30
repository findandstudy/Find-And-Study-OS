type DocumentCard = {
  studentId?: number | null;
  applicationId?: number | null;
  type?: string | null;
  status?: string | null;
  fileKey?: string | null;
  fileData?: string | null;
};

/** Hide only an exact profile mirror of an application document in this view.
 * Different applications, types, statuses or bytes remain separate. No records
 * are deleted and a matching filename alone never establishes equivalence. */
export function studentDocumentCards<T extends DocumentCard>(documents: T[]): T[] {
  const identity = (doc: T) => {
    const content = doc.fileKey ? ["object", doc.fileKey] : doc.fileData ? ["bytes", doc.fileData] : undefined;
    return doc.studentId != null && content
      ? JSON.stringify([doc.studentId, doc.type, doc.status, ...content])
      : undefined;
  };
  const applicationCopies = new Set(documents.filter(doc => doc.applicationId != null).map(identity).filter(Boolean));
  return documents.filter(doc => doc.applicationId != null || !identity(doc) || !applicationCopies.has(identity(doc)));
}
