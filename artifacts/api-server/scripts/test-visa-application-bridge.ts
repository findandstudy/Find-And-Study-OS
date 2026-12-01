import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSyntheticApplication,
  readSyntheticApplication,
  bridgeApplication,
  finalDocumentDigest,
  validateApplicationBinding,
} from "../src/lib/visaPreparation/applicationBridge";
import {
  activateVisaCase,
  consentVisaCase,
  submitVisaCase,
  createVisaReport,
  attachVisaTestDocument,
  visaHash,
} from "../src/lib/visaPreparation/workflow";
import { workflowFixture } from "./visa-workflow-fixture";
import { VISA_TEST_NOTICE } from "@workspace/api-zod";
const row = {
  id: 6,
  studentId: 11,
  stage: "final_acceptance",
  country: "Turkey",
  institution: "Catalog University",
  program: "Catalog Program",
  name: "TEST Student",
  email: "test-student@example.invalid",
  notes: "TEST staging",
  agentId: null,
};
const now = "2026-11-29T12:00:00.000Z",
  admin = { id: 1, role: "admin", synthetic: false };
const document = {
  fileName: "TEST Student - final.pdf",
  mimeType: "application/pdf",
  fileData: Buffer.from("%PDF-1.7 TEST fixture").toString("base64"),
  validUntil: new Date("2027-01-01"),
};

test("bound dossier identity survives mutable agencies without relaxing activation or final evidence", async () => {
  const { catalog, state, app } = application();
  const item = activateVisaCase(state, catalog, app, admin, now, true);
  item.application.recordBinding!.agentId = 9;
  const before = visaHash(item);
  const client = (current: any, final = document) => ({ query: async (sql: string) => ({
    rows: sql.includes("FROM applications") ? [current] : sql.includes("FROM agents") ? [] : [final],
    rowCount: sql.includes("FROM agents") ? 0 : 1,
  }) }) as any;
  for (const agentId of [9, null, 10]) {
    const changed = { ...row, agentId };
    await assert.doesNotReject(validateApplicationBinding(client(changed), item, "2026-11-29"));
    if (agentId !== null)
      await assert.rejects(readSyntheticApplication(client(changed), row.id), /synthetic_application_required/);
  }
  for (const patch of [{ studentId: 99 }, { institution: "Other University" }, { program: "Other Program" }])
    await assert.rejects(validateApplicationBinding(client({ ...row, ...patch }), item, "2026-11-29"), /application_binding_changed/);
  await assert.rejects(validateApplicationBinding(client(row, { ...document, fileData: Buffer.from("%PDF-1.7 changed").toString("base64") }), item, "2026-11-29"), /application_binding_changed/);
  assert.equal(visaHash(item), before);
});
function application() {
  const { catalog, state, application } = workflowFixture();
  return {
    catalog,
    state,
    app: bridgeApplication(row, application, {
      applicationId: 6,
      studentId: 11,
      finalDocumentId: 7,
      finalDocumentHash: finalDocumentDigest(document, "2026-11-29"),
      confirmedBy: 1,
      confirmedAt: now,
    }),
  };
}
test("only explicitly synthetic student records qualify; live and agency rows fail closed", () => {
  assert.doesNotThrow(() => assertSyntheticApplication(row));
  for (const patch of [
    { name: "Real Student" },
    { email: "real@example.com" },
    { notes: null },
    { agentId: 1 },
  ])
    assert.throws(
      () => assertSyntheticApplication({ ...row, ...patch }),
      /synthetic_application_required/,
    );
});
test("final acceptance proof is a current PDF owned by this application, bound to content and validity", () => {
  const hash = finalDocumentDigest(document, "2026-11-29");
  assert.equal(hash.length, 64);
  assert.notEqual(
    finalDocumentDigest(
      {
        ...document,
        fileData: Buffer.from("%PDF-1.7 changed").toString("base64"),
      },
      "2026-11-29",
    ),
    hash,
  );
  for (const patch of [
    { fileName: "real.pdf" },
    { fileData: null },
    { mimeType: "image/png" },
    { fileData: "PHNjcmlwdD4=" },
    { validUntil: new Date("2020-01-01") },
  ])
    assert.throws(
      () => finalDocumentDigest({ ...document, ...patch }, "2026-11-29"),
      /final_document_required/,
    );
});
test("normal application identity survives case, consent, report and repeated activation", () => {
  const { catalog, state, app } = application();
  const item = activateVisaCase(state, catalog, app, admin, now, true);
  assert.equal(item.application.recordBinding?.applicationId, 6);
  assert.equal(item.application.code, "TEST-APPLICATION-6");
  assert.equal(
    activateVisaCase(state, catalog, app, admin, now, true).id,
    item.id,
  );
  assert.equal(Object.keys(state.cases).length, 1);
  assert.equal(Object.keys(state.invitations).length, 0);
  const student = {
    id: app.studentActorId,
    role: "student",
    synthetic: true,
    recordAccess: {
      applicationId: 6,
      studentId: 11,
      student: true,
      agency: false,
    },
  };
  assert.throws(
    () => createVisaReport(catalog, item, admin, "preliminary", now),
    /student_submission_required/,
  );
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  const preliminary = createVisaReport(
    catalog,
    item,
    admin,
    "preliminary",
    now,
  );
  assert.equal(preliminary.assessment.complete, false);
  assert.throws(
    () => createVisaReport(catalog, item, admin, "completed", now),
    /critical_incomplete/,
  );
  attachVisaTestDocument(
    catalog,
    item,
    student,
    "TEST-IDENTITY",
    "verified",
    "existing",
    now,
  );
  submitVisaCase(catalog, item, student, now);
  const report = createVisaReport(catalog, item, admin, "completed", now);
  assert.equal(report.assessment.total, 95);
  assert.equal(report.applicationCode, "TEST-APPLICATION-6");
});
test("unapproved route never yields an assessment for a linked application", () => {
  const { catalog, state, app } = application();
  catalog.routes["TEST-EDUCATION"]!.activeVersion = null;
  const item = activateVisaCase(state, catalog, app, admin, now, true);
  assert.equal(item.routeCode, "");
  assert.throws(
    () =>
      consentVisaCase(
        catalog,
        item,
        {
          id: app.studentActorId,
          role: "student",
          synthetic: true,
          recordAccess: {
            applicationId: 6,
            studentId: 11,
            student: true,
            agency: false,
          },
        },
        VISA_TEST_NOTICE,
        now,
      ),
    /unapproved/,
  );
});
test("deleted or changed final acceptance and identity fail revalidation; later stages retain access", async () => {
  const { catalog, state, app } = application();
  const item = activateVisaCase(state, catalog, app, admin, now, true);
  const client = (r: any, d: any) =>
    ({
      query: async (sql: string) => ({
        rows: sql.includes("FROM applications") ? [r] : d ? [d] : [],
      }),
    }) as any;
  await validateApplicationBinding(client(row, document), item, "2026-11-29");
  await validateApplicationBinding(
    client({ ...row, stage: "enrolled" }, document),
    item,
    "2026-11-29",
  );
  for (const changed of [
    { ...row, studentId: 12 },
    { ...row, institution: "Changed" },
  ])
    await assert.rejects(
      () =>
        validateApplicationBinding(
          client(changed, document),
          item,
          "2026-11-29",
        ),
      /application_binding_changed/,
    );
  await assert.rejects(
    () => validateApplicationBinding(client(row, null), item, "2026-11-29"),
    /final_document_required/,
  );
});
