import { createHash, randomUUID } from "node:crypto";
import {
  publishedVisaVersion,
  VISA_TEST_NOTICE,
  VISA_TEST_SCORE_POLICY,
  VISA_PREPARATION_SCORE_CEILING,
  visaRequirementTopic,
  buildVisaTopicScores,
  VISA_CONTROL_KEYS,
  visaStageRule,
  visaStageScope,
  visaStageBindingKey,
  visaTestIdentity,
  type VisaCatalog,
  type VisaWorkflowState,
  type VisaWorkflowActor,
  type VisaTestApplication,
  type VisaCase,
  type VisaCaseAssessment,
  type VisaCaseReport,
  type VisaReportBranding,
  type VisaTestDocument,
} from "@workspace/api-zod";
import { VisaPreparationError, visaRouteIssues, routeScope } from "./catalog";

function fail(code: string, status = 422): never {
  throw new VisaPreparationError(status, code);
}
const stable = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, stable(item)]),
        )
      : value;
export const visaHash = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex");
const admin = (actor: VisaWorkflowActor) =>
  ["super_admin", "admin", "manager"].includes(actor.role);
export function requireVisaTestApplication(app: VisaTestApplication) {
  visaStageScope.parse(app.trigger ?? {});
  for (const value of [app.code, app.studentCode])
    if (!visaTestIdentity.safeParse(value).success) fail("synthetic_only");
  if (
    !/^TEST\b/.test(app.name) ||
    !/^TEST\b/.test(app.institution) ||
    !/^TEST\b/.test(app.program)
  )
    fail("synthetic_only");
  if (
    !Number.isSafeInteger(app.studentActorId) ||
    app.studentActorId < 980000 ||
    (app.agentActorId !== null &&
      (!Number.isSafeInteger(app.agentActorId) || app.agentActorId < 980000))
  )
    fail("synthetic_only");
}
export function visaCaseAccess(
  item: VisaCase,
  actor: VisaWorkflowActor,
  operation: "read" | "document" | "consent" | "submit" | "report",
) {
  const binding = item.application.recordBinding;
  const membership = actor.recordAccess;
  const bound = Boolean(
    binding &&
    membership &&
    membership.applicationId === binding.applicationId &&
    membership.studentId === binding.studentId,
  );
  const student =
    actor.synthetic &&
    actor.role === "student" &&
    (binding
      ? bound && membership!.student
      : actor.id === item.application.studentActorId);
  const agent =
    actor.synthetic &&
    ["agent", "sub_agent", "agent_staff"].includes(actor.role) &&
    (binding
      ? bound && membership!.agency
      : actor.id === item.application.agentActorId);
  if (
    !item.active || !Number.isSafeInteger(actor.id) || actor.id < 1 ||
    (operation === "consent" || operation === "submit"
      ? !student
      : operation === "document"
        ? !(
            student ||
            (agent && (binding ? membership?.agencyDocuments === true :
              actor.role !== "agent_staff" && membership?.agencyDocuments !== false)) ||
            admin(actor)
          )
        : !(student || agent || admin(actor)))
  )
    fail("forbidden", 403);
}
export function currentVisaRules(
  catalog: VisaCatalog,
  item: Pick<VisaCase, "routeCode" | "application">,
  today: string,
) {
  const route = publishedVisaVersion(catalog.routes[item.routeCode]);
  if (!route) fail("unapproved");
  const issue = visaRouteIssues(
    catalog,
    route.data,
    today,
    route.sourceVersions,
  )[0];
  if (issue) fail(issue);
  // No inference from nationality alone; application country and consular scope
  // must be the exact approved route, including an explicitly empty region.
  const app = item.application;
  if (
    routeScope(route.data) !==
    routeScope({
      ...route.data,
      nationality: app.nationality,
      residence: app.residence,
      applicationCountry: app.applicationCountry,
      destination: app.destination,
      visaType: app.visaType,
      consularRegion: app.consularRegion,
    })
  )
    fail("route_mismatch");
  const instruction = publishedVisaVersion(
    catalog.instructions["TEST-INSTRUCTIONS"],
  );
  if (!instruction) fail("instructions_unapproved");
  // In this synthetic slice checkedOn is an explicit source observation. It is
  // not a background website monitor or legal verification claim.
  for (const code of Object.keys(route.sourceVersions ?? {}))
    if (publishedVisaVersion(catalog.sources[code])?.data.checkedOn !== today)
      fail("source_observation_due");
  return { route, instruction };
}
export function setVisaStageRules(
  state: VisaWorkflowState,
  rules: unknown,
  actor: VisaWorkflowActor,
  now: string,
) {
  if (!admin(actor)) fail("forbidden", 403);
  if (!Array.isArray(rules) || rules.length > 100) fail("invalid_input", 400);
  const parsed = rules.map((row) => visaStageRule.parse(row));
  if (new Set(parsed.map(visaStageBindingKey)).size !== parsed.length)
    fail("duplicate_stage", 400);
  if (visaHash(parsed) === visaHash(state.rules)) return false;
  state.rules = parsed;
  state.configRevision++;
  for (const invitation of Object.values(state.invitations))
    if (invitation.status === "recorded") {
      invitation.status = "cancelled";
      invitation.reason = "config_changed";
    }
  return true;
}
/** Stage access never selects a country. Only one exact, published scope can supply rules. */
export function resolveVisaPreparationRoute(
  catalog: VisaCatalog,
  application: VisaTestApplication,
): string {
  const matches = Object.values(catalog.routes)
    .map(publishedVisaVersion)
    .filter(
      (row) =>
        row &&
        row.data.nationality === application.nationality &&
        row.data.residence === application.residence &&
        row.data.applicationCountry === application.applicationCountry &&
        row.data.destination === application.destination &&
        row.data.visaType === application.visaType &&
        row.data.consularRegion === application.consularRegion,
    );
  return matches.length === 1 ? matches[0]!.data.code : "";
}
export function bindVisaPreparationRoute(
  catalog: VisaCatalog,
  item: VisaCase,
  actor: VisaWorkflowActor,
  now: string,
) {
  if (item.routeCode) return false;
  const routeCode = resolveVisaPreparationRoute(catalog, item.application);
  if (!routeCode) return false;
  item.routeCode = routeCode;
  touch(item, actor, "route_resolved", now);
  return true;
}

