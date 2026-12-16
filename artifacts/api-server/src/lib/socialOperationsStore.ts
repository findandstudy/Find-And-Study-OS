import type { Request } from "express";
import { discardAfterRollback } from "./rollbackConnection";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";
import { isStaffRole } from "./roles";
import { DrizzleQueryError } from "drizzle-orm";
import {
  resolveSocialOperationsConfiguration,
  type SocialOperationsMode,
} from "./socialOperationsContract";

export { nextSocialId, socialHash } from "./socialOperationsContract";
import { nextSocialId, socialHash } from "./socialOperationsContract";

const ROLE_RE = /^[a-z_][a-z0-9_]{0,62}$/;

export type SocialOperationsContext = {
  tenantId: string;
  organizationId: string;
  legacyUserId: number;
  mode: Exclude<SocialOperationsMode, "off">;
};

export type SocialReceiptResult = Record<string, unknown>;

export async function findSocialOperationReplay(
  client: PoolClient,
  context: SocialOperationsContext,
  requestKey: string,
  operation: string,
  payload: unknown,
): Promise<SocialReceiptResult | null> {
  const receipt = await client.query<{
    payload_sha256: string;
    actor_legacy_user_id: number;
    operation: string;
    result_sha256: string;
    result: SocialReceiptResult;
  }>(
    `SELECT actor_legacy_user_id,operation,payload_sha256,result,result_sha256 FROM social_operation_receipts
     WHERE tenant_id=$1 AND organization_id=$2 AND request_key=$3`,
    [context.tenantId, context.organizationId, requestKey],
  );
  if (receipt.rowCount !== 1) return null;
  const proof = receipt.rows[0];
  if (proof.actor_legacy_user_id !== context.legacyUserId || !operation || proof.operation !== operation ||
      proof.payload_sha256 !== socialHash(payload) || proof.result_sha256 !== socialHash(proof.result))
    throw new Error("SOCIAL_IDEMPOTENCY_CONFLICT");
  return { ...receipt.rows[0].result, replay: true };
}

