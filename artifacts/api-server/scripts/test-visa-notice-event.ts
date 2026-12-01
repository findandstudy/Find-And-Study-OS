import { test } from "node:test";
import assert from "node:assert/strict";
import type { VisaCase } from "@workspace/api-zod";
import { visaNoticeEvent } from "../src/lib/notifications/visaNoticeEvent";
const item = {
  id: "test",
  active: true,
  application: { recordBinding: { applicationId: 10 } },
  reports: [],
  documents: [],
} as unknown as VisaCase;
test("bound case lifecycle emits actionable events without read/save duplicates", () => {
  assert.equal(visaNoticeEvent(undefined, item), "visa.case_started");
  assert.equal(visaNoticeEvent(item, structuredClone(item)), null);
  assert.equal(
    visaNoticeEvent(item, {
      ...item,
      submission: { actorId: 4, recordedAt: "2026-12-01", inputHash: "test" },
    }),
    "visa.submitted",
  );
  assert.equal(
    visaNoticeEvent(item, {
      ...item,
      consent: { actorId: 4, recordedAt: "2026-12-01" } as any,
    }),
    "visa.consent_changed",
  );
  assert.equal(
    visaNoticeEvent(item, { ...item, documents: [{ hash: "new" } as any] }),
    "visa.review_required",
  );
  assert.equal(
    visaNoticeEvent(item, {
      ...item,
      evaluations: [{ id: "eval", status: "completed" } as any],
    }),
    "visa.documents_reviewed",
  );
  const reported = { ...item, reports: [{ id: "report" } as any] };
  assert.equal(visaNoticeEvent(item, reported), "visa.report_ready");
  assert.equal(
    visaNoticeEvent(reported, {
      ...reported,
      reports: [{ id: "report", branding: { label: "updated" } } as any],
    }),
    null,
  );
  assert.equal(
    visaNoticeEvent(undefined, {
      ...item,
      application: { ...item.application, recordBinding: undefined },
    }),
    null,
  );
});
