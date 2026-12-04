type Upload = { key: string; label: string; file: File };
export type SavedStudentUploads = Map<string, { file: File; id: number }>;
type PendingApplication = { intent: string; files: Upload[]; body: string; key: string };
const pendingApplications = new WeakMap<SavedStudentUploads, PendingApplication>();

type Dependencies = {
  request: <T = unknown>(path: string, options: RequestInit) => Promise<T>;
  upload: (file: File) => Promise<{ fileKey: string; mimeType: string; sizeBytes: number }>;
  register: (data: {
    studentId: number; name: string; type: string; status: string;
    fileKey: string; mimeType: string; sizeBytes: number; originalFileName: string;
  }) => Promise<{ id: number }>;
};

/** Reuses the authenticated self-profile, private upload and Course Finder APIs.
 * No user-supplied student ID or email can select another student's account.
 * Keep registered uploads on retry; a failed application must not upload them twice.
 */
export async function submitOwnProgramApplication(
  input: { programId: number; form: Record<string, string>; documents: Upload[]; uploadedDocumentIds?: number[]; profileVersion?: string | null; applicationSessionKey?: string; onProfileSaved?: (version: string) => void },
  deps: Dependencies,
  saved: SavedStudentUploads,
) {
  const selectedIds = input.uploadedDocumentIds || [];
  if(selectedIds.length>50||selectedIds.some(id=>!Number.isSafeInteger(id)||id<=0))throw new Error("Invalid document receipts");
  const intent = JSON.stringify([input.applicationSessionKey || null, input.programId, input.form, [...selectedIds].sort((a,b)=>a-b)]);
  const priorCommand = pendingApplications.get(saved);
  if (priorCommand?.intent === intent && priorCommand.files.length === input.documents.length &&
      input.documents.every(doc => priorCommand.files.some(prior => prior.key === doc.key && prior.file === doc.file))) {
    // The earlier profile/upload steps already succeeded. A response-loss retry
    // resends that exact application command, without rewriting the profile.
    return deps.request('/api/course-finder/apply', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': priorCommand.key }, body: priorCommand.body });
  }
  const fields = [
    'firstName', 'lastName', 'nationality', 'dateOfBirth', 'gender',
    'passportNumber', 'passportIssueDate', 'passportExpiry', 'motherName', 'fatherName',
    'address', 'highSchool', 'universityBachelor', 'universityMaster',
    'graduationYear', 'gpa', 'languageScore',
  ];
  // Empty optional extraction fields must not erase existing profile information.
  const profileData: Record<string, string | number | null> = {};
  for (const key of fields) if (input.form[key]?.trim()) profileData[key] = input.form[key].trim();
  if (input.form.graduationYear?.trim()) {
    const year = Number(input.form.graduationYear);
    if (!Number.isInteger(year)) throw new Error('Invalid graduation year');
    profileData.graduationYear = year;
  }
  if (input.form.phone?.trim()) {
    const phone = input.form.phone.trim();
    profileData.phone = phone.startsWith('+') ? phone : `${input.form.phoneCode || ''}${phone}`;
  }
  if (input.profileVersion === undefined) throw new Error("Reload the student profile before applying");
  profileData.expectedProfileVersion = input.profileVersion;
  const profile = await deps.request<{ id: number; profileVersion: string }>('/api/students/me', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profileData),
  });
  if (!Number.isSafeInteger(profile.id) || profile.id <= 0 || typeof profile.profileVersion !== 'string') throw new Error('Invalid student profile');
  input.onProfileSaved?.(profile.profileVersion);
  const uploadedDocumentIds: number[] = [...new Set(selectedIds)];
  for (const doc of input.documents) {
    const prior = saved.get(doc.key);
    if (prior?.file === doc.file) { uploadedDocumentIds.push(prior.id); continue; }
    const file = await deps.upload(doc.file);
    const record = await deps.register({
      ...file, studentId: profile.id, name: doc.label, type: doc.key === 'photograph' ? 'photo' : doc.key,
      status: 'pending', originalFileName: doc.file.name,
    });
    if (!Number.isSafeInteger(record.id) || record.id <= 0) throw new Error('Invalid document record');
    saved.set(doc.key, { file: doc.file, id: record.id });
    uploadedDocumentIds.push(record.id);
  }
  const body = JSON.stringify({ studentId: profile.id, programId: input.programId, uploadedDocumentIds: [...new Set(uploadedDocumentIds)].sort((a,b)=>a-b), notes: input.form.notes?.trim() || null });
  const command = { intent, files: input.documents.map(doc => ({ ...doc })), body, key: crypto.randomUUID() };
  pendingApplications.set(saved, command);
  return deps.request('/api/course-finder/apply', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.key }, body,
  });
}
