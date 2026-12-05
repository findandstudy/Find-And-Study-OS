import { eq } from "drizzle-orm";
import { db, agentsTable } from "@workspace/db";
import { isAgentRole } from "./roles";
type Executor = Pick<typeof db, "select">;
/** Read visibility may be cached; mutating commands recheck current agency
 * membership/status under the same transaction as the application write.
 */
export async function currentApplicationAgencyAuthority(executor: Executor, actor: {
    id: number;
    role: string;
    managingAgentId: number | null;
}, studentAgentId: number | null): Promise<number | null> {
    if (!isAgentRole(actor.role))
        return null;
    const projection = { id: agentsTable.id, parentAgentId: agentsTable.parentAgentId, status: agentsTable.status, deletedAt: agentsTable.deletedAt };
    const [ownAgency] = await executor.select(projection).from(agentsTable)
        .where(actor.role === "agent_staff" ? eq(agentsTable.id, actor.managingAgentId ?? -1) : eq(agentsTable.userId, actor.id)).for("share");
    if (!ownAgency || ownAgency.deletedAt || ownAgency.status !== "active")
        throw Object.assign(new Error("Current agency authority is unavailable"), { status: 403 });
    const [studentAgency] = studentAgentId == null ? [] : await executor.select(projection).from(agentsTable).where(eq(agentsTable.id, studentAgentId)).for("share");
    const parentMaySeeChild = !ownAgency.parentAgentId && (actor.role === "agent" || actor.role === "agent_staff");
    if (!studentAgency || studentAgency.deletedAt || studentAgency.status !== "active" || (studentAgency.id !== ownAgency.id && !(parentMaySeeChild && studentAgency.parentAgentId === ownAgency.id))) {
        throw Object.assign(new Error("Current agency cannot access this student"), { status: 403 });
    }
    return ownAgency.id;
}
