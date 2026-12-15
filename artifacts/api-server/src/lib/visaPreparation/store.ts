import { discardAfterRollback } from "../rollbackConnection";
import { pool } from "@workspace/db";
import type { PoolClient } from "pg";
import {
  VISA_MAX_CATALOG_BYTES,
  VISA_MAX_ROWS,
  visaCatalogRows,
} from "./limits";
import { z } from "zod/v4";
import type { VisaCatalog } from "@workspace/api-zod";
import { workPipelineEnvironmentAllowed, workNamespaceMatches } from "../workPipelineEnvironment";
import { validStagingMailMode } from "../stagingRuntime";
import { emptyVisaCatalog, VisaPreparationError } from "./catalog";

export function visaPreparationScope(env: NodeJS.ProcessEnv): string | null {
  if (
    !validStagingMailMode(env) ||
    !(
      workPipelineEnvironmentAllowed(env) ||
      visaDisposableWorkflowEnvironment(env)
    )
  )
    return null;
  const tenant = z.uuid().safeParse(env.WORK_PIPELINES_TENANT_ID);
  return tenant.success && workNamespaceMatches(env) ? tenant.data : null;
}

/** Exact separate disposable DB/port; never accepts arbitrary local targets or
 * changes the existing 5433 runtime and never enables production. */
export function visaDisposableWorkflowEnvironment(
  env: NodeJS.ProcessEnv,
): boolean {
  try {
    const url = new URL(env.DATABASE_URL ?? "invalid:");
    return (
      env.NODE_ENV === "test" &&
      !env.WORK_PIPELINES_ENV &&
      env.VISA_TEST_FIXTURE === "disposable_workflow" &&
      env.ALLOW_LIVE_INTEGRATIONS === "false" &&
      env.EMAIL_DELIVERY_DISABLED === "true" &&
      env.BACKGROUND_JOBS_ENABLED === "false" &&
      ["postgres:", "postgresql:"].includes(url.protocol) &&
      url.hostname === "127.0.0.1" &&
      url.port === "5437" &&
      url.pathname === "/fasos_visa_workflow_test" &&
      url.username === "fas_app" &&
      !url.search
    );
  } catch {
    return false;
  }
}

// A pooled connection can serve different tenants over its lifetime. Only
// the current guarded callback is allowed to use a catalogue or workflow store.
const activeVisaTransactions = new WeakMap<PoolClient, string>();
export function assertVisaTransaction(client: PoolClient, tenant: string) {
  if (!tenant || activeVisaTransactions.get(client) !== tenant)
    throw new VisaPreparationError(403, "visa_scope_mismatch");
}

export async function visaTransaction<T>(
  run: (client: PoolClient, tenant: string) => Promise<T>,
): Promise<T> {
  const tenant = visaPreparationScope(process.env);
  if (!tenant) throw new VisaPreparationError(404, "not_available");
  let discardConnection = false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const identity = (
      await client.query<{ name: string; role: string; port: number }>(
        "SELECT current_database() AS name, current_user AS role, inet_server_port() AS port",
      )
    ).rows[0];
    const disposable = visaDisposableWorkflowEnvironment(process.env);
    const expected = disposable
      ? "fasos_visa_workflow_test"
      : process.env.WORK_PIPELINES_ENV === "staging"
        ? "fasos_staging"
        : "fasos_apply_local";
    if (
      identity?.name !== expected ||
      identity.role !== "fas_app" ||
      identity.port !==
        (disposable ? 5437 : expected === "fasos_staging" ? 5432 : 5433)
    ) {
      throw new VisaPreparationError(503, "not_available");
    }
    if (
      disposable &&
      !(
        await client.query(
          "SELECT to_regclass('public.visa_test_marker') IS NOT NULL AS valid",
        )
      ).rows[0]?.valid
    )
      throw new VisaPreparationError(503, "not_available");
    await client.query(
      "SELECT set_config('app.visa_preparation_tenant', $1, true)",
      [tenant],
    );
    await client.query("SET LOCAL statement_timeout = '5s'");
    // Source publication and workflow decisions share the same short tenant
    // corridor. A source cannot change between final checks and commit.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('visa-preparation:' || $1, 0))",
      [tenant],
    );
    activeVisaTransactions.set(client, tenant);
    try {
      const result = await run(client, tenant);
      await client.query("COMMIT");
      return result;
    } finally {
      activeVisaTransactions.delete(client);
    }
  } catch (error) {
    discardConnection = await discardAfterRollback(client);
    throw error;
  } finally {
    client.release(discardConnection);
  }
}

export async function readVisaCatalog(client: PoolClient, tenant: string) {
  assertVisaTransaction(client, tenant);
  const result = await client.query<{
    revision: number;
    document: VisaCatalog;
  }>(
    "SELECT revision, document FROM visa_preparation.catalogs WHERE tenant_id = $1",
    [tenant],
  );
  return result.rows[0] ?? { revision: 0, document: emptyVisaCatalog() };
}

export async function writeVisaCatalog(
  client: PoolClient,
  tenant: string,
  expected: number,
  document: VisaCatalog,
): Promise<number> {
  assertVisaTransaction(client, tenant);
  if (!Number.isSafeInteger(expected) || expected < 0) throw new VisaPreparationError(409, "stale_revision");
  const json = JSON.stringify(document);
  if (
    Buffer.byteLength(json) > VISA_MAX_CATALOG_BYTES ||
    visaCatalogRows(document) > VISA_MAX_ROWS
  )
    throw new VisaPreparationError(422, "catalog_limit");
  const values = [tenant, json, expected];
  const result =
    expected === 0
      ? await client.query(
          `INSERT INTO visa_preparation.catalogs (tenant_id, document, revision)
        SELECT $1, $2::jsonb, 1 WHERE $3::integer = 0 ON CONFLICT DO NOTHING RETURNING revision`,
          values,
        )
      : await client.query(
          `UPDATE visa_preparation.catalogs SET document = $2::jsonb, revision = revision + 1
        WHERE tenant_id = $1 AND revision = $3 RETURNING revision`,
          values,
        );
  if (!result.rowCount) throw new VisaPreparationError(409, "stale_revision");
  return Number(result.rows[0].revision);
}
