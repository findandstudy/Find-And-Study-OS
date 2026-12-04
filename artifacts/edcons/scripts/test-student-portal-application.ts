import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submitOwnProgramApplication, type SavedStudentUploads } from '../src/lib/studentProgramApplication';

function fixture() {
  const calls: { action: string; body?: any; key?: string | null }[] = [];
  const form = { firstName: 'SYNTHETIC', lastName: 'TEST', email: 'test@example.invalid',
    phoneCode: '+90', phone: '5550000010', passportNumber: 'TESTONLY', studentId: '999', highSchool: '' };
  const file = new File(['synthetic'], 'TEST-passport.pdf', { type: 'application/pdf' });
  const input = { profileVersion: '2026-12-04T00:00:00.123456Z', onProfileSaved: (_version: string) => {}, programId: 7, form, documents: [{ key: 'passport', label: 'TEST passport', file }] };
  input.onProfileSaved = version => { input.profileVersion = version; };
  const saved: SavedStudentUploads = new Map();
  const deps = {
    request: async <T>(path: string, options: RequestInit): Promise<T> => {
      calls.push({ action: path, body: JSON.parse(String(options.body)), key: new Headers(options.headers).get("Idempotency-Key") });
      return (path === '/api/students/me' ? { id: 91, profileVersion: '2026-12-04T00:00:01.123456Z' } : { id: 41 }) as T;
    },
    upload: async (_file: File) => {
      calls.push({ action: 'upload' });
      return { fileKey: '/private/TEST', mimeType: 'application/pdf', sizeBytes: 9 };
    },
    register: async (body: any) => { calls.push({ action: 'register', body }); return { id: 123 }; },
  };
  return { calls, input, saved, deps };
}

test('self profile determines ownership; persist private documents before applying', async () => {
  const f = fixture();
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  assert.deepEqual(f.calls.map(x => x.action), ['/api/students/me', 'upload', 'register', '/api/course-finder/apply']);
  assert.equal(f.calls[0].body.studentId, undefined);
  assert.equal(f.calls[0].body.email, undefined);
  assert.equal(f.calls[0].body.highSchool, undefined, 'empty extraction cannot erase stored information');
  assert.equal(f.calls[0].body.phone, '+905550000010');
  assert.equal(f.calls[2].body.studentId, 91);
  assert.deepEqual(f.calls[3].body, { studentId: 91, programId: 7, uploadedDocumentIds: [123], notes: null });
});

test('upload failure never submits an application', async () => {
  const f = fixture();
  f.deps.upload = async () => { throw new Error('upload failed'); };
  await assert.rejects(submitOwnProgramApplication(f.input, f.deps, f.saved), /upload failed/);
  assert.deepEqual(f.calls.map(x => x.action), ['/api/students/me']);
});

test('registration failure never submits an application', async () => {
  const f = fixture();
  f.deps.register = async () => { throw new Error('registration failed'); };
  await assert.rejects(submitOwnProgramApplication(f.input, f.deps, f.saved), /registration failed/);
  assert(!f.calls.some(x => x.action === '/api/course-finder/apply'));
});

test('failed application retry reuses already registered files', async () => {
  const f = fixture(); const request = f.deps.request; let fail = true;
  f.deps.request = async <T>(path: string, options: RequestInit): Promise<T> => {
    if (path.endsWith('/apply') && fail) { fail = false; throw new Error('temporary application failure'); }
    return request<T>(path, options);
  };
  await assert.rejects(submitOwnProgramApplication(f.input, f.deps, f.saved), /temporary/);
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  assert.equal(f.calls.filter(x => x.action === 'upload').length, 1);
  assert.equal(f.calls.filter(x => x.action === 'register').length, 1);
  assert.deepEqual(f.calls.at(-1)!.body.uploadedDocumentIds, [123]);
});

test('replacing a file creates a new document, not stale cached evidence', async () => {
  const f = fixture(); await submitOwnProgramApplication(f.input, f.deps, f.saved);
  f.input.documents[0].file = new File(['replacement'], 'TEST-replacement.pdf', { type: 'application/pdf' });
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  assert.equal(f.calls.filter(x => x.action === 'upload').length, 2);
});

test('existing document library needs no fresh upload; API retains mandatory gates', async () => {
  const f = fixture(); f.input.documents = [];
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  assert.deepEqual(f.calls.map(x => x.action), ['/api/students/me', '/api/course-finder/apply']);
  assert.deepEqual(f.calls.at(-1)!.body.uploadedDocumentIds, []);
});

