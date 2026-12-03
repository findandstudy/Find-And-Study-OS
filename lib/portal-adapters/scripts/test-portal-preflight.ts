/**
 * Regression coverage for the browser-free portal preflight manifest.
 *
 * In particular, Altınbaş must stop before a worker row is created when the
 * applicant's explicit visa-support answer is unknown.  The answer is never
 * inferred from nationality or residence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePortalPreflight } from "../src/preflight.js";
import type { SubmitProfile } from "../src/types.js";

const baseProfile: SubmitProfile = {
  email: "student@example.test",
  passportNumber: "AB1234567",
  firstName: "Tester",
  lastName: "Student",
  dateOfBirth: "1999-01-01",
  gender: "male",
  fatherName: "Father",
  motherName: "Mother",
  nationality: "Afghanistan",
  address: "Kabul",
  addressCity: "Kabul",
  addressZip: "1000",
  phone: "+937001234567",
  level: "master",
  programName: "Master of Business Administration (English)",
  programId: "",
  universityName: "Altinbas University",
  schoolName: "Example University",
  gpa: 3,
  graduationYear: 2022,
  passportIssueDate: "2020-01-01",
  passportExpiryDate: "2030-01-01",
};

const files = {
  photo: "/tmp/photo.jpg",
  passport: "/tmp/passport.pdf",
  diploma: "/tmp/diploma.pdf",
  transcript: "/tmp/transcript.pdf",
};

test("Altınbaş preflight requires an explicit visa-support answer", () => {
  const result = evaluatePortalPreflight({
    adapterKey: "altinbas",
    profile: baseProfile,
    files,
  });
  assert.equal(result.ready, false);
  assert.ok(result.missingFields.includes("visaSupport"));
  assert.deepEqual(
    result.missingDocuments,
    [],
    "a missing profile answer must not be reported as a document gap",
  );
});
test("Altınbaş preflight accepts an explicit Yes/No answer", () => {
  for (const visaSupport of ["Yes", "No"]) {
    const result = evaluatePortalPreflight({
      adapterKey: "altinbas",
      profile: { ...baseProfile, visaSupport },
      files,
    });
    assert.equal(result.ready, true, `${visaSupport} should be accepted`);
    assert.deepEqual(result.missingFields, []);
    assert.deepEqual(result.incompatibleFields, []);
  }
});
