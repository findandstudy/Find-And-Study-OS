import { and, eq, isNull } from "drizzle-orm";
import { db, agentsTable } from "@workspace/db";
import { activeAgencyBranches } from "./branchAssignment";
import { isAgentRole } from "./roles";
type Executor = Pick<typeof db, "select">;
/** Read visibility may be cached; mutating commands recheck current agency
 * membership/status under the same transaction as the application write.
 */
export async function currentApplicationAgencyAuthority(executor: Executor, actor: {
    id: number;
    role: string;
    managingAgentId: number | null;
}, studentAgentId: number | null, branchId: number | null): Promise<number | null> {
    if (!isAgentRole(actor.role))
        return null;
    const projection = { id: agentsTable.id, parentAgentId: agentsTable.parentAgentId, accessTier: agentsTable.accessTier, status: agentsTable.status, deletedAt: agentsTable.deletedAt };
    const [ownAgency, duplicate] = await executor.select(projection).from(agentsTable)
        .where(and(isNull(agentsTable.deletedAt), actor.role === "agent_staff"
            ? eq(agentsTable.id, actor.managingAgentId ?? -1) : eq(agentsTable.userId, actor.id))).limit(2).for("share");
    if (!ownAgency || duplicate || ownAgency.deletedAt || ownAgency.status !== "active" || ownAgency.accessTier !== "full" ||
        (actor.role === "agent" && ownAgency.parentAgentId != null) || (actor.role === "sub_agent" && !ownAgency.parentAgentId))
        throw Object.assign(new Error("Current agency authority is unavailable"), { status: 403 });
    if (ownAgency.parentAgentId != null) {
        const [parent] = await executor.select(projection).from(agentsTable)
            .where(eq(agentsTable.id, ownAgency.parentAgentId)).for("share");
        if (!parent || parent.deletedAt || parent.parentAgentId != null || parent.status !== "active" ||
            parent.accessTier !== "full" || !branchId || !(await activeAgencyBranches(executor, parent.id)).includes(branchId))
            throw Object.assign(new Error("Current agency authority is unavailable"), { status: 403 });
    }
    const [studentAgency] = studentAgentId == null ? [] : await executor.select(projection).from(agentsTable).where(eq(agentsTable.id, studentAgentId)).for("share");
    const parentMaySeeChild = !ownAgency.parentAgentId && (actor.role === "agent" || actor.role === "agent_staff");
    if (!studentAgency || studentAgency.accessTier !== "full" || studentAgency.deletedAt || studentAgency.status !== "active" || (studentAgency.id !== ownAgency.id && !(parentMaySeeChild && studentAgency.parentAgentId === ownAgency.id))) {
        throw Object.assign(new Error("Current agency cannot access this student"), { status: 403 });
    }
    if (!branchId || !(await activeAgencyBranches(executor, ownAgency.id)).includes(branchId)
        || (ownAgency.id !== studentAgency.id && !(await activeAgencyBranches(executor, studentAgency.id)).includes(branchId))) {
        throw Object.assign(new Error("Agency branch unavailable"), { status: 403 });
    }
    return ownAgency.id;
}
