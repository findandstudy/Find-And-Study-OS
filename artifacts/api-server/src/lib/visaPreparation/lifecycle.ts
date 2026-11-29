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
import { activateRegisteredVisaCase, visaHash } from "./workflow";
import { readVisaCatalogDestinations } from "./destinations";
import { countryMatches } from "../websiteCatalogFilters";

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
  const registered =
    current.document.registrations?.[`TEST-APPLICATION-${applicationId}`];
  if (!registered?.recordBinding) return { status: "unregistered" as const };
  const row = await readSyntheticApplication(client, applicationId);
  const proof = registered.recordBinding;
  if (
    (await readFinalDocument(
      client,
      row.id,
      proof.finalDocumentId,
      now.slice(0, 10),
    )) !== proof.finalDocumentHash
  )
    throw new VisaPreparationError(409, "application_binding_changed");
  const application = bridgeApplication(row, registered, proof);
  const destinations = await readVisaCatalogDestinations(client);
  if (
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
          visaStageBindingKey({ stageKey: row.stage }),
    )
  )
    return { status: "waiting_stage" as const };
  const { document: catalog } = await readVisaCatalog(client, tenant);
  const before = visaHash(current.document);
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
