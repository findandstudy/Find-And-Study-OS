import test from "node:test";
import assert from "node:assert/strict";
import { workflowFixture } from "./visa-workflow-fixture";
import {
  registerVisaApplication,
  activateRegisteredVisaCase,
  visaHash,
} from "../src/lib/visaPreparation/workflow";
const now = "2026-11-29T12:00:00.000Z",
  admin = { id: 1, role: "admin", synthetic: false };
function fixture() {
  const f = workflowFixture();
  f.application.recordBinding = {
    applicationId: 6,
    studentId: 11,
    finalDocumentId: 3,
    finalDocumentHash: "a".repeat(64),
    confirmedAt: now,
    confirmedBy: 1,
  };
  return f;
}
test("confirmed registration survives waiting stage and only exact enabled stage opens one case", () => {
  const { state, catalog, application } = fixture();
  registerVisaApplication(state, { ...application, stageKey: "offer" }, admin);
  assert.equal(Object.keys(state.cases).length, 0);
  const service = { id: 8, role: "visa_lifecycle", synthetic: false };
  assert.throws(
    () =>
      activateRegisteredVisaCase(
        state,
        catalog,
        { ...application, stageKey: "offer" },
        service,
        now,
      ),
    /stage_not_enabled/,
  );
  const item = activateRegisteredVisaCase(
    state,
    catalog,
    application,
    service,
    now,
  );
  const hash = visaHash(state);
  assert.equal(
    activateRegisteredVisaCase(state, catalog, application, service, now).id,
    item.id,
  );
  assert.equal(visaHash(state), hash);
  assert.equal(item.receipts[0]?.actorId, 8);
  assert.equal(item.receipts[0]?.event, "stage_activation");
});
test("stage hooks cannot create unregistered cases or change entitlement, identities or route", () => {
  const { state, catalog, application } = fixture();
  assert.throws(
    () => activateRegisteredVisaCase(state, catalog, application, admin, now),
    /application_binding_changed/,
  );
  registerVisaApplication(state, application, admin);
  for (const patch of [
    { nationality: "FR" },
    { studentCode: "TEST-OTHER" },
    { finalAcceptanceVerified: false },
    { agentActorId: 980299 },
    {
      recordBinding: {
        ...application.recordBinding!,
        finalDocumentHash: "b".repeat(64),
      },
    },
  ])
    assert.throws(
      () =>
        activateRegisteredVisaCase(
          state,
          catalog,
          { ...application, ...patch },
          admin,
          now,
        ),
      /application_binding_changed/,
    );
});
test("registrations are administrator only, preserve immutable selection and reserve one application per student", () => {
  const { state, application } = fixture();
  assert.throws(
    () =>
      registerVisaApplication(state, application, {
        id: 9,
        role: "student",
        synthetic: true,
      }),
    /forbidden/,
  );
  assert.throws(
    () =>
      registerVisaApplication(
        state,
        { ...application, recordBinding: undefined },
        admin,
      ),
    /entitlement_missing/,
  );
  registerVisaApplication(state, application, admin);
  const hash = visaHash(state);
  registerVisaApplication(state, application, admin);
  assert.equal(visaHash(state), hash);
  assert.throws(
    () =>
      registerVisaApplication(
        state,
        { ...application, code: "TEST-OTHER" },
        admin,
      ),
    /one_active_application/,
  );
  assert.throws(
    () =>
      registerVisaApplication(
        state,
        { ...application, destination: "FR" },
        admin,
      ),
    /application_binding_changed/,
  );
});
test("registration obeys ten unique synthetic students including pending cases", () => {
  const { state, application } = fixture();
  for (let i = 0; i < 10; i++)
    registerVisaApplication(
      state,
      {
        ...application,
        code: `TEST-APP-${i}`,
        studentCode: `TEST-STUDENT-${i}`,
        studentActorId: 980100 + i,
        recordBinding: {
          ...application.recordBinding!,
          applicationId: i + 1,
          studentId: i + 1,
        },
      },
      admin,
    );
  assert.throws(
    () =>
      registerVisaApplication(
        state,
        { ...application, code: "TEST-APP-11", studentCode: "TEST-STUDENT-11" },
        admin,
      ),
    /cohort_limit/,
  );
});
