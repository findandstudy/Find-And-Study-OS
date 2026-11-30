import assert from "node:assert/strict";
import { test } from "node:test";
import {
  visaPortalView,
  type PortalVisaCase,
} from "../src/components/visa-preparation/visaPortalView";
import type { VisaBridgeResponse } from "../src/components/visa-preparation/VisaApplicationBridge";

const check = {
  code: "TEST-DOC",
  name: "TEST document",
  requirement: "required",
  state: "verified",
  sourceCode: "TEST-SOURCE",
  critical: true,
} as const;
function fixture() {
  return {
    application: { recordBinding: { applicationId: 6 } },
    documents: [
      {
        requirementCode: "TEST-DOC",
        version: 1,
        sourceDocumentId: 7,
        deleted: false,
      },
    ],
    checklist: [check],
    reports: [
      {
        id: "TEST-old",
        version: 1,
        createdAt: "2026-11-29",
        assessment: { checks: [check] },
      },
      {
        id: "TEST-new",
        version: 10,
        createdAt: "2026-11-30",
        assessment: { checks: [check] },
      },
    ],
  } as unknown as PortalVisaCase;
}
const bridge = {
  applicationId: 6,
  existingDocuments: [{ id: 7 }],
} as VisaBridgeResponse;

test("reports sort newest version first without changing historical arrays", () => {
  const item = fixture(),
    before = JSON.stringify(item.reports),
    view = visaPortalView(item, bridge);
  assert.equal(view.latest?.version, 10);
  assert.deepEqual(
    view.reports.map((r) => r.version),
    [10, 1],
  );
  assert.equal(JSON.stringify(item.reports), before);
});
test("provided documents and verified documents are distinct when sources expire", () => {
  const item = fixture();
  item.checklist = [];
  item.sourceBlocked = true;
  const view = visaPortalView(item, bridge);
  assert.equal(view.historical, true);
  assert.equal(view.rows.length, 1);
  assert.equal(view.provided, 1);
  assert.equal(view.rows[0].verified, false);
  assert.equal(view.latest?.assessment.checks[0].state, "verified");
});
test("deleted or unavailable source document cannot retain a provided tick", () => {
  const item = fixture();
  item.documents.push({ ...item.documents[0], version: 2, deleted: true });
  assert.equal(visaPortalView(item, bridge).provided, 0);
  assert.equal(visaPortalView(item, bridge).missing, 1);
  assert.equal(
    visaPortalView(fixture(), { ...bridge, existingDocuments: [] }).provided,
    0,
  );
  assert.equal(
    visaPortalView(fixture(), { ...bridge, applicationId: 99 }).provided,
    0,
  );
});
test("optional and not-applicable requirements do not become mandatory missing files", () => {
  const item = fixture();
  item.documents = [];
  item.checklist = [
    { ...check, requirement: "optional", state: "optional" },
    {
      ...check,
      code: "TEST-CONDITIONAL",
      requirement: "conditional",
      state: "not_applicable",
    },
  ];
  assert.equal(visaPortalView(item, bridge).missing, 0);
  item.assessmentBlocked = true;
  assert.equal(visaPortalView(item, bridge).missing, 1);
});
test("no catalog checklist or report cannot fabricate a preparation checklist", () => {
  const item = fixture();
  item.checklist = [];
  item.reports = [];
  item.sourceBlocked = true;
  const view = visaPortalView(item, bridge);
  assert.equal(view.historical, false);
  assert.equal(view.rows.length, 0);
  assert.equal(view.latest, undefined);
});

test("provided evidence is separate from completed current assessment", () => {
  const item = fixture();
  assert.equal(visaPortalView(item, bridge).provided, 1);
  assert.equal(visaPortalView(item, bridge).rows[0].verified, false);
  item.evaluationComplete = true;
  assert.equal(visaPortalView(item, bridge).rows[0].verified, true);
  item.assessmentBlocked = true;
  assert.equal(visaPortalView(item, bridge).rows[0].verified, false);
});

test("expired, conflicting and unreadable provided files still require replacement", () => {
  for (const state of ["expired", "conflicting", "unreadable"] as const) {
    const item = fixture();
    item.checklist = [{ ...check, state }];
    const view = visaPortalView(item, bridge);
    assert.equal(view.provided, 1);
    assert.equal(view.missing, 1);
    assert.equal(view.rows[0].needsFile, true);
    assert.equal(view.rows[0].verified, false);
  }
});

test("a provided conditional file stays in the file count even when no longer required", () => {
  const item = fixture();
  item.checklist = [
    { ...check, requirement: "conditional", state: "not_applicable" },
  ];
  const view = visaPortalView(item, bridge);
  assert.equal(view.provided, 1);
  assert.equal(view.missing, 0);
  assert.equal(view.rows[0].notApplicable, true);
});


test("completion uses current verified evidence, never an older completed report",()=>{
 const item=fixture(); item.evaluationComplete=true;
 assert.equal(visaPortalView(item,bridge).canComplete,true);
 for(const patch of [{evaluationComplete:false},{sourceBlocked:true},{assessmentBlocked:true},{checklist:[]}])assert.equal(visaPortalView({...item,...patch},bridge).canComplete,false);
 item.checklist=[{...check,requirement:"conditional",state:"unresolved"}] as PortalVisaCase["checklist"];
 assert.equal(visaPortalView(item,bridge).rows[0]!.conditionUnresolved,true);
 assert.equal(visaPortalView(item,bridge).canComplete,false);
  item.checklist=[{...check,requirement:"conditional",state:"not_applicable"}] as PortalVisaCase["checklist"];
  assert.equal(visaPortalView(item,bridge).canComplete,false);
});
