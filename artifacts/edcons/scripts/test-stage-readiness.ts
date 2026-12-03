import test from "node:test";
import assert from "node:assert/strict";
import { classifyStageReadiness } from "../src/lib/stageReadiness";

test("open missing request stays missing until it is fulfilled", () => {
  assert.equal(classifyStageReadiness({ missingRequestCount: 2, respondedRequestCount: 1, studentDocumentCount: 3, studentPendingDocumentCount: 0 }), "missing");
  assert.equal(classifyStageReadiness({ missingRequestCount: 1, respondedRequestCount: 1, studentDocumentCount: 3, studentPendingDocumentCount: 3 }), "missing");
});

test("uploaded pending documents are not shown as missing", () => {
  assert.equal(classifyStageReadiness({ missingRequestCount: 0, respondedRequestCount: 0, studentDocumentCount: 7, studentPendingDocumentCount: 7 }), "pending_review");
});

test("a student with no documents gets a clear documents-required status", () => {
  assert.equal(classifyStageReadiness({ missingRequestCount: 0, respondedRequestCount: 0, studentDocumentCount: 0, studentPendingDocumentCount: 0 }), "documents_required");
});

test("existing reviewed documents fall back to review required", () => {
  assert.equal(classifyStageReadiness({ missingRequestCount: 0, respondedRequestCount: 0, studentDocumentCount: 4, studentPendingDocumentCount: 0 }), "review_required");
});
