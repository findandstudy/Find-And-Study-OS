import { test } from "node:test";
import assert from "node:assert/strict";
import { workflowFixture } from "./visa-workflow-fixture";
import {
  VISA_TEST_NOTICE,
  VISA_TEST_SCORE_POLICY,
  VISA_SCORE_COLORS,
  VISA_REPORT_TOPICS,
} from "@workspace/api-zod";
import {
  activateVisaCase,
  attachVisaTestDocument,
  consentVisaCase,
  submitVisaCase,
  assessVisaCase,
  createVisaReport,
  visaHash,
} from "../src/lib/visaPreparation/workflow";
import { visaReportHtml } from "../src/lib/visaPreparation/reportPdf";
const now = "2026-11-29T12:00:00.000Z",
  admin = { id: 1, role: "admin", synthetic: false };
function scoreFixture(
  states: Array<"verified" | "expired" | "unreadable" | null>,
) {
  const f = workflowFixture(),
    route = f.catalog.routes["TEST-EDUCATION"].versions[0].data;
  route.requirements = states.map((_, i) => ({
    topic: VISA_REPORT_TOPICS[i % 4],
    code: "TEST-SCORE-" + i,
    name: "TEST score " + i,
    requirement: "required",
    condition: "",
    sourceCode: "TEST-SOURCE",
  }));
  const item = activateVisaCase(f.state, f.catalog, f.application, admin, now);
  const student = {
    id: item.application.studentActorId,
    role: "student",
    synthetic: true,
  };
  states.forEach((state, i) => {
    if (state)
      attachVisaTestDocument(
        f.catalog,
        item,
        student,
        "TEST-SCORE-" + i,
        state,
        "existing",
        now,
      );
  });
  consentVisaCase(f.catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(f.catalog, item, student, now);
  return {
    ...f,
    item,
    student,
    assessment: assessVisaCase(f.catalog, item, now),
  };
}
test("every complete section is 95 and overall is its exact arithmetic mean", () => {
  const { assessment } = scoreFixture([
    "verified",
    "verified",
    "verified",
    "verified",
  ]);
  assert.equal(assessment.policy, VISA_TEST_SCORE_POLICY);
  assert.deepEqual(Object.values(assessment.areas), [95, 95, 95, 95]);
  assert.equal(assessment.total, 95);
});
test("mixed evidence is scaled before rounding and the displayed mean keeps quarter points", () => {
  const { assessment } = scoreFixture([
    "verified",
    "expired",
    "unreadable",
    null,
  ]);
  assert.deepEqual(assessment.areas, {
    completeness: 71,
    currency: 24,
    consistency: 24,
    requirements: 24,
  });
  assert.deepEqual(assessment.topics!.map(topic => topic.score), [95, 24, 0, 0]);
  assert.equal(assessment.total, 29.75);
  assert.equal(
    assessment.total,
    assessment.topics!.reduce((sum, topic) => sum + topic.score, 0) / 4,
  );
  assert.equal(assessment.complete, false);
  const thirds = scoreFixture(["verified", "expired", null]).assessment;
  assert.deepEqual(Object.values(thirds.areas), [63, 32, 32, 32]);
  assert.equal(thirds.total, 39.75);
});
test("missing evidence stays zero and no section can exceed 95", () => {
  const { assessment } = scoreFixture([null, null, null]);
  assert.deepEqual(Object.values(assessment.areas), [0, 0, 0, 0]);
  assert.equal(assessment.total, 0);
  assert.equal(assessment.complete, false);
});
test("new reports do not rescale historical reports and remain idempotent", () => {
  const { catalog, item, student } = scoreFixture(["verified"]);
  const report = createVisaReport(catalog, item, student, "completed", now);
  const old = { ...structuredClone(report), presentationVersion: 7 as const };
  old.assessment.policy = "TEST-SCORE-2-CAP95";
  delete old.assessment.topics;
  old.assessment.areas = {
    completeness: 100,
    currency: 100,
    consistency: 100,
    requirements: 100,
  };
  const { snapshotHash, ...snapshot } = old;
  old.snapshotHash = visaHash(snapshot);
  item.reports = [old];
  const oldHash = visaHash(old);
  const current = createVisaReport(catalog, item, student, "completed", now);
  assert.equal(current.version, 2);
  assert.equal(current.presentationVersion, 11);
  assert.equal(current.assessment.total, 95);
  assert.equal(
    createVisaReport(catalog, item, student, "completed", now).id,
    current.id,
  );
  assert.equal(visaHash(old), oldHash);
  const legacy = visaReportHtml(old, "en");
  assert.match(legacy, /<strong>100<small>\/100/);
  assert.doesNotMatch(legacy, /Each section is scored/);
  const html = visaReportHtml(current, "en");
  assert.match(html, /class="metric-score">95<small>\/100/);
  assert.match(html, /divided by 4/);
});

test("new score presentation rejects inconsistent averages and preserves the five color roles", () => {
  const { catalog, item, student } = scoreFixture(["verified"]);
  const report = createVisaReport(catalog, item, student, "completed", now);
  const html = visaReportHtml(report, "en");
  for (const color of Object.values(VISA_SCORE_COLORS))
    assert.ok(html.includes(color));
  for (const invalid of [96, -1, NaN]) {
    const bad = structuredClone(report);
    bad.assessment.topics![0]!.score = invalid;
    const { snapshotHash, ...snapshot } = bad;
    bad.snapshotHash = visaHash(snapshot);
    assert.throws(() => visaReportHtml(bad, "en"), /report_integrity/);
  }
  const bad = structuredClone(report);
  bad.assessment.total = 94;
  const { snapshotHash, ...snapshot } = bad;
  bad.snapshotHash = visaHash(snapshot);
  assert.throws(() => visaReportHtml(bad, "en"), /report_integrity/);
});
