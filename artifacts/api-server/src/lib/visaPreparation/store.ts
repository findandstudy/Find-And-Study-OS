import { pool } from "@workspace/db";
import type { PoolClient } from "pg";
import { z } from "zod/v4";
import type { VisaCatalog } from "@workspace/api-zod";
import { workPipelineEnvironmentAllowed } from "../workPipelineEnvironment";
import { emptyVisaCatalog, VisaPreparationError } from "./catalog";

export function visaPreparationScope(env: NodeJS.ProcessEnv): string | null {
  if (env.EMAIL_DELIVERY_DISABLED !== "true" || !workPipelineEnvironmentAllowed(env)) return null;
  const tenant = z.uuid().safeParse(env.WORK_PIPELINES_TENANT_ID);
  return tenant.success ? tenant.data : null;
}

export async function visaTransaction<T>(
  run: (client: PoolClient, tenant: string) => Promise<T>,
): Promise<T> {
  const tenant = visaPreparationScope(process.env);
  if (!tenant) throw new VisaPreparationError(404, "not_available");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const identity = (await client.query<{ name: string; role: string; port: number }>(
      "SELECT current_database() AS name, current_user AS role, inet_server_port() AS port",
    )).rows[0];
    const expected = process.env.WORK_PIPELINES_ENV === "staging" ? "fasos_staging" : "fasos_apply_local";
    if (identity?.name !== expected || identity.role !== "fas_app" || identity.port !== (expected === "fasos_staging" ? 5432 : 5433)) {
      throw new VisaPreparationError(503, "not_available");
    }
    await client.query("SELECT set_config('app.visa_preparation_tenant', $1, true)", [tenant]);
    await client.query("SET LOCAL statement_timeout = '5s'");
    const result = await run(client, tenant);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function readVisaCatalog(client: PoolClient, tenant: string) {
  const result = await client.query<{ revision: number; document: VisaCatalog }>(
    "SELECT revision, document FROM visa_preparation.catalogs WHERE tenant_id = $1", [tenant],
  );
  return result.rows[0] ?? { revision: 0, document: emptyVisaCatalog() };
}

export async function writeVisaCatalog(
  client: PoolClient, tenant: string, expected: number, document: VisaCatalog,
): Promise<number> {
  const json = JSON.stringify(document);
  if (Buffer.byteLength(json) > 4 * 1024 * 1024) throw new VisaPreparationError(422, "catalog_limit");
  const values = [tenant, json, expected];
  const result = expected === 0
    ? await client.query(`INSERT INTO visa_preparation.catalogs (tenant_id, document, revision)
        SELECT $1, $2::jsonb, 1 WHERE $3::integer = 0 ON CONFLICT DO NOTHING RETURNING revision`, values)
    : await client.query(`UPDATE visa_preparation.catalogs SET document = $2::jsonb, revision = revision + 1
        WHERE tenant_id = $1 AND revision = $3 RETURNING revision`, values);
  if (!result.rowCount) throw new VisaPreparationError(409, "stale_revision");
  return Number(result.rows[0].revision);
}