export function activateVisaCase(
  state: VisaWorkflowState,
  catalog: VisaCatalog,
  application: VisaTestApplication,
  actor: VisaWorkflowActor,
  now: string,
  manual = false,
): VisaCase {
  if (!admin(actor)) fail("forbidden", 403);
  return activateVisaCaseCore(state, catalog, application, actor, now, manual);
}

/** Stage hooks may only activate a previously administrator-confirmed record.
 * They cannot introduce or alter identity, entitlement, route or contacts. */
export function activateRegisteredVisaCase(
  state: VisaWorkflowState,
  catalog: VisaCatalog,
  application: VisaTestApplication,
  actor: VisaWorkflowActor,
  now: string,
): VisaCase {
  const registered = state.registrations?.[application.code];
  const identity = (app: VisaTestApplication) => ({
    ...app,
    stageKey: undefined,
    trigger: undefined,
  });
  if (
    !registered?.recordBinding ||
    visaHash(identity(registered)) !== visaHash(identity(application))
  )
    fail("application_binding_changed", 409);
  return activateVisaCaseCore(state, catalog, application, actor, now, false);
}

export function registerVisaApplication(
  state: VisaWorkflowState,
  application: VisaTestApplication,
  actor: VisaWorkflowActor,
) {
  if (!admin(actor)) fail("forbidden", 403);
  requireVisaTestApplication(application);
  if (!application.recordBinding || !application.finalAcceptanceVerified)
    fail("entitlement_missing");
  const all = [
    ...Object.values(state.cases).map((item) => item.application),
    ...Object.values(state.registrations ?? {}),
  ];
  if (
    all.some(
      (app) =>
        app.studentCode === application.studentCode &&
        app.code !== application.code,
    )
  )
    fail("one_active_application", 409);
  if (
    new Set([...all.map((app) => app.studentCode), application.studentCode])
      .size > 10
  )
    fail("cohort_limit");
  const existing = state.registrations?.[application.code];
  const identity = (app: VisaTestApplication) => ({
    ...app,
    stageKey: undefined,
    trigger: undefined,
  });
  if (
    existing &&
    visaHash(identity(existing)) !== visaHash(identity(application))
  )
    fail("application_binding_changed", 409);
  (state.registrations ??= {})[application.code] = structuredClone(application);
}

