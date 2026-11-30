type Upload = { key: string; label: string; file: File };
export type SavedStudentUploads = Map<string, { file: File; id: number }>;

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
  input: { programId: number; form: Record<string, string>; documents: Upload[]; uploadedDocumentIds?: number[] },
  deps: Dependencies,
  saved: SavedStudentUploads,
) {
  const selectedIds = input.uploadedDocumentIds || [];
  if(selectedIds.length>50||selectedIds.some(id=>!Number.isSafeInteger(id)||id<=0))throw new Error("Invalid document receipts");
  const fields = [
    'firstName', 'lastName', 'nationality', 'dateOfBirth', 'gender',
    'passportNumber', 'passportIssueDate', 'passportExpiry', 'motherName', 'fatherName',
    'address', 'highSchool', 'universityBachelor', 'universityMaster',
    'graduationYear', 'gpa', 'languageScore',
  ];
  // Empty optional extraction fields must not erase existing profile information.
  const profileData: Record<string, string | number> = {};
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
  const profile = await deps.request<{ id: number }>('/api/students/me', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profileData),
  });
  if (!Number.isSafeInteger(profile.id) || profile.id <= 0) throw new Error('Invalid student profile');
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
  return deps.request('/api/course-finder/apply', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentId: profile.id, programId: input.programId, uploadedDocumentIds: [...new Set(uploadedDocumentIds)], notes: input.form.notes?.trim() || null }),
  });
}
