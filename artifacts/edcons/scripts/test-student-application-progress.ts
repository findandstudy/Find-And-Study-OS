import { test } from "node:test";
import assert from "node:assert/strict";
import {
  studentProgressPosition,
  studentProgressSteps,
} from "../src/lib/studentApplicationProgress";

test("final acceptance retains all milestones and leaves visa/enrolment ahead", () => {
  assert.equal(studentProgressSteps.length, 7);
  const { index, negative } = studentProgressPosition("final_acceptance");
  assert.equal(index, 4);
  assert.equal(negative, false);
  assert.deepEqual(
    studentProgressSteps.slice(index! + 1).map((s) => s.key),
    ["visa", "enrolled"],
  );
});
test("payment, offer and enrolment remain separate milestones", () => {
  assert.equal(studentProgressPosition("deposit_paid").index, 3);
  assert.equal(studentProgressPosition("offer_received").index, 2);
  assert.equal(studentProgressPosition("enrolled").index, 6);
});
test("custom stages cannot inherit a guessed or prototype position", () => {
  for (const stage of ["custom_review", "constructor", "toString", "__proto__"])
    assert.equal(studentProgressPosition(stage).index, null);
});
test("visa rejection is flagged without advancing to enrolment", () => {
  assert.deepEqual(studentProgressPosition("visa_reject"), {
    index: 5,
    negative: true,
  });
  assert.deepEqual(studentProgressPosition("rejected"), {
    index: null,
    negative: true,
  });
});