export async function appendSocialOperationReceipt(
  client: PoolClient,
  context: SocialOperationsContext,
  input: {
    operation: string;
    entityType: string;
    entityId: string;
    requestKey: string;
    payload: unknown;
    result: SocialReceiptResult;
  },
): Promise<void> {
  const serializedResult = JSON.stringify(input.result);
  if (Buffer.byteLength(serializedResult, "utf8") > 30_000)
    throw new Error("SOCIAL_RECEIPT_RESULT_TOO_LARGE");
  await client.query(
    `INSERT INTO social_operation_receipts
       (id,tenant_id,organization_id,actor_legacy_user_id,operation,entity_type,entity_id,request_key,payload_sha256,result,result_sha256)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,
    [
      nextSocialId(),
      context.tenantId,
      context.organizationId,
      context.legacyUserId,
      input.operation,
      input.entityType,
      input.entityId,
      input.requestKey,
      socialHash(input.payload),
      serializedResult,
      socialHash(input.result),
    ],
  );
}

export function socialOperationsConfiguration(): {
  enabled: boolean;
  mode: SocialOperationsMode;
  reason: string | null;
} {
  return resolveSocialOperationsConfiguration({
    configuredMode: process.env.SOCIAL_OPERATIONS_V1_MODE,
    nodeEnv: process.env.NODE_ENV,
    tenantId: process.env.SOCIAL_OPERATIONS_TENANT_ID,
    organizationId: process.env.SOCIAL_OPERATIONS_ORGANIZATION_ID,
  });
}

type SocialPermission = "social.view" | "social.manage" | "social.approve";

// The DB context binds the organization. The interactive caller must also
// hold the live route permission and the same direct session at commit.
export async function withSocialRequest<T>(req: Request, permission: SocialPermission,
  operation: (client: PoolClient, context: SocialOperationsContext) => Promise<T>,
) {
  const user = req.user;
  if (!user || !isStaffRole(user.role) || req.impersonatedSession || req.apiTokenAuth || req.headers.authorization !== undefined)
    throw new Error("SOCIAL_ACCESS_DENIED");
  const { lockInteractiveActor, WriteAuthorityChanged } = await import("./writeAuthority");
  const { crmRequired, tenant, organization } = await import("./crmCeiling");
  return retrySocialContext(true, user.id, permission === "social.view" ? "read" : "manage", async (client, context) => {
    const check = async () => {
      if (req.aborted || req.user !== user || context.legacyUserId !== user.id ||
          (crmRequired() && (context.tenantId !== tenant || context.organizationId !== organization)))
        throw new Error("SOCIAL_ACCESS_DENIED");
      try {
        const { permissions } = await lockInteractiveActor(client, req);
        if (!permissions.has(permission)) throw new WriteAuthorityChanged();
      } catch (error) {
        if (error instanceof WriteAuthorityChanged) throw new Error("SOCIAL_ACCESS_DENIED");
        throw error;
      }
    };
    await check();
    const result = await operation(client, context);
    await check();
    return result;
  });
}

// A reviewer cannot turn a former user's draft into an executable operation.
// Rejections stay available for cleanup. No login session is issued to the maker.
export async function requireSocialMaker(client: PoolClient, context: SocialOperationsContext, makerId: number) {
  const deny = () => new Error("SOCIAL_ACCESS_DENIED");
  if (!Number.isSafeInteger(makerId) || makerId <= 0 || context.legacyUserId === makerId ||
      context.mode !== "manage") throw deny();
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { eq, isNull, and } = await import("drizzle-orm");
  const { usersTable, branchesTable, rolesTable, DEFAULT_ROLE_PERMISSIONS } = await import("@workspace/db");
  const { crmRequired, crmKeys, crmLoginAccess, tenant, organization } = await import("./crmCeiling");
  const tx = drizzle(client);
  const [maker] = await tx.select().from(usersTable).where(eq(usersTable.id, makerId)).for("share");
  if (!maker?.isActive || maker.deletedAt || !maker.emailVerified || !isStaffRole(maker.role) ||
      maker.managingAgentId != null) throw deny();
  if (maker.branchId != null) {
    const [branch] = await tx.select({ id: branchesTable.id }).from(branchesTable)
      .where(and(eq(branchesTable.id, maker.branchId), isNull(branchesTable.archivedAt))).for("share");
    if (!branch) throw deny();
  } else if (maker.role !== "super_admin") throw deny();
  if (crmRequired()) {
    if (context.tenantId !== tenant || context.organizationId !== organization) throw deny();
    const current = await crmLoginAccess(tx, maker, false);
    if (current?.accessMode !== "approved" || !current.permissions.includes("social.manage")) throw deny();
  } else {
    const [role] = await tx.select({ grants: rolesTable.permissions }).from(rolesTable)
      .where(eq(rolesTable.name, maker.role)).for("share");
    if ((!role && !Object.hasOwn(DEFAULT_ROLE_PERMISSIONS, maker.role) && maker.role !== "super_admin") ||
        (role && !Array.isArray(role.grants)) || !crmKeys(maker, role?.grants).grants.includes("social.manage")) throw deny();
  }
}

export function socialWorkerScopeMatches(context: Pick<SocialOperationsContext, "tenantId"|"organizationId">) {
  return context.tenantId === process.env.SOCIAL_OPERATIONS_TENANT_ID?.toLowerCase()
    && context.organizationId === process.env.SOCIAL_OPERATIONS_ORGANIZATION_ID?.toLowerCase();
}

async function runSocialOperationsContext<T>(
  interactive: boolean,
  legacyUserId: number,
  requiredMode: "read" | "manage",
  operation: (
    client: PoolClient,
    context: SocialOperationsContext,
  ) => Promise<T>,
): Promise<T> {
  if (!Number.isSafeInteger(legacyUserId) || legacyUserId <= 0)
    throw new Error("social_user_invalid");
  const state = socialOperationsConfiguration();
  if (!state.enabled || state.mode === "off")
    throw new Error(state.reason ?? "SOCIAL_OPERATIONS_DISABLED");
  if (requiredMode === "manage" && state.mode !== "manage")
    throw new Error("SOCIAL_OPERATIONS_READ_ONLY");
  const { crmRequired, tenant, organization } = await import("./crmCeiling");
  const enforced = crmRequired();
  const tenantId = enforced ? tenant : process.env.SOCIAL_OPERATIONS_TENANT_ID!.toLowerCase();
  const organizationId = enforced ? organization : process.env.SOCIAL_OPERATIONS_ORGANIZATION_ID!.toLowerCase();
  if (!interactive && !socialWorkerScopeMatches({ tenantId, organizationId }))
    throw new Error("SOCIAL_WORKER_SCOPE_MISMATCH");
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query("SET LOCAL statement_timeout = '8000ms'");
    await client.query("SET LOCAL lock_timeout = '2500ms'");
    await client.query(
      "SET LOCAL idle_in_transaction_session_timeout = '12000ms'",
    );
    if (process.env.NODE_ENV === "production") {
      const expectedRole = process.env.SOCIAL_OPERATIONS_DB_EXECUTOR_ROLE;
      if (!expectedRole || !ROLE_RE.test(expectedRole))
        throw new Error("SOCIAL_OPERATIONS_EXECUTOR_CONFIGURATION_MISSING");
      const identity = await client.query<{
        current_user: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(`
        SELECT current_user, rol.rolsuper, rol.rolbypassrls FROM pg_roles rol WHERE rol.rolname = current_user
      `);
      if (
        identity.rowCount !== 1 ||
        identity.rows[0].current_user !== expectedRole ||
        identity.rows[0].rolsuper ||
        identity.rows[0].rolbypassrls
      ) {
        throw new Error("SOCIAL_OPERATIONS_EXECUTOR_IDENTITY_INVALID");
      }
    }
    const settings = await client.query<{
      tenant_id: string;
      organization_id: string;
      legacy_user_id: string;
    }>(
      `
      SELECT set_config('app.tenant_id', $1, true) AS tenant_id,
             set_config('app.organization_id', $2, true) AS organization_id,
             set_config('app.legacy_user_id', $3, true) AS legacy_user_id
    `,
      [tenantId, organizationId, String(legacyUserId)],
    );
    if (
      settings.rowCount !== 1 ||
      settings.rows[0].tenant_id !== tenantId ||
      settings.rows[0].organization_id !== organizationId ||
      settings.rows[0].legacy_user_id !== String(legacyUserId)
    ) {
      throw new Error("SOCIAL_OPERATIONS_CONTEXT_NOT_SET");
    }
    // Shared by the SELECT-only worker and HTTP callers. SERIALIZABLE protects the
    // scope snapshot. Interactive actor locks belong to withSocialRequest only.
    const authority = await client.query(
      `
      SELECT 1
      FROM organizations organization
      JOIN tenants tenant ON tenant.id = organization.tenant_id
      JOIN users actor ON actor.id = $3 AND actor.is_active = true AND actor.deleted_at IS NULL
      WHERE organization.tenant_id = $1 AND organization.id = $2
        AND organization.status = 'ACTIVE' AND tenant.status = 'ACTIVE'
    `,
      [tenantId, organizationId, legacyUserId],
    );
    if (authority.rowCount !== 1)
      throw new Error("SOCIAL_OPERATIONS_SCOPE_UNAVAILABLE");
    const context: SocialOperationsContext = {
      tenantId,
      organizationId,
      legacyUserId,
      mode: state.mode,
    };
    const result = await operation(client, context);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    discard = await discardAfterRollback(client);
    throw error;
  } finally {
    client.release(discard);
  }
}

function retryableTransactionError(error: unknown): boolean {
  // A query executed by Drizzle wraps the original pg error in cause. A
  // concurrent session touch can defeat FOR SHARE under SERIALIZABLE. Retry
  // only aborted database transactions, with fresh actor and permission checks.
  const pg = error instanceof DrizzleQueryError
    ? error.cause : error;
  const code = (pg as { code?: unknown } | null)?.code;
  return code === "40001" || code === "40P01";
}

export function withSocialOperationsContext<T>(userId: number, mode: "read"|"manage",
  operation: (client: PoolClient, context: SocialOperationsContext) => Promise<T>) {
  return retrySocialContext(false, userId, mode, operation);
}
async function retrySocialContext<T>(
  interactive: boolean,
  legacyUserId: number,
  requiredMode: "read" | "manage",
  operation: (
    client: PoolClient,
    context: SocialOperationsContext,
  ) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await runSocialOperationsContext(
        interactive,
        legacyUserId,
        requiredMode,
        operation,
      );
    } catch (error) {
      if (!retryableTransactionError(error) || attempt === 3) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, 10 * 2 ** (attempt - 1)),
      );
    }
  }
  throw new Error("SOCIAL_TRANSACTION_RETRY_EXHAUSTED");
}