test('denied self-profile request cannot reach uploads or public intake', async () => {
  const f = fixture(); f.deps.request = async () => { throw new Error('403'); };
  await assert.rejects(submitOwnProgramApplication(f.input, f.deps, f.saved), /403/);
  assert.equal(f.calls.length, 0);
});

test('invalid self identity fails closed', async () => {
  const f = fixture(); f.deps.request = async <T>() => ({ id: null }) as T;
  await assert.rejects(submitOwnProgramApplication(f.input, f.deps, f.saved), /Invalid student profile/);
  assert.equal(f.calls.length, 0);
});

test('AI international phone is never prefixed a second time; notes are retained', async () => {
  const f = fixture();
  f.input.form.phone = '+905550000010';
  Object.assign(f.input.form, { notes: 'TEST note only' });
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  assert.equal(f.calls[0].body.phone, '+905550000010');
  assert.equal(f.calls.at(-1)!.body.notes, 'TEST note only');
});

test('shared intake receipts bind to the application without another upload', async()=>{
  const f=fixture();f.input.documents=[];
  await submitOwnProgramApplication({...f.input,uploadedDocumentIds:[31,32,31]},f.deps,f.saved);
  assert.deepEqual(f.calls.map(x=>x.action),['/api/students/me','/api/course-finder/apply']);
  assert.deepEqual(f.calls.at(-1)!.body.uploadedDocumentIds,[31,32]);
});

test('invalid shared receipt ids fail before profile writes',async()=>{
  const f=fixture();
  for(const ids of [[0],[-1],[1.5],Array(51).fill(1)])await assert.rejects(submitOwnProgramApplication({...f.input,uploadedDocumentIds:ids},f.deps,f.saved),/Invalid document receipts/);
  assert.equal(f.calls.length,0);
});


test('profile revision is the observed draft revision and updates only after successful save', async () => {
  const f = fixture();
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  assert.equal(f.calls[0].body.expectedProfileVersion, '2026-12-04T00:00:00.123456Z');
  assert.equal(f.input.profileVersion, '2026-12-04T00:00:01.123456Z');
});

test('an unloaded profile or conflict cannot upload or submit', async () => {
  const f = fixture();
  await assert.rejects(submitOwnProgramApplication({ ...f.input, profileVersion: undefined }, f.deps, f.saved), /Reload/);
  assert.equal(f.calls.length, 0);
  f.deps.request = async () => { throw new Error('409 profile changed'); };
  await assert.rejects(submitOwnProgramApplication(f.input, f.deps, f.saved), /409/);
  assert.equal(f.calls.length, 0);
});


test('response-loss retry keeps the exact application key/body without another profile write', async () => {
  const f = fixture(); const original = f.deps.request;
  const attempts: { key: string | null; body: string }[] = [];
  f.deps.request = async <T>(path: string, options: RequestInit): Promise<T> => {
    if (path.endsWith('/apply')) {
      attempts.push({ key: new Headers(options.headers).get('Idempotency-Key'), body: String(options.body) });
      if (attempts.length === 1) throw new Error('response lost after server commit');
    }
    return original<T>(path, options);
  };
  await assert.rejects(submitOwnProgramApplication({ ...f.input, applicationSessionKey: 'dialog-1' }, f.deps, f.saved), /response lost/);
  await submitOwnProgramApplication({ ...f.input, applicationSessionKey: 'dialog-1' }, f.deps, f.saved);
  assert.equal(attempts.length, 2);
  assert.match(attempts[0].key!, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(f.calls.filter(x => x.action === '/api/students/me').length, 1);
  assert.equal(f.calls.filter(x => x.action === 'upload').length, 1);
  assert.equal(f.calls.filter(x => x.action === 'register').length, 1);
});

test('a deliberately new dialog session creates a distinct command key', async () => {
  const f = fixture();
  await submitOwnProgramApplication({ ...f.input, applicationSessionKey: 'dialog-1' }, f.deps, f.saved);
  await submitOwnProgramApplication({ ...f.input, applicationSessionKey: 'dialog-2' }, f.deps, f.saved);
  const attempts = f.calls.filter(x => x.action.endsWith('/apply'));
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0].key, attempts[1].key);
});

test('editing the application command obtains a new key while keeping registered files', async () => {
  const f = fixture();
  await submitOwnProgramApplication(f.input, f.deps, f.saved);
  await submitOwnProgramApplication({ ...f.input, form: { ...f.input.form, notes: 'new intentional command' } }, f.deps, f.saved);
  const attempts = f.calls.filter(x => x.action.endsWith('/apply'));
  assert.notEqual(attempts[0].key, attempts[1].key);
  assert.equal(f.calls.filter(x => x.action === 'upload').length, 1);
  assert.equal(f.calls.filter(x => x.action === 'register').length, 1);
});
