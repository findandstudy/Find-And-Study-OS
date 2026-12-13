import type { NextFunction, Request, Response } from "express";
import { isStaffRole, STAFF_ROLES } from "@workspace/roles";
import {
  agentBranchesTable, agentsTable, applicationsTable, companyContractsTable, db, leadsTable,
  signedContractsTable, signingSessionsTable, studentsTable, universitiesTable, universityContractsTable, usersTable,
} from "@workspace/db";
import { and, eq, inArray, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { getVisibleBranchIds } from "./branchScope";
import { boundSignature } from "./signedArtifactScope";
import { getEffectivePermissionSet } from "./permissions";

type Actor = { id: number; role: string; branchId?: number | null; effectivePermissions?: string[] };

export function privateSession(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "private, no-store");
  if (!req.user || req.apiTokenAuth || req.impersonatedSession) {
    res.status(403).json({ error: "A direct user session is required" });
    return;
  }
  next();
}

export function contractStaff(req: Request, res: Response, next: NextFunction) {
  privateSession(req, res, () => {
    if (!req.user || !isStaffRole(req.user.role)) {
      res.status(403).json({ error: "Staff access required" });
      return;
    }
    next();
  });
}

// Notification recipients do not confer access. A branch-bound employee needs a
// common branch with the current uploader, or ownership of the record.
export function managedContractScope(user: Actor, uploadedBy: AnyColumn): SQL {
  if (user.role === "super_admin") return sql`true`;
  if (!isStaffRole(user.role)) return sql`false`;
  return or(eq(uploadedBy, user.id), inArray(uploadedBy,
    db.select({ id: usersTable.id }).from(usersTable).where(and(
      isNull(usersTable.deletedAt), eq(usersTable.isActive, true),
      sql`${usersTable.branchId} = (select actor.branch_id from users actor
        where actor.id = ${user.id} and actor.is_active and actor.deleted_at is null)`,
    )),
  ))!;
}

export function recordScope(
  table: typeof studentsTable | typeof leadsTable | typeof applicationsTable,
  userId: number, branches: number[] | null, grants: ReadonlySet<string>,
): SQL {
  return and(
    isNull(table.deletedAt),
    branches === null ? undefined : inArray(table.branchId, branches),
    branches === null || grants.has("records.view_others") ? undefined :
      or(eq(table.assignedToId, userId), grants.has("records.view_unassigned") ? isNull(table.assignedToId) : undefined),
    branches !== null && !grants.has("records.view_unassigned") ? sql`${table.assignedToId} is not null` : undefined,
  )!;
}

