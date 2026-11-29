import {
  saveVisaDraft,
  publishVisaRecord,
} from "../src/lib/visaPreparation/catalog";
import test from "node:test";
import assert from "node:assert/strict";
import { VISA_TEST_NOTICE, type VisaWorkflowActor } from "@workspace/api-zod";
import {
  activateVisaCase,
  assessVisaCase,
  attachVisaTestDocument,
  consentVisaCase,
  withdrawVisaConsent,
  createVisaReport,
  currentVisaRules,
  revokeVisaCase,
  setVisaStageRules,
  submitVisaCase,
  visaCaseAccess,
  visaHash,
  visaReportCurrent,
} from "../src/lib/visaPreparation/workflow";
import {
  visaInvitationDecision,
  recordVisaMockDelivery,
} from "../src/lib/visaPreparation/mockDelivery";
import {
  visaHelpPayload,
  parseVisaExplanation,
} from "../src/lib/visaPreparation/explainer";
import { AiContentService } from "../src/lib/aiService";

const now = "2026-11-29T12:00:00.000Z";
const admin: VisaWorkflowActor = {
  id: 980001,
  role: "admin",
  synthetic: false,
};
const student: VisaWorkflowActor = {
  id: 980101,
  role: "student",
  synthetic: true,
};
const agent: VisaWorkflowActor = { id: 980201, role: "agent", synthetic: true };
import { workflowFixture } from "./visa-workflow-fixture";

