import type { PoolClient } from "pg";
import { emptyVisaWorkflow, type VisaWorkflowState } from "@workspace/api-zod";
import { VisaPreparationError } from "./catalog";
import { readVisaCatalog } from "./store";
import { reconcileVisaProgressNotices } from "./progressNotices";

export async function readVisaWorkflow(client: PoolClient, tenant: string) {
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
  if(Object.values(document.cases).some(item=>item.application.recordBinding)){
    const {document:catalog}=await readVisaCatalog(client,tenant);
    reconcileVisaProgressNotices(document,catalog,new Date().toISOString());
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
  return revision;
}
