import type { Request } from "express";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, applicationsTable as apps } from "@workspace/db";
import { getEffectivePermissionSet } from "./permissions";
import { staffCommandScope } from "./applicationWriteScope";
import { lockWriteActor, WriteAuthorityChanged } from "./writeAuthority";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const fields = {
  id: apps.id, studentId: apps.studentId, branchId: apps.branchId, agentId: apps.agentId,
  assignedToId: apps.assignedToId, universityId: apps.universityId, universityName: apps.universityName,
  programId: apps.programId, stage: apps.stage,
};
const required = ["applications.view", "applications.edit"];

// A routing hint, actor ID or a trigger event never proves who owns a
// dossier. Lock the live student, office and both agency links on commit.
function subject(lock: boolean) {
  return sql`exists (
    select 1 from students s join branches b on b.id=s.branch_id and b.archived_at is null
    where s.id=${apps.studentId} and s.branch_id=${apps.branchId} and s.deleted_at is null
      and s.agent_id is not distinct from ${apps.agentId}
      and (s.agent_id is null or exists (
        select 1 from agents ag join agent_branches ab on ab.agent_id=ag.id and ab.branch_id=b.id
        where ag.id=s.agent_id and ag.deleted_at is null and ag.status='active' and ag.access_tier='full'
          and (ag.parent_agent_id is null or exists (
            select 1 from agents parent join agent_branches pb on pb.agent_id=parent.id and pb.branch_id=b.id
            where parent.id=ag.parent_agent_id and parent.deleted_at is null and parent.parent_agent_id is null
              and parent.status='active' and parent.access_tier='full'
            ${lock ? sql`for share of parent,pb` : sql``}))
        ${lock ? sql`for share of ag,ab` : sql``}))
    ${lock ? sql`for share of s,b` : sql``})`;
}

export async function portalQueueTarget(id: number, command: Request | "automatic") {
  let scope;
  if (command !== "automatic") {
    const user = command.user!;
    const grants = await getEffectivePermissionSet(user);
    if (command.impersonatedSession || command.apiTokenAuth || required.some(key => !grants.has(key))) {
      throw new WriteAuthorityChanged();
    }
    scope = staffCommandScope(user, grants);
  }
  const [app] = await db.select(fields).from(apps)
    .where(and(eq(apps.id,id),isNull(apps.deletedAt),subject(false),scope));
  return app;
}

export async function lockQueueTarget(tx: Tx, target: Awaited<ReturnType<typeof portalQueueTarget>>, command: Request | "automatic") {
  const scope = command === "automatic" ? undefined :
    staffCommandScope(command.user!, await lockWriteActor(tx, command, required), true);
  const [row] = await tx.select(fields).from(apps)
    .where(and(eq(apps.id,target.id),isNull(apps.deletedAt),subject(true),scope)).for("update");
  if (!row || (Object.keys(fields) as Array<keyof typeof fields>).some(key => target[key] !== row[key])) {
    throw new WriteAuthorityChanged();
  }
}