test("activation is stage AND accepted evidence; final acceptance does not ask for duplicate deposit", () => {
  const { state, catalog, application } = workflowFixture();
  assert.throws(
    () =>
      activateVisaCase(
        state,
        catalog,
        { ...application, stageKey: "unknown" },
        admin,
        now,
      ),
    /stage_not_enabled/,
  );
  assert.throws(
    () =>
      activateVisaCase(
        state,
        catalog,
        { ...application, finalAcceptanceVerified: false },
        admin,
        now,
      ),
    /entitlement_missing/,
  );
  const item = activateVisaCase(state, catalog, application, admin, now);
  assert.ok(item);
  assert.equal(Object.values(state.invitations).length, 2);
  activateVisaCase(state, catalog, application, admin, now);
  assert.equal(Object.values(state.cases).length, 1);
  assert.equal(Object.values(state.invitations).length, 2);
  activateVisaCase(
    state,
    catalog,
    { ...application, stageKey: "visa_ready" },
    admin,
    now,
  );
  assert.equal(Object.values(state.cases).length, 1);
});
test("only synthetic identities enter and one student has one active selected application", () => {
  const { state, catalog, application } = workflowFixture();
  for (const patch of [{ code: "REAL-1" }, { name: "Person name" }])
    assert.throws(() =>
      activateVisaCase(
        state,
        catalog,
        { ...application, ...patch },
        admin,
        now,
      ),
    );
  activateVisaCase(state, catalog, application, admin, now);
  assert.throws(
    () =>
      activateVisaCase(
        state,
        catalog,
        { ...application, code: "TEST-APP-2" },
        admin,
        now,
      ),
    /one_active_application/,
  );
  assert.throws(
    () =>
      activateVisaCase(
        state,
        catalog,
        { ...application, program: "TEST Different" },
        admin,
        now,
      ),
    /selection_changed/,
  );
});
test("source pins, same-day observations and published instructions are mandatory", () => {
  const { state, catalog, application } = workflowFixture();
  const item = activateVisaCase(state, catalog, application, admin, now);
  assert.throws(
    () => currentVisaRules(catalog, item, "2026-11-30"),
    /source_observation_due/,
  );
  catalog.sources["TEST-SOURCE"]!.versions[0]!.data.conflict = true;
  assert.throws(
    () => currentVisaRules(catalog, item, "2026-11-29"),
    /invalid_source/,
  );
  catalog.sources["TEST-SOURCE"]!.versions[0]!.data.conflict = false;
  catalog.instructions["TEST-INSTRUCTIONS"]!.activeVersion = null;
  assert.throws(
    () => currentVisaRules(catalog, item, "2026-11-29"),
    /instructions_unapproved/,
  );
});
test("agency routing, permission and suppression gates never enqueue a real channel operation", () => {
  const { state, catalog, application } = workflowFixture();
  application.agentActorId = agent.id;
  application.contacts.agent.whatsapp.suppressed = true;
  activateVisaCase(state, catalog, application, admin, now);
  const invites = Object.values(state.invitations);
  assert.equal(invites.length, 1);
  assert.equal(invites[0]!.recipient, "agent");
  assert.equal(invites[0]!.channel, "email");
  assert.equal(invites[0]!.status, "recorded");
  assert.ok(!JSON.stringify(invites).includes("@"));
  assert.ok(!JSON.stringify(invites).includes("TEST identity"));
});
test("consent and submission belong only to the synthetic student and precede evaluation", () => {
  const { state, catalog, application } = workflowFixture();
  application.agentActorId = agent.id;
  const item = activateVisaCase(state, catalog, application, admin, now);
  for (const who of [
    admin,
    agent,
    { ...student, id: 980102 },
    { ...student, synthetic: false },
  ])
    assert.throws(
      () => consentVisaCase(catalog, item, who, VISA_TEST_NOTICE, now),
      /forbidden/,
    );
  assert.throws(
    () => assessVisaCase(catalog, item, now),
    /student_submission_required/,
  );
  assert.throws(
    () => submitVisaCase(catalog, item, student, now),
    /consent_required/,
  );
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  assert.equal(assessVisaCase(catalog, item, now).complete, false);
});
test("existing evidence is reused and every changed document invalidates the submitted input", () => {
  const { state, catalog, application } = workflowFixture();
  const item = activateVisaCase(state, catalog, application, admin, now);
  attachVisaTestDocument(
    catalog,
    item,
    student,
    "TEST-IDENTITY",
    "verified",
    "existing",
    now,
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
  assert.equal(item.documents.length, 1);
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  const first = assessVisaCase(catalog, item, now);
  assert.equal(first.complete, true);
  assert.equal(first.total, 95);
  assert.deepEqual(first, assessVisaCase(catalog, item, now));
  attachVisaTestDocument(
    catalog,
    item,
    student,
    "TEST-IDENTITY",
    "expired",
    "new",
    now,
  );
  assert.equal(item.documents.length, 2);
  assert.throws(
    () => assessVisaCase(catalog, item, now),
    /student_submission_required/,
  );
});
test("unknown/conditional/critical checks cannot be hidden by a high score or a student declaration", () => {
  const { state, catalog, application } = workflowFixture();
  const route = catalog.routes["TEST-EDUCATION"]!.versions[0]!.data;
  route.requirements.push({
    code: "TEST-CONDITIONAL",
    name: "TEST condition",
    requirement: "conditional",
    condition: "TEST rule requires exact evidence",
    sourceCode: "TEST-SOURCE",
  });
  const item = activateVisaCase(state, catalog, application, admin, now);
  attachVisaTestDocument(
    catalog,
    item,
    student,
    "TEST-IDENTITY",
    "verified",
    "existing",
    now,
  );
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  assert.equal(
    assessVisaCase(catalog, item, now).checks.at(-1)!.state,
    "unresolved",
  );
  assert.throws(
    () => createVisaReport(catalog, item, student, "completed", now),
    /critical_incomplete/,
  );
});
test("preliminary/final reports are idempotent immutable snapshots and revoked access denies downloads", () => {
  const { state, catalog, application } = workflowFixture();
  const item = activateVisaCase(state, catalog, application, admin, now);
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  const preliminary = createVisaReport(
    catalog,
    item,
    student,
    "preliminary",
    now,
  );
  assert.equal(preliminary.kind, "preliminary");
  assert.equal(item.reports.length, 1);
  assert.equal(
    createVisaReport(catalog, item, student, "preliminary", now).id,
    preliminary.id,
  );
  const frozen = visaHash(preliminary);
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
  const final = createVisaReport(catalog, item, student, "completed", now);
  assert.equal(final.version, 2);
  assert.equal(visaHash(preliminary), frozen);
  assert.equal(
    visaReportCurrent(catalog, item, preliminary, "2026-11-29"),
    false,
  );
  assert.equal(visaReportCurrent(catalog, item, final, "2026-11-29"), true);
  assert.ok(!JSON.stringify(final).includes("passportNumber"));
  assert.ok(!JSON.stringify(final).includes("bankAccount"));
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  assert.equal(visaReportCurrent(catalog, item, final, "2026-11-29"), true);
  withdrawVisaConsent(item, student, now);
  assert.equal(visaReportCurrent(catalog, item, final, "2026-11-29"), false);
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  assert.equal(visaReportCurrent(catalog, item, final, "2026-11-29"), true);
  revokeVisaCase(item, admin, now);
  assert.throws(() => visaCaseAccess(item, student, "report"), /forbidden/);
  assert.equal(visaReportCurrent(catalog, item, final, "2026-11-29"), false);
});
test("config changes cancel pending synthetic invitations without re-sending the same stage/channel", () => {
  const { state, catalog, application } = workflowFixture();
  activateVisaCase(state, catalog, application, admin, now);
  const changed = structuredClone(state.rules);
  changed[0]!.channels[0]!.templateId = 55;
  setVisaStageRules(state, changed, admin, now);
  assert.ok(
    Object.values(state.invitations).every((row) => row.status === "cancelled"),
  );
  activateVisaCase(state, catalog, application, admin, now);
  assert.equal(Object.values(state.invitations).length, 2);
});
test("the synthetic cohort counts unique students, has no silent replacement and enforces ten atomically", () => {
  const { state, catalog, application } = workflowFixture();
  for (let i = 0; i < 10; i++)
    activateVisaCase(
      state,
      catalog,
      {
        ...application,
        code: "TEST-APP-" + i,
        studentCode: "TEST-STUDENT-" + i,
        studentActorId: 980100 + i,
      },
      admin,
      now,
    );
  assert.throws(
    () =>
      activateVisaCase(
        state,
        catalog,
        { ...application, code: "TEST-APP-11", studentCode: "TEST-STUDENT-11" },
        admin,
        now,
      ),
    /cohort_limit/,
  );
  revokeVisaCase(Object.values(state.cases)[0]!, admin, now);
  assert.throws(
    () =>
      activateVisaCase(
        state,
        catalog,
        { ...application, code: "TEST-APP-11", studentCode: "TEST-STUDENT-11" },
        admin,
        now,
      ),
    /cohort_limit/,
  );
});

test("access invitation rechecks quiet hours, recipient permission and revocation independently of assessment sources", () => {
  const { state, catalog, application } = workflowFixture();
  const item = activateVisaCase(state, catalog, application, admin, now),
    invitation = Object.values(state.invitations)[0]!;
  item.application.contacts.student.email.quietUntil =
    "2026-11-29T14:00:00.000Z";
  assert.equal(visaInvitationDecision(state, catalog, invitation, now), "wait");
  assert.equal(recordVisaMockDelivery(invitation, "wait", now), false);
  delete item.application.contacts.student.email.quietUntil;
  assert.equal(
    visaInvitationDecision(
      state,
      catalog,
      invitation,
      "2026-11-30T12:00:00.000Z",
    ),
    "ready",
  );
  item.application.contacts.student.email.suppressed = true;
  assert.equal(
    visaInvitationDecision(state, catalog, invitation, now),
    "recipient_not_permitted",
  );
  item.application.contacts.student.email.suppressed = false;
  assert.equal(
    recordVisaMockDelivery(
      invitation,
      visaInvitationDecision(state, catalog, invitation, now),
      now,
    ),
    true,
  );
  assert.equal(invitation.status, "delivered_mock");
  assert.equal(invitation.portalPath, "/student/visa-preparation");
  const before = visaHash(invitation);
  assert.equal(recordVisaMockDelivery(invitation, "ready", now), false);
  assert.equal(visaHash(invitation), before);
  const rules = structuredClone(state.rules);
  rules[0]!.enabled = false;
  setVisaStageRules(state, rules, admin, now);
  assert.equal(invitation.status, "delivered_mock");
});

test("AI help requires submitted consent, sends only scoped minimal evidence, has no tools and cannot set scores", async () => {
  const { state, catalog, application } = workflowFixture(),
    item = activateVisaCase(state, catalog, application, admin, now);
  assert.throws(
    () => visaHelpPayload(catalog, item, "TEST-IDENTITY", "en", now),
    /student_submission_required/,
  );
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  const payload = visaHelpPayload(catalog, item, "TEST-IDENTITY", "en", now),
    json = JSON.stringify(payload),
    before = visaHash(assessVisaCase(catalog, item, now));
  for (const value of [
    application.name,
    application.code,
    application.studentCode,
    "passportNumber",
    "bankAccount",
    "contacts",
  ])
    assert.ok(!json.includes(value));
  const valid = {
    requirementCode: "TEST-IDENTITY",
    sourceCode: "TEST-SOURCE",
    explanation: "Prepare the document described in the TEST source.",
    quote: payload.source.text,
  };
  assert.equal(
    parseVisaExplanation(JSON.stringify(valid), payload).sourceCode,
    "TEST-SOURCE",
  );
  for (const patch of [
    { score: 100 },
    { sourceCode: "TEST-OTHER" },
    { quote: "A fabricated source quotation." },
    { explanation: "Your visa is guaranteed and 100% approved." },
  ])
    assert.throws(() =>
      parseVisaExplanation(JSON.stringify({ ...valid, ...patch }), payload),
    );
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    const body = JSON.parse(String(options?.body));
    assert.equal(body.tools, undefined);
    assert.ok(options?.signal);
    assert.ok(!JSON.stringify(body).includes(application.name));
    return new Response(
      JSON.stringify({ output_text: JSON.stringify(valid) }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    const response = await new AiContentService({
      provider: "openai",
      apiKey: "TEST-disabled",
    }).explainVisaTestRequirement(payload);
    assert.equal(
      parseVisaExplanation(response, payload).text,
      valid.explanation,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = oldFetch;
  }
  assert.equal(visaHash(assessVisaCase(catalog, item, now)), before);
});

test("same stage keys across Lead Student Application and separate work pipelines stay isolated", () => {
  const f = workflowFixture();
  const now = "2026-11-29T12:00:00.000Z",
    admin = { id: 980001, role: "admin", synthetic: false };
  const base = {
    stageKey: "shared",
    routeCode: "TEST-EDUCATION",
    enabled: true,
    audience: "both" as const,
    channels: [],
  };
  const rules = [
    { ...base, entityType: "lead" as const },
    { ...base, entityType: "student" as const },
    { ...base },
    ...[
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ].map((boardId) => ({ ...base, entityType: "work" as const, boardId })),
  ];
  setVisaStageRules(f.state, rules, admin, now);
  assert.equal(f.state.rules.length, 5);
  const app = {
    ...f.application,
    stageKey: "shared",
    trigger: { entityType: "lead" as const },
  };
  const item = activateVisaCase(f.state, f.catalog, app, admin, now);
  setVisaStageRules(
    f.state,
    rules.map((r) => (r.entityType === "lead" ? { ...r, enabled: false } : r)),
    admin,
    now,
  );
  assert.throws(
    () => activateVisaCase(f.state, f.catalog, app, admin, now),
    /stage_not_enabled/,
  );
  assert.equal(
    activateVisaCase(
      f.state,
      f.catalog,
      { ...app, trigger: { entityType: "student" } },
      admin,
      now,
    ).application.code,
    item.application.code,
  );
  assert.equal(
    activateVisaCase(
      f.state,
      f.catalog,
      {
        ...app,
        trigger: {
          entityType: "work",
          boardId: "11111111-1111-4111-8111-111111111111",
        },
      },
      admin,
      now,
    ).application.code,
    item.application.code,
  );
  assert.throws(
    () =>
      activateVisaCase(
        f.state,
        f.catalog,
        {
          ...app,
          trigger: {
            entityType: "work",
            boardId: "33333333-3333-4333-8333-333333333333",
          },
        },
        admin,
        now,
      ),
    /stage_not_enabled/,
  );
  assert.equal(Object.keys(f.state.cases).length, 1);
  assert.throws(() =>
    setVisaStageRules(f.state, [{ ...base, entityType: "work" }], admin, now),
  );
  assert.throws(
    () =>
      setVisaStageRules(
        f.state,
        [base, { ...base, entityType: "application" }],
        admin,
        now,
      ),
    /duplicate_stage/,
  );
});

test("stage access has no country filter; missing or conflicting routes never produce an assessment", () => {
  const f = workflowFixture();
  setVisaStageRules(
    f.state,
    [
      {
        stageKey: f.application.stageKey,
        enabled: true,
        audience: "both",
        channels: [{ channel: "email", senderId: 11, templateId: 21 }],
      },
    ],
    admin,
    now,
  );
  const app = { ...f.application, nationality: "GB", destination: "CA" };
  const item = activateVisaCase(f.state, f.catalog, app, admin, now);
  assert.equal(item.active, true);
  assert.equal(item.routeCode, "");
  assert.throws(
    () => currentVisaRules(f.catalog, item, "2026-11-29"),
    /unapproved/,
  );
  assert.throws(
    () => consentVisaCase(f.catalog, item, student, VISA_TEST_NOTICE, now),
    /unapproved/,
  );
  assert.equal(
    visaInvitationDecision(
      f.state,
      f.catalog,
      Object.values(f.state.invitations)[0]!,
      now,
    ),
    "ready",
  );
  assert.equal(item.reports.length, 0);
});

test("one stage automatically selects different exact routes and ignores legacy stage route codes", () => {
  const f = workflowFixture();
  const route = f.catalog.routes["TEST-EDUCATION"]!.versions[0]!.data;
  const ca = {
    ...route,
    code: "TEST-CA",
    destination: "CA",
    requirements: route.requirements.map((r) => ({
      ...r,
      sourceCode: "TEST-CA-SOURCE",
    })),
    steps: route.steps.map((r) => ({ ...r, sourceCode: "TEST-CA-SOURCE" })),
  };
  saveVisaDraft(f.catalog.routes, ca, 1, now);
  saveVisaDraft(
    f.catalog.sources,
    {
      ...f.catalog.sources["TEST-SOURCE"]!.versions[0]!.data,
      code: "TEST-CA-SOURCE",
      routeCode: "TEST-CA",
    },
    1,
    now,
  );
  publishVisaRecord(f.catalog, "sources", "TEST-CA-SOURCE", 2, now);
  publishVisaRecord(f.catalog, "routes", "TEST-CA", 2, now);
  setVisaStageRules(
    f.state,
    [
      {
        stageKey: f.application.stageKey,
        routeCode: "TEST-CA",
        enabled: true,
        audience: "both",
        channels: [],
      },
    ],
    admin,
    now,
  );
  assert.equal("routeCode" in f.state.rules[0]!, false);
  const tr = activateVisaCase(f.state, f.catalog, f.application, admin, now),
    canada = activateVisaCase(
      f.state,
      f.catalog,
      {
        ...f.application,
        code: "TEST-APP-2",
        studentCode: "TEST-STUDENT-2",
        studentActorId: 980102,
        destination: "CA",
      },
      admin,
      now,
    );
  assert.equal(tr.routeCode, "TEST-EDUCATION");
  assert.equal(canada.routeCode, "TEST-CA");
  currentVisaRules(f.catalog, tr, "2026-11-29");
  currentVisaRules(f.catalog, canada, "2026-11-29");
  for (const patch of [
    { residence: "GB" },
    { applicationCountry: "GB" },
    { visaType: "TEST-other" },
    { consularRegion: "TEST-other" },
  ]) {
    const copy = workflowFixture();
    const pending = activateVisaCase(
      copy.state,
      copy.catalog,
      { ...copy.application, ...patch },
      admin,
      now,
    );
    assert.equal(pending.routeCode, "");
    assert.throws(
      () => currentVisaRules(copy.catalog, pending, "2026-11-29"),
      /unapproved/,
    );
  }
  const copy = workflowFixture();
  const duplicate = structuredClone(copy.catalog.routes["TEST-EDUCATION"]!);
  duplicate.versions[0]!.data.code = "TEST-DUPLICATE";
  copy.catalog.routes["TEST-DUPLICATE"] = duplicate;
  const pending = activateVisaCase(
    copy.state,
    copy.catalog,
    copy.application,
    admin,
    now,
  );
  assert.equal(pending.routeCode, "");
  assert.throws(
    () => currentVisaRules(copy.catalog, pending, "2026-11-29"),
    /unapproved/,
  );
});