/** Reaching an enabled stage grants preparation access. Leaving that stage does
 * not silently revoke the dossier; explicit revocation and invalid entitlement
 * still deny access. Pending invitations from the old stage are cancelled. */
export function observeRegisteredVisaStage(
  state: VisaWorkflowState,
  application: VisaTestApplication,
  actor: VisaWorkflowActor,
  now: string,
) {
  const registered = state.registrations?.[application.code],
    item = state.cases[application.code];
  const identity = (app: VisaTestApplication) => ({
    ...app,
    stageKey: undefined,
    trigger: undefined,
  });
  if (
    !registered?.recordBinding ||
    visaHash(identity(registered)) !== visaHash(identity(application))
  )
    fail("application_binding_changed", 409);
  if (!item?.active) return false;
  if (visaHash(identity(item.application)) !== visaHash(identity(application)))
    fail("application_binding_changed", 409);
  if (
    visaStageBindingKey({
      ...item.application.trigger,
      stageKey: item.application.stageKey,
    }) ===
    visaStageBindingKey({
      ...application.trigger,
      stageKey: application.stageKey,
    })
  )
    return false;
  item.application.stageKey = application.stageKey;
  item.application.trigger = application.trigger;
  for (const invitation of Object.values(state.invitations))
    if (
      invitation.applicationCode === application.code &&
      invitation.status === "recorded"
    ) {
      invitation.status = "cancelled";
      invitation.reason = "stage_changed";
    }
  touch(item, actor, "stage_changed", now);
  return true;
}

