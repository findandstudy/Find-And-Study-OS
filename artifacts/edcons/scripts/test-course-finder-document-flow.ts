import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { SUPPORTED_LANGUAGES } from "@workspace/i18n";
import { applicationDocumentLabel } from "../src/lib/applicationDocumentLabel";
import { applicationStageTitle } from "../src/lib/pipelineStageLabel";

const courseFinderPath = new URL("../src/pages/staff/CourseFinder.tsx", import.meta.url);

test("stage titles use visible pipeline names and localized document names without leaking IDs", async () => {
  const custom = "stage_1700000000001";
  for (const lang of SUPPORTED_LANGUAGES) {
    const locale = JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${lang}.json`, import.meta.url), "utf8"));
    const t = (path: string) => {
      const [group, key] = path.split(".");
      return locale[group]?.[key] ?? path;
    };
    for (const kind of ["stage", "document", "student"] as const) {
      assert.equal(applicationStageTitle(t, custom, " Awaiting Payment ", kind), "Awaiting Payment");
      assert.equal(applicationStageTitle(t, custom, "Updated label", kind), "Updated label");
      for (const name of [null, " ", custom, "Stage 1700000000001", "apply.appDocLabel_" + custom]) {
        const fallback = applicationStageTitle(t, custom, name, kind);
        assert.ok(fallback && fallback !== "common.stage" && fallback !== "stageDocs.title");
        assert.equal(fallback, kind === "document" ? locale.stageDocs.title : locale.common.stage);
      }
    }
    assert.equal(applicationStageTitle(t, "app_fee_paid", "Fee paid", "document"), locale.apply.appDocLabel_app_fee_paid);
    assert.equal(applicationStageTitle(t, "app_fee_paid", "Fee paid"), "Fee paid");
    assert.equal(applicationStageTitle(t, "eligibility_review", "Review", "student"), locale.apply.appDocLabel_eligibility_review);
  }
});

test("new application uses translated library and upload titles across all portal languages", async () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const locale = JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${lang}.json`, import.meta.url), "utf8"));
    const t = (key: string) => {
      const [group, name] = key.split(".");
      return locale[group]?.[name] || key;
    };
    for (const type of ["diploma_certificate", "diploma_transcript", "passport", "photo", "cv", "other_certificates_documents", "bachelors_transcript_all_semesters", "hs_diploma"]) {
      const label = applicationDocumentLabel(t, type, "Untranslated catalogue name", `apply.docLabel_${type}`);
      assert.ok(label && !/^(apply\.|docTypes\.|programDocTypes\.|Untranslated)/.test(label), `${lang} · ${type} · ${label}`);
    }
    if (lang === "en" || lang === "tr") {
      assert.equal(applicationDocumentLabel(t, "diploma_transcript"), lang === "en" ? "Diploma Transcript" : "Diploma Transkripti");
      assert.equal(applicationDocumentLabel(t, "other", undefined, "docTypes.other_certificates_documents"), locale.docTypes.other_certificates_documents);
    }
  }
});

test("custom requirements use the catalogue display name or a readable title without exposing lookup keys", () => {
  const missing = (key: string) => key;
  assert.equal(applicationDocumentLabel(missing, "sample_evidence", "Proof of placement"), "Proof of placement");
  assert.equal(applicationDocumentLabel(missing, "sample_evidence", "apply.docLabel_sample_evidence"), "Sample Evidence");
  assert.equal(applicationDocumentLabel(missing, "custom-letter"), "Custom Letter");
});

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
