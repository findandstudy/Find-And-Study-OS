import assert from "node:assert/strict";
import test from "node:test";
import { studentDocumentCards } from "../src/lib/studentDocumentCards";

test("dashboard hides exact profile mirrors but preserves source records and distinct application evidence", () => {
  const profile = { id: 48, studentId: 12, applicationId: null, type: "passport", status: "pending", fileData: "TEST synthetic bytes" };
  const application = { ...profile, id: 47, applicationId: 8 };
  const records = [profile, application, { ...application, id: 49, applicationId: 9 }];
  const frozen = JSON.stringify(records);
  assert.deepEqual(studentDocumentCards(records).map(row => row.id), [47, 49]);
  assert.equal(JSON.stringify(records), frozen);
  for (const patch of [{studentId:13},{type:"transcript"},{status:"rejected"},{fileData:"different bytes"},{fileData:null}]) {
    assert.equal(studentDocumentCards([{...profile,...patch}, application]).length, 2);
  }
  assert.equal(studentDocumentCards([{...profile,fileData:null,fileKey:"TEST/object"},{...application,fileData:null,fileKey:"TEST/object"}]).length, 1);
  assert.equal(studentDocumentCards([profile]).length, 1);
});
