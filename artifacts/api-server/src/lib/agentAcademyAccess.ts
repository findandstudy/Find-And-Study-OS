import { agentsTable, db, usersTable } from "@workspace/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { resolveAgentFeatures } from "./agentFeatures";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type AcademyAgent = Pick<typeof agentsTable.$inferSelect, "id" | "userId">;

/** Only the current, active agency login may receive its persisted plan grant.
 * Initialization preserves an explicit decision. Replacement is reserved for
 * the existing administrator entitlement-edit transaction. */
export async function syncAgentAcademyPermission(tx: Tx, agent: AcademyAgent, mode: "initialize" | "replace" = "initialize") {
  if (!agent.userId) return;
  const [current] = await tx.select({
    planTier: agentsTable.planTier, featureOverrides: agentsTable.featureOverrides,
    status: agentsTable.status, accessTier: agentsTable.accessTier,
  }).from(agentsTable).where(and(
    eq(agentsTable.id, agent.id), eq(agentsTable.userId, agent.userId), isNull(agentsTable.deletedAt),
  )).for("share");
  if (!current || current.status !== "active" || current.accessTier !== "full") return;
  const enabled = resolveAgentFeatures(current.planTier, current.featureOverrides).academy;
  const overrides = sql`coalesce(${usersTable.permissionOverrides}, '{}'::jsonb)`;
  await tx.update(usersTable).set({
    permissionOverrides: sql`${overrides} || ${JSON.stringify({ "academy.access": enabled })}::jsonb`,
  }).where(and(
    eq(usersTable.id, agent.userId), inArray(usersTable.role, ["agent", "sub_agent"]),
    eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
    sql`jsonb_typeof(${overrides}) = 'object'`,
    mode === "replace" ? undefined : sql`NOT (${overrides} ? 'academy.access')`,
  ));
}
