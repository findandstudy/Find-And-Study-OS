import type { PoolClient } from "pg";
import {
  visaStageBindingKey,
  type VisaWorkflowActor,
} from "@workspace/api-zod";
import { VisaPreparationError } from "./catalog";
import {
  visaPreparationScope,
  visaTransaction,
  readVisaCatalog,
} from "./store";
import { readVisaWorkflow, writeVisaWorkflow } from "./workflowStore";
import {
  readSyntheticApplication,
  readFinalDocument,
  bridgeApplication,
} from "./applicationBridge";
import {
  activateRegisteredVisaCase,
  observeRegisteredVisaStage,
  visaHash,
} from "./workflow";
import { readVisaCatalogDestinations } from "./destinations";
import { countryMatches } from "../websiteCatalogFilters";
import { readVisaStageContext } from "./stageContext";

/** A durable registration is the retry record. Every invocation re-reads the
 * committed application and proof under the same tenant lock; payload stage and
 * client route are never authoritative. No provider calls or background sends. */
export async function reconcileVisaApplication(
  client: PoolClient,
  tenant: string,
  applicationId: number,
  actor: VisaWorkflowActor,
  now: string,
) {
  const current = await readVisaWorkflow(client, tenant);
  const before = visaHash(current.document);
  const registered =
    current.document.registrations?.[`TEST-APPLICATION-${applicationId}`] ??
    current.document.cases[`TEST-APPLICATION-${applicationId}`]?.application;
  if (!registered?.recordBinding) return { status: "unregistered" as const };
  (current.document.registrations ??= {})[registered.code] ??=
    structuredClone(registered);
  const proof = registered.recordBinding;
  const existing = current.document.cases[registered.code];
  const row = await readSyntheticApplication(client, applicationId, {
    existingCase: Boolean(existing?.application.recordBinding),
  });
  if (
    (await readFinalDocument(
      client,
      row.id,
      proof.finalDocumentId,
      now.slice(0, 10),
    )) !== proof.finalDocumentHash
  )
    throw new VisaPreparationError(409, "application_binding_changed");
  // Agency provenance is part of the original submitted snapshot. It must not
  // be rewritten (which would silently invalidate consent/evaluation hashes).
  // Live portal authorization is independent of this historical relationship.
  // Only an already-bound dossier may survive an agency transition; stable
  // student/application/final-evidence/program identity remains mandatory.
  if (existing && (
    row.id !== proof.applicationId || row.studentId !== proof.studentId ||
    `TEST ${row.institution}` !== registered.institution ||
    `TEST ${row.program}` !== registered.program
  )) throw new VisaPreparationError(409, "application_binding_changed");
  const application = existing
    ? { ...structuredClone(registered), stageKey: row.stage }
    : bridgeApplication(row, registered, proof);
  let context: Awaited<ReturnType<typeof readVisaStageContext>>;
  try {
    context = await readVisaStageContext(
      client,
      registered.activationBinding,
      row,
    );
  } catch (error) {
    if (!(error instanceof VisaPreparationError) || !existing?.active)
      throw error;
    let cancelled = false;
    for (const invitation of Object.values(current.document.invitations))
      if (
        invitation.applicationCode === registered.code &&
        invitation.status === "recorded"
      ) {
        invitation.status = "cancelled";
        invitation.reason = "activation_source_unavailable";
        cancelled = true;
      }
    if (cancelled) {
      if (existing.receipts.length >= 500)
        throw new VisaPreparationError(422, "workflow_limit");
      existing.receipts.push({
        event: "activation_source_unavailable",
        actorId: actor.id,
        at: now,
      });
      existing.revision++;
      existing.updatedAt = now;
    }
    const revision =
      before === visaHash(current.document)
        ? current.revision
        : await writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            actor.id,
            "activation",
          );
    return { status: "active" as const, caseCode: registered.code, revision };
  }
  application.activationBinding = registered.activationBinding;
  application.stageKey = context.stageKey;
  application.trigger = context.trigger;
  const destinations = await readVisaCatalogDestinations(client);
  if (existing?.active)
    observeRegisteredVisaStage(current.document, application, actor, now);
  if (
    !existing?.active &&
    !destinations.some(
      (d) =>
        d.country === application.destination &&
        countryMatches(row.country, { name: d.name, code: d.country }),
    )
  )
    throw new VisaPreparationError(422, "route_mismatch");
  if (
    !current.document.rules.some(
      (rule) =>
        rule.enabled &&
        visaStageBindingKey(rule) ===
          visaStageBindingKey({
            ...context.trigger,
            stageKey: context.stageKey,
          }),
    )
  ) {
    if (existing?.active) {
      const revision =
        before === visaHash(current.document)
          ? current.revision
          : await writeVisaWorkflow(
              client,
              tenant,
              current.revision,
              current.document,
              actor.id,
              "activation",
            );
      return {
        status: "active" as const,
        caseCode: application.code,
        revision,
      };
    }
    return { status: "waiting_stage" as const };
  }
  const { document: catalog } = await readVisaCatalog(client, tenant);
  const item = activateRegisteredVisaCase(
    current.document,
    catalog,
    application,
    actor,
    now,
  );
  const revision =
    before === visaHash(current.document)
      ? current.revision
      : await writeVisaWorkflow(
          client,
          tenant,
          current.revision,
          current.document,
          actor.id,
          "activation",
        );
  return {
    status: "active" as const,
    caseCode: item.application.code,
    revision,
  };
}

export async function maybeReconcileVisaSubject(
  entityType: "lead" | "student" | "work",
  recordId: string,
  actorUserId: number,
  boardId?: string,
) {
  if (!visaPreparationScope(process.env)) return;
  try {
    const ids = await visaTransaction(async (client, tenant) => {
      const { document } = await readVisaWorkflow(client, tenant);
      const applications = [
        ...Object.values(document.registrations ?? {}),
        ...Object.values(document.cases).map((item) => item.application),
      ];
      return [
        ...new Set(
          applications
            .filter(
              (app) =>
                app.recordBinding &&
                app.activationBinding?.entityType === entityType &&
                app.activationBinding.recordId === recordId &&
                (app.activationBinding.boardId ?? "") === (boardId ?? ""),
            )
            .map((app) => app.recordBinding!.applicationId),
        ),
      ];
    });
    for (const id of ids) await maybeReconcileVisaApplication(id, actorUserId);
  } catch (error) {
    console.warn(
      "[VISA_LIFECYCLE] subject reconciliation deferred",
      error instanceof VisaPreparationError ? error.code : "not_available",
    );
  }
}

/** Compatibility hook: a visa failure never rolls back a successful legacy
 * application mutation. Registration remains available for explicit retry. */
export async function maybeReconcileVisaApplication(
  applicationId: number,
  actorUserId: number,
) {
  if (!visaPreparationScope(process.env)) return;
  try {
    await visaTransaction((client, tenant) =>
      reconcileVisaApplication(
        client,
        tenant,
        applicationId,
        { id: actorUserId, role: "visa_lifecycle", synthetic: false },
        new Date().toISOString(),
      ),
    );
  } catch (error) {
    console.warn(
      "[VISA_LIFECYCLE] reconciliation deferred",
      error instanceof VisaPreparationError ? error.code : "not_available",
    );
  }
}
