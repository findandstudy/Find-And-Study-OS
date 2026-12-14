import { visaWorkflowNoticeEvents } from "../notifications/visaNoticeEvent";
import type { PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { recordApplicationNotice } from "../notifications/applicationNotice";
import { emptyVisaWorkflow, type VisaWorkflowState } from "@workspace/api-zod";
import { VisaPreparationError } from "./catalog";
import { assertVisaTransaction, readVisaCatalog } from "./store";
import { reconcileVisaProgressNotices } from "./progressNotices";

export async function readVisaWorkflow(client: PoolClient, tenant: string) {
  assertVisaTransaction(client, tenant);
  const { rows } = await client.query<{
    revision: number;
    document: VisaWorkflowState;
  }>(
    "SELECT revision,document FROM visa_preparation.workflow_states WHERE tenant_id=$1",
    [tenant],
  );
  return rows[0] ?? { revision: 0, document: emptyVisaWorkflow() };
}
export async function writeVisaWorkflow(
  client: PoolClient,
  tenant: string,
  expected: number,
  document: VisaWorkflowState,
  actorId: number,
  operation: string,
) {
  const previous = await readVisaWorkflow(client, tenant);
  if (!Number.isSafeInteger(actorId) || actorId < 1)
    throw new VisaPreparationError(403, "forbidden");
  if (!Number.isSafeInteger(expected) || expected < 0 || expected !== previous.revision)
    throw new VisaPreparationError(409, "stale_revision");
  if (
    Object.values(document.cases).some((item) => item.application.recordBinding)
  ) {
    const { document: catalog } = await readVisaCatalog(client, tenant);
    reconcileVisaProgressNotices(document, catalog, new Date().toISOString());
  }
  const json = JSON.stringify(document);
  if (Buffer.byteLength(json) > 4 * 1024 * 1024)
    throw new VisaPreparationError(422, "workflow_limit");
  const result =
    expected === 0
      ? await client.query(
          "INSERT INTO visa_preparation.workflow_states(tenant_id,revision,document) VALUES($1,1,$2::jsonb) ON CONFLICT DO NOTHING RETURNING revision",
          [tenant, json],
        )
      : await client.query(
          "UPDATE visa_preparation.workflow_states SET revision=revision+1,document=$3::jsonb WHERE tenant_id=$1 AND revision=$2 RETURNING revision",
          [tenant, expected, json],
        );
  if (!result.rowCount) throw new VisaPreparationError(409, "stale_revision");
  const revision = Number(result.rows[0].revision);
  await client.query(
    "INSERT INTO visa_preparation.workflow_receipts(tenant_id,revision,actor_id,operation) VALUES($1,$2,$3,$4)",
    [tenant, revision, actorId, operation],
  );
  for (const { caseCode, event } of visaWorkflowNoticeEvents(
    previous.document,
    document,
  )) {
    const item = document.cases[caseCode];
    const binding = item.application.recordBinding,
      old = previous.document.cases[caseCode];
    if (!binding) continue;
    const report = item.reports.find(
      (report) => !old?.reports.some((prior) => prior.id === report.id),
    );
    if (event)
      await recordApplicationNotice(drizzle(client), {
        applicationId: binding.applicationId,
        actorId,
        event,
        key: "visa:" + caseCode + ":" + revision + ":" + event,
        title:
          event === "visa.report_ready"
            ? "Visa report ready"
            : event === "visa.documents_reviewed"
              ? "Visa documents reviewed"
              : "Visa review required",
        body: "Open your visa preparation case for the latest details.",
        data: { caseId: caseCode, ...(report ? { reportId: report.id } : {}) },
      });
  }
  return revision;
}
