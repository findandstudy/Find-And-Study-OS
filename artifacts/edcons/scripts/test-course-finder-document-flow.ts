import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

const courseFinderPath = new URL("../src/pages/staff/CourseFinder.tsx", import.meta.url);

test("signed-in students enter documents directly and cannot enter new-student registration", async () => {
  const source = await readFile(courseFinderPath, "utf8");
  assert.match(source, /const step = isStudentUser \? "documents" : requestedStep/);
  assert.match(source, /async function handleCreateAndContinue\(\) \{\s*if \(isStudentUser\) return;/);
  assert.match(source, /selectedStudent\.id !== selfStudentProfile\?\.id/);
  assert.match(source, /isStudentUser \? handleClose\(\) : setStep\("select"\)/);
});

test("course finder persists selected documents before application validation", async () => {
  const source = await readFile(courseFinderPath, "utf8");
  const submitStart = source.indexOf("async function handleSubmit()");
  const saveIndex = source.indexOf("await saveDocumentsForStudent(", submitStart);
  const applyIndex = source.indexOf("/api/course-finder/apply", submitStart);

  assert.ok(submitStart > 0);
  assert.ok(saveIndex > submitStart, "selected files must be persisted during submit");
  assert.ok(applyIndex > saveIndex, "files must be persisted before the apply API call");
  assert.match(source, /uploadedDocumentIds: \[\.\.\.uploadedDocumentIds\]\.sort/);
  assert.match(source, /"Idempotency-Key": applicationCommand\.current\.key/);
  assert.match(source, /savedApplicationUploads\.current\.get\(cacheKey\)/);
  assert.match(source, /submittingApplication\.current/);
  assert.match(source, /submittedDocumentCount/);
  assert.doesNotMatch(source, /\bdocCount\b/);
  assert.doesNotMatch(source, /\{uploadedCount\}/);
  assert.doesNotMatch(source, /saveDocumentsForApplication/);
});

test("course finder progress counts only satisfied mandatory slots", async () => {
  const source = await readFile(courseFinderPath, "utf8");

  assert.match(source, /const satisfiedRequiredCount = requiredDocKeys\.length - missingRequiredCount/);
  assert.match(
    source,
    /uploadedCount", \{ n: satisfiedRequiredCount, total: requiredDocKeys\.length \}/,
  );
  assert.match(source, /String\(d\.status \|\| ""\)\.toLowerCase\(\) !== "rejected"/);
});

test("student course finder resolves the student profile id before document access", async () => {
  const source = await readFile(courseFinderPath, "utf8");
  assert.match(source, /course-finder-self-student/);
  assert.match(source, /api\/students\/me/);
  assert.match(source, /id: selfStudentProfile\.id/);
  assert.doesNotMatch(source, /id: currentUser\.id,[\s\S]{0,160}setSelectedStudent/);
});

test("course finder safely formats missing or invalid catalog currency", async () => {
  const source = await readFile(courseFinderPath, "utf8");
  assert.match(source, /import \{ formatCourseFinderCurrency, normalizeCourseFinderCurrency \} from "@\/lib\/courseFinderCurrency"/);
  assert.match(source, /return formatCourseFinderCurrency\(amount, currency\)/);
  assert.doesNotMatch(source, /new Intl\.NumberFormat\("en-US", \{ style: "currency", currency,/);
});

test("all authenticated student document entry points share consent review without the public AI endpoint", async () => {
  const application = await readFile(new URL("../src/pages/public/PublicProgramApplicationDialog.tsx", import.meta.url), "utf8");
  const account = await readFile(new URL("../src/pages/student/Account.tsx", import.meta.url), "utf8");
  const finder = await readFile(courseFinderPath,"utf8");
  for(const source of [application,account,finder]) assert.match(source, /<StudentDocumentIntake/);
  assert.match(application,/async function analyzeDocuments\(\) \{\s*if\(isLoggedInStudent\)return;/);
  assert.match(application,/!isLoggedInStudent && newUploadsCount > 0/);
  assert.match(application,/studentIntakeRevision/);
});

test("registered shared-intake receipts stay bound to the selected application without re-upload", async()=>{
  const source=await readFile(courseFinderPath,"utf8");
  assert.match(source,/new Set\(\[\.\.\.intakeDocumentIds,\.\.\.legacyDocumentIds\]\)/);
  const application=await readFile(new URL("../src/pages/public/PublicProgramApplicationDialog.tsx",import.meta.url),"utf8");
  assert.match(application,/\.\.\.studentIntakeDocumentIds/);
  assert.match(application,/onSaved=\{ids=>/);
});