export async function contractScope(user: Actor, locked?: {
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0];
  grants: ReadonlySet<string>;
}) {
  const branches = locked
    ? (user.role === "super_admin" ? null : user.branchId ? [user.branchId] : [])
    : await getVisibleBranchIds(user.id, user.role, user);
  const grants = locked?.grants ?? await getEffectivePermissionSet(user);
  const agents = db.select({ id: agentsTable.id }).from(agentsTable)
    .innerJoin(agentBranchesTable, eq(agentBranchesTable.agentId, agentsTable.id))
    .where(and(isNull(agentsTable.deletedAt), inArray(agentBranchesTable.branchId, branches ?? [])));

  function subject(type: SQL, id: SQL): SQL {
    const eligible = (key: string, table: typeof studentsTable | typeof leadsTable | typeof applicationsTable) =>
      grants.has(key) ? sql`${id} in (${db.select({ id: table.id }).from(table)
        .where(recordScope(table, user.id, branches, grants))})` : sql`false`;
    return sql`(
      (${type} is null and ${id} is null) or ${type} = 'other'
      or (${type} = 'agent' and ${id} in (${agents}))
      or (${type} = 'student' and ${eligible("students.view", studentsTable)})
      or (${type} = 'lead' and ${eligible("leads.view", leadsTable)})
      or (${type} = 'application' and ${eligible("applications.view", applicationsTable)})
      or (${type} = 'company' and ${grants.has("company_contracts.view")} and ${id} in
        (${db.select({ id: companyContractsTable.id }).from(companyContractsTable)
          .where(and(isNull(companyContractsTable.deletedAt), managedContractScope(user, companyContractsTable.uploadedByUserId)))}))
      or (${type} = 'university' and ${grants.has("university_contracts.view")} and ${id} in
        (${db.select({ id: universitiesTable.id }).from(universitiesTable)}))
    )`;
  }

  function predicate(table: typeof signedContractsTable | typeof signingSessionsTable): SQL {
    if (!isStaffRole(user.role)) return sql`false`;
    if (branches === null) return sql`true`;
    const owned = table === signingSessionsTable
      ? eq(signingSessionsTable.createdByUserId, user.id)
      : inArray(signedContractsTable.signingSessionId, db.select({ id: signingSessionsTable.id })
        .from(signingSessionsTable).where(and(eq(signingSessionsTable.createdByUserId, user.id),
          isNull(signingSessionsTable.agentId), eq(signingSessionsTable.status, "signed"))));
    return and(
      or(inArray(table.agentId, agents), and(isNull(table.agentId), owned)),
      subject(sql`${table.subjectType}`, sql`${table.subjectId}`),
    )!;
  }

  async function accepts(input: { subjectType: string | null; subjectId: number | null }) {
    if (!isStaffRole(user.role)) return false;
    if (branches === null || !input.subjectType) return true;
    const [actor] = await (locked?.tx ?? db).select({ id: usersTable.id }).from(usersTable).where(and(
      eq(usersTable.id, user.id), eq(usersTable.role, user.role), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
      subject(sql`${input.subjectType}::text`, sql`${input.subjectId}::integer`),
    ));
    return !!actor;
  }

  return { sessions: predicate(signingSessionsTable), signed: and(predicate(signedContractsTable), boundSignature)!, accepts };
}

export async function allowedContractRecipients(user: Actor, ids: number[] | undefined,
  tx?: Parameters<Parameters<typeof db.transaction>[0]>[0]): Promise<boolean> {
  if (!ids?.length) return true;
  if (ids.length > 500) return false;
  const branches = tx
    ? (user.role === "super_admin" ? null : user.branchId ? [user.branchId] : [])
    : await getVisibleBranchIds(user.id, user.role, user);
  const query = (tx ?? db).select({ id: usersTable.id }).from(usersTable).where(and(
    inArray(usersTable.id, ids), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
    inArray(usersTable.role, STAFF_ROLES),
    branches === null ? undefined : or(eq(usersTable.id, user.id), inArray(usersTable.branchId, branches)),
  )).orderBy(usersTable.id);
  const rows = await (tx ? query.for("share") : query);
  return rows.length === ids.length;
}

/** Notifications can be read after a transfer. Reapply the current list policy at dispatch and read time. */
export async function canReceiveContractNotice(user: Actor, event: string, id: unknown): Promise<boolean> {
  if (!isStaffRole(user.role) || typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || id > 2147483647) return false;
  const grants = await getEffectivePermissionSet(user);
  if (event === "contract.sent" || event === "contract.signed") {
    const scope = await contractScope({ ...user, effectivePermissions: Array.from(grants) });
    if (event === "contract.signed") {
      if (!grants.has("contracts.view")) return false;
      const [record] = await db.select({ id: signedContractsTable.id }).from(signedContractsTable)
        .where(and(eq(signedContractsTable.id, id), scope.signed));
      return !!record;
    }
    const t = signingSessionsTable;
    const [session] = await db.select({ mode: t.mode }).from(t).where(and(eq(t.id, id), scope.sessions));
    return session?.mode === "self_fill" ? grants.has("self_fill_links.view")
      : session?.mode === "admin_driven" && grants.has("contracts.view");
  }
  const company = /^company_contract\.(expiring|expired)$/.test(event);
  if (!company && !/^university_contract\.(expiring|expired)$/.test(event)) return false;
  if (!grants.has(company ? "company_contracts.view" : "university_contracts.view")) return false;
  const t = company ? companyContractsTable : universityContractsTable;
  const [record] = await db.select({ id: t.id }).from(t)
    .where(and(eq(t.id, id), isNull(t.deletedAt), managedContractScope(user, t.uploadedByUserId)));
  return !!record;
}