function activateVisaCaseCore(
  state: VisaWorkflowState,
  catalog: VisaCatalog,
  application: VisaTestApplication,
  actor: VisaWorkflowActor,
  now: string,
  manual: boolean,
): VisaCase {
  requireVisaTestApplication(application);
  const rule = state.rules.find(
    (row) =>
      row.enabled &&
      visaStageBindingKey(row) ===
        visaStageBindingKey({
          ...application.trigger,
          stageKey: application.stageKey,
        }),
  );
  if (!rule) fail("stage_not_enabled");
  // Final acceptance is already accepted entitlement evidence. Never request a
  // duplicate deposit receipt when that evidence is present.
  if (
    !application.finalAcceptanceVerified &&
    !application.separatePaymentVerified
  )
    fail("entitlement_missing");
  const resolvedRouteCode = resolveVisaPreparationRoute(catalog, application);
  let item = state.cases[application.code];
  if (item) {
    if (
      !item.active ||
      item.application.studentCode !== application.studentCode ||
      item.application.studentActorId !== application.studentActorId ||
      item.application.agentActorId !== application.agentActorId
    )
      fail("selection_changed", 409);
    if (
      visaHash({ ...item.application, stageKey: "", trigger: undefined }) !==
      visaHash({ ...application, stageKey: "", trigger: undefined })
    )
      fail("selection_changed", 409);
    bindVisaPreparationRoute(catalog, item, actor, now);
    if (
      visaStageBindingKey({
        ...item.application.trigger,
        stageKey: item.application.stageKey,
      }) !==
      visaStageBindingKey({
        ...application.trigger,
        stageKey: application.stageKey,
      })
    ) {
      item.application.trigger = application.trigger;
      item.application.stageKey = application.stageKey;
      touch(item, actor, "stage_changed", now);
    }
  } else {
    const active = Object.values(state.cases).filter((row) => row.active);
    if (
      active.some(
        (row) => row.application.studentCode === application.studentCode,
      )
    )
      fail("one_active_application", 409);
    if (
      new Set(
        Object.values(state.cases).map((row) => row.application.studentCode),
      ).size >= 10 &&
      !Object.values(state.cases).some(
        (row) => row.application.studentCode === application.studentCode,
      )
    )
      fail("cohort_limit");
    item = {
      id: randomUUID(),
      application: structuredClone(application),
      routeCode: resolvedRouteCode,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      active: true,
      documents: [],
      conditions: {},
      reports: [],
      receipts: [
        {
          event: manual ? "manual_activation" : "stage_activation",
          actorId: actor.id,
          at: now,
        },
      ],
    };
    state.cases[application.code] = item;
  }
  for (const channel of rule.channels)
    for (const recipient of ["student", "agent"] as const) {
      const agentOwned = application.agentActorId !== null;
      if (
        (rule.audience === "individual" && agentOwned) ||
        (rule.audience === "agent" && !agentOwned)
      )
        continue;
      // Source-based routing: an agency student's invitation goes to the agent;
      // individual students receive their own. "both" covers both origins.
      if (recipient !== (agentOwned ? "agent" : "student")) continue;
      const contact = application.contacts[recipient][channel.channel];
      if (!contact.verified || !contact.permission || contact.suppressed)
        continue;
      const key = visaHash([
        application.code,
        (rule.entityType ?? "application") === "application"
          ? rule.stageKey
          : visaStageBindingKey(rule),
        channel.channel,
        recipient,
      ]);
      if (state.invitations[key]) continue;
      if (Object.keys(state.invitations).length >= 2000) fail("workflow_limit");
      state.invitations[key] = {
        key,
        applicationCode: application.code,
        stageKey: rule.stageKey,
        ...(rule.entityType ? { entityType: rule.entityType } : {}),
        ...(rule.boardId ? { boardId: rule.boardId } : {}),
        channel: channel.channel,
        recipient,
        senderId: channel.senderId,
        templateId: channel.templateId,
        configRevision: state.configRevision,
        status: "recorded",
        recordedAt: now,
      };
    }
  return item;
}
export function visaInputSnapshot(
  catalog: VisaCatalog,
  item: VisaCase,
  today: string,
) {
  const { route, instruction } = currentVisaRules(catalog, item, today);
  return {
    routeVersion: route.version,
    instructionVersion: instruction.version,
    sourceVersions: route.sourceVersions ?? {},
    application: {
      ...item.application,
      contacts: undefined,
      stageKey: undefined,
      trigger: undefined,
    },
    documents: item.documents.filter((row) => !row.deleted),
    conditions: item.conditions,
    // Evidence/submission identity is unchanged by report-only regrouping.
    policy: "TEST-SCORE-3-AREAS95-MEAN",
  };
}
function touch(
  item: VisaCase,
  actor: VisaWorkflowActor,
  event: string,
  now: string,
) {
  if (item.receipts.length >= 500 || item.reports.length >= 50)
    fail("workflow_limit");
  item.revision++;
  item.updatedAt = now;
  item.receipts.push({ event, actorId: actor.id, at: now });
}
export function consentVisaCase(
  catalog: VisaCatalog,
  item: VisaCase,
  actor: VisaWorkflowActor,
  notice: unknown,
  now: string,
) {
  visaCaseAccess(item, actor, "consent");
  if (actor.simulation && item.consent && item.consent.actorId !== actor.id)
    fail("forbidden", 403);
  if (notice !== VISA_TEST_NOTICE) fail("notice_changed", 409);
  const { route } = currentVisaRules(catalog, item, now.slice(0, 10));
  if (
    item.consent?.actorId === actor.id &&
    item.consent.noticeVersion === VISA_TEST_NOTICE &&
    item.consent.routeVersion === route.version
  )
    return;
  item.consent = {
    actorId: actor.id,
    noticeVersion: VISA_TEST_NOTICE,
    recordedAt: now,
    routeVersion: route.version,
  };
  delete item.submission;
  touch(item, actor, "student_consent", now);
}
export function withdrawVisaConsent(
  item: VisaCase,
  actor: VisaWorkflowActor,
  now: string,
) {
  visaCaseAccess(item, actor, "consent");
  if (!item.consent && !item.submission) return;
  if (item.consent?.actorId !== actor.id) fail("forbidden", 403);
  delete item.consent;
  delete item.submission;
  for (const job of item.evaluations ?? [])
    if (job.status === "pending") job.status = "cancelled";
  touch(item, actor, "student_consent_withdrawn", now);
}
export function submitVisaCase(
  catalog: VisaCatalog,
  item: VisaCase,
  actor: VisaWorkflowActor,
  now: string,
) {
  visaCaseAccess(item, actor, "submit");
  const snapshot = visaInputSnapshot(catalog, item, now.slice(0, 10));
  if (
    !item.consent ||
    item.consent.actorId !== actor.id ||
    item.consent.routeVersion !== snapshot.routeVersion
  )
    fail("consent_required");
  if (
    item.submission?.actorId === actor.id &&
    item.submission.inputHash === visaHash(snapshot)
  )
    return;
  item.submission = {
    actorId: actor.id,
    recordedAt: now,
    inputHash: visaHash(snapshot),
  };
  touch(item, actor, "student_submission", now);
}
/** A deterministic TEST evidence factory, never an arbitrary upload/extraction API. */
export function attachVisaTestDocument(
  catalog: VisaCatalog,
  item: VisaCase,
  actor: VisaWorkflowActor,
  requirementCode: string,
  status: VisaTestDocument["status"],
  origin: "existing" | "new",
  now: string,
) {
  visaCaseAccess(item, actor, "document");
  const { route } = currentVisaRules(catalog, item, now.slice(0, 10));
  if (!route.data.requirements.some((row) => row.code === requirementCode))
    fail("unknown_requirement");
  if (item.documents.length >= 200) fail("workflow_limit");
  const previous = item.documents
    .filter((row) => row.requirementCode === requirementCode)
    .at(-1);
  if (
    previous &&
    !previous.deleted &&
    previous.status === status &&
    previous.origin === origin
  )
    return previous;
  const version = (previous?.version ?? 0) + 1;
  const document: VisaTestDocument = {
    code: `TEST-DOC-${requirementCode.replace(/^TEST-/, "")}`,
    requirementCode,
    version,
    hash: visaHash(["TEST document fixture", requirementCode, status, version]),
    status,
    origin,
    receivedAt: now,
    deleted: false,
  };
  item.documents.push(document);
  delete item.submission;
  touch(item, actor, "document_receipt", now);
  return document;
}
export function assessVisaCase(
  catalog: VisaCatalog,
  item: VisaCase,
  now: string,
): VisaCaseAssessment {
  const today = now.slice(0, 10),
    snapshot = visaInputSnapshot(catalog, item, today),
    inputHash = visaHash(snapshot);
  if (
    !item.active ||
    !item.consent ||
    item.consent.routeVersion !== snapshot.routeVersion ||
    !item.submission ||
    item.submission.inputHash !== inputHash
  )
    fail("student_submission_required");
  const { route } = currentVisaRules(catalog, item, today);
  const evaluation = currentVisaEvaluation(item, inputHash);
  const checks = route.data.requirements.map((requirement) => {
    const evidence = item.documents
      .filter((row) => row.requirementCode === requirement.code)
      .at(-1);
    const result = evaluation?.results?.find(
      (row) =>
        row.requirementCode === requirement.code &&
        row.documentHash === evidence?.hash &&
        !evidence?.deleted,
    );
    const condition = visaConditionDecision(item, evaluation, requirement.code);
    const status = result?.status ?? evidence?.status;
    const state =
      requirement.requirement === "optional"
        ? "optional"
        : requirement.requirement === "conditional" && condition === false
          ? "not_applicable"
          : requirement.requirement === "conditional" && condition !== true
            ? "unresolved"
            : !evidence || evidence.deleted
              ? "missing"
              : status === "unverified"
                ? "unresolved"
                : status!;
    return {
      topic: visaRequirementTopic(requirement),
      controls: Object.fromEntries(VISA_CONTROL_KEYS.map(area => [area,
        state === "optional" || state === "not_applicable" ? false :
        !evidence || evidence.deleted || state === "missing" || (requirement.requirement === "conditional" && condition !== true) ? false :
        result?.areas ? result.areas[area] :
        area === "completeness" ? !["unreadable"].includes(state) : state === "verified",
      ])) as Record<typeof VISA_CONTROL_KEYS[number], boolean>,
      code: requirement.code,
      name: requirement.name,
      requirement: requirement.requirement,
      sourceCode: requirement.sourceCode,
      state,
      critical:
        requirement.requirement !== "optional" && state !== "not_applicable",
    } as const;
  });
  const applicable = checks.filter(
    (row) => !["optional", "not_applicable"].includes(row.state),
  );
  const score = (test: (state: string) => boolean, area: "completeness" | "currency" | "consistency" | "requirements") =>
    applicable.length
      ? Math.round(
          (applicable.filter((row) => {
            const evidence = item.documents.filter(doc=>doc.requirementCode === row.code).at(-1);
            const result = evaluation?.results?.find(result=>result.requirementCode === row.code && result.documentHash === evidence?.hash && !evidence?.deleted);
            return result?.areas ? result.areas[area] : test(row.state);
          }).length * VISA_PREPARATION_SCORE_CEILING) /
            applicable.length,
        )
      : 0;
  // Explicitly provisional synthetic policy, not approved product weights.
  const areas = {
    completeness: score((state) => !["missing", "unresolved"].includes(state), "completeness"),
    currency: score((state) => state === "verified", "currency"),
    consistency: score((state) => state === "verified", "consistency"),
    requirements: score((state) => state === "verified", "requirements"),
  };
  const topics = buildVisaTopicScores(checks);
  return {
    ...(evaluation?.outputHash
      ? { evaluationHash: evaluation.outputHash }
      : {}),
    policy: VISA_TEST_SCORE_POLICY,
    // Exact mean of the displayed integer section scores; no second cap or rounding.
    total: topics.reduce((sum, topic) => sum + topic.score, 0) / 4,
    topics,
    areas,
    complete:
      applicable.length > 0 &&
      checks.every((row) => !row.critical || row.state === "verified"),
    checks,
    inputHash,
    routeVersion: snapshot.routeVersion,
    instructionVersion: snapshot.instructionVersion,
    sourceVersions: snapshot.sourceVersions,
  };
}

export function currentVisaEvaluation(item: VisaCase, inputHash: string) {
  return item.evaluations
    ?.filter(
      (job) =>
        job.status === "completed" &&
        ["TEST-KNOWN-ANSWER-1", "TEST-DOCUMENT-REVIEW-1", "TEST-DOCUMENT-REVIEW-2"].includes(job.policy) &&
        job.inputHash === inputHash &&
        job.results &&
        job.outputHash === visaHash(job.results),
    )
    .at(-1);
}
export function visaConditionDecision(
  item: VisaCase,
  evaluation: NonNullable<VisaCase["evaluations"]>[number] | undefined,
  code: string,
): boolean | "unknown" {
  const values: Array<boolean | "unknown"> = [];
  for (const result of evaluation?.results ?? []) {
    const document = item.documents.filter(row => row.requirementCode === result.requirementCode).at(-1);
    if (!document || document.deleted || document.hash !== result.documentHash) continue;
    if (result.requirementCode === code && result.condition !== undefined) values.push(result.condition);
    if (evaluation?.policy === "TEST-DOCUMENT-REVIEW-2" && result.areas?.consistency === true)
      values.push(...(result.conditionEffects ?? []).filter(effect => effect.requirementCode === code).map(effect => effect.value));
  }
  const known = new Set(values.filter(value => value !== "unknown"));
  if (known.size > 1) return "unknown";
  if (known.size === 1) return [...known][0]!;
  return item.conditions[code] ?? "unknown";
}
export function createVisaReport(
  catalog: VisaCatalog,
  item: VisaCase,
  actor: VisaWorkflowActor,
  kind: "preliminary" | "completed",
  now: string,
  branding?: VisaReportBranding,
): VisaCaseReport {
  visaCaseAccess(item, actor, "report");
  const assessment = assessVisaCase(catalog, item, now);
  if (kind === "completed" && !assessment.complete) fail("critical_incomplete");
  const version = item.reports.length + 1;
  const { instruction, route } = currentVisaRules(
    catalog,
    item,
    now.slice(0, 10),
  );
  const sources = Object.entries(assessment.sourceVersions).map(
    ([code, version]) => {
      const data = catalog.sources[code]!.versions.find(
        (row) => row.version === version,
      )!.data;
      return {
        code,
        version,
        institution: data.institution,
        url: data.url,
        checkedOn: data.checkedOn,
      };
    },
  );
  const guidance = {
    requirements: route.data.requirements.map((requirement) => {
      const source = catalog.sources[requirement.sourceCode]!.versions.find(
        (row) =>
          row.version === assessment.sourceVersions[requirement.sourceCode],
      )!.data;
      const explanation = item.helpAttempts
        ?.filter(
          (row) =>
            row.status === "completed" &&
            row.mode === "synthetic_provider" &&
            row.requirementCode === requirement.code &&
            row.inputHash === assessment.inputHash &&
            row.sourceCode === requirement.sourceCode &&
            row.text &&
            row.quote &&
            source.text.includes(row.quote),
        )
        .at(-1);
      return {
        code: requirement.code,
        condition: requirement.condition,
        conditionDecision: visaConditionDecision(item, currentVisaEvaluation(item, assessment.inputHash), requirement.code),
        ...(explanation
          ? {
              explanation: {
                locale: explanation.locale,
                text: explanation.text!,
                quote: explanation.quote!,
                sourceCode: explanation.sourceCode!,
              },
            }
          : {}),
      };
    }),
  };
  const existing = item.reports.find(
    (row) =>
      row.assessment.inputHash === assessment.inputHash &&
      visaHash(row.assessment) === visaHash(assessment) &&
      row.kind === kind &&
      row.presentationVersion === 11 &&
      visaHash(row.branding ?? null) === visaHash(branding ?? null) &&
      visaHash(row.guidance ?? null) === visaHash(guidance),
  );
  if (existing) return existing;
  if (item.reports.length >= 50) fail("workflow_limit");
  const snapshot = {
    id: randomUUID(),
    version,
    createdAt: now,
    kind,
    assessment: structuredClone(assessment),
    reference: `TEST-VISA-${item.application.code}-${version}`,
    applicationCode: item.application.code,
    name: item.application.name,
    institution: item.application.institution,
    program: item.application.program,
    brand: "Find And Study" as const,
    presentationVersion: 11 as const,
    routeContext: { applicationCountry: item.application.applicationCountry, destination: item.application.destination, consularRegion: item.application.consularRegion },
    guidance: structuredClone(guidance),
    ...(branding ? { branding: structuredClone(branding) } : {}),
    sourceLanguage: instruction.data.language,
    sources,
    steps: structuredClone(route.data.steps),
  };
  const report = { ...snapshot, snapshotHash: visaHash(snapshot) };
  item.reports.push(report);
  touch(item, actor, "report_created", now);
  return report;
}
export function visaReportCurrent(
  catalog: VisaCatalog,
  item: VisaCase,
  report: VisaCaseReport,
  today: string,
): boolean {
  try {
    return (
      item.reports.at(-1)?.id === report.id &&
      item.active &&
      !!item.consent &&
      !!item.submission &&
      item.consent.routeVersion === report.assessment.routeVersion &&
      item.submission.inputHash === report.assessment.inputHash &&
      visaHash(visaInputSnapshot(catalog, item, today)) ===
        report.assessment.inputHash &&
      visaHash(assessVisaCase(catalog, item, today + "T12:00:00.000Z")) ===
        visaHash(report.assessment)
    );
  } catch {
    return false;
  }
}
export function revokeVisaCase(
  item: VisaCase,
  actor: VisaWorkflowActor,
  now: string,
) {
  if (!admin(actor)) fail("forbidden", 403);
  item.active = false;
  delete item.submission;
  touch(item, actor, "access_revoked", now);
}
