import { alias, PgDialect } from "drizzle-orm/pg-core";
import { commissionsTable, serviceFeesTable, financialTransactionsTable } from "@workspace/db";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { getAgentRecord } from "./agentVisibility";
import { isAgentRole, isStaffRole } from "./roles";

export type FinanceActor = { id: number; role: string; branchId?: number | null };
type Viewer = FinanceActor | { agencyId: number };
type LedgerReferences = {
  studentId: SQLWrapper;
  applicationId?: SQLWrapper;
  agentId?: SQLWrapper;
  subAgentId?: SQLWrapper;
  staffUserId?: SQLWrapper;
  userId?: SQLWrapper; // staff_commissions payee
};

const share = (lock: boolean) => lock ? sql`for share` : sql``;

// The caller still enforces action permissions and, for partners, the payee ID.
// Neither an agency assignment nor a cached session branch substitutes for a live link.
export function financeBranch(viewer: Viewer, branch: SQLWrapper, lock = false): SQL {
  if (!("role" in viewer)) {
    return sql`exists (select 1 from agent_branches fb join branches b on b.id = fb.branch_id
      where fb.agent_id = ${viewer.agencyId} and fb.branch_id = ${branch}
        and b.archived_at is null ${share(lock)})`;
  }
  if (viewer.role === "super_admin") return sql`true`;
  if (!isStaffRole(viewer.role)) return sql`false`;
  const session = viewer.branchId === undefined ? sql`` : sql`and fu.branch_id = ${viewer.branchId}`;
  return sql`exists (select 1 from users fu join branches b on b.id = fu.branch_id
    where fu.id = ${viewer.id} and fu.role = ${viewer.role} and fu.is_active and fu.deleted_at is null
      and fu.branch_id = ${branch} and b.archived_at is null ${session} ${share(lock)})`;
}

export function financeAgency(actor: FinanceActor, agency: SQLWrapper): SQL {
  if (actor.role === "super_admin") return sql`true`;
  return sql`exists (select 1 from agent_branches fl where fl.agent_id = ${agency}
    and ${financeBranch(actor, sql`fl.branch_id`)})`;
}

// Anchor every projection to the same current student. An application on its own,
// a denormalised name or a payment recipient cannot establish a student's branch.
// Mutations also lock the supporting rows until the money and audit commit.
export function resolvedLedgerBranch(row: LedgerReferences, allowed: SQL, lock = false): SQL {
  const agencyLink = (id?: SQLWrapper) => id ? sql`and (${id} is null or exists (
    select 1 from agent_branches fl where fl.agent_id = ${id} and fl.branch_id = fs.branch_id ${share(lock)}))` : sql``;
  const application = row.applicationId ? sql`and (${row.applicationId} is null or exists (
    select 1 from applications fa where fa.id = ${row.applicationId} and fa.student_id = fs.id
      and fa.branch_id = fs.branch_id and fa.deleted_at is null ${share(lock)}))` : sql``;
  const staffId = row.staffUserId ?? row.userId;
  const staff = staffId ? sql`and (${staffId} is null or exists (
    select 1 from users fp where fp.id = ${staffId} and fp.branch_id = fs.branch_id ${share(lock)}))` : sql``;
  return sql`exists (select 1 from students fs where fs.id = ${row.studentId}
    and fs.deleted_at is null and fs.branch_id is not null and (${allowed}) ${application}
    ${agencyLink(row.agentId)} ${agencyLink(row.subAgentId)} ${staff} ${share(lock)})`;
}

export function ledgerScope(viewer: Viewer, row: LedgerReferences, lock = false): SQL {
  if ("role" in viewer && viewer.role === "super_admin") return sql`true`;
  return resolvedLedgerBranch(row, financeBranch(viewer, sql`fs.branch_id`, lock), lock);
}

// Apply the branch and payee checks in the JOIN so hidden rows cannot affect totals or ordering.
export async function applicationCommissionScope(actor: FinanceActor): Promise<SQL> {
  if (actor.role === "student") return sql`false`;
  if (!isAgentRole(actor.role)) return ledgerScope(actor, commissionsTable);
  const agency = await getAgentRecord(actor.id, actor.role);
  if (!agency) return sql`false`;
  const payee = agency.parentAgentId ? commissionsTable.subAgentId : commissionsTable.agentId;
  return sql`${payee} = ${agency.id} and ${ledgerScope({ agencyId: agency.id }, commissionsTable)}`;
}

export function newLedgerScope(actor: FinanceActor, refs: {
  studentId?: number | null; applicationId?: number | null; agentId?: number | null;
  subAgentId?: number | null; staffUserId?: number | null;
}): SQL {
  const ref = (id?: number | null) => sql`${id ?? null}::integer`;
  return ledgerScope(actor, {
    studentId: ref(refs.studentId), applicationId: ref(refs.applicationId), agentId: ref(refs.agentId),
    subAgentId: ref(refs.subAgentId), staffUserId: ref(refs.staffUserId),
  }, true);
}

// Reporting uses the pg client and a fixed four-parameter query. Compile only
// static table aliases and the same branch predicate as the ledger routes.
function financeReportScope(row: Parameters<typeof resolvedLedgerBranch>[0]) {
  const condition = resolvedLedgerBranch(row, sql`fs.branch_id = ANY($4::int[]) and exists
    (select 1 from branches b where b.id = fs.branch_id and b.archived_at is null)`);
  const query = new PgDialect().sqlToQuery(condition);
  if (query.params.length) throw new Error("Unexpected bound reporting parameter");
  return query.sql;
}
export const commissionReportScope = financeReportScope(alias(commissionsTable, "c"));
export const feeReportScope = financeReportScope(alias(serviceFeesTable, "sf"));

export function transactionScope(actor: FinanceActor): SQL {
  if (actor.role === "super_admin") return sql`true`;
  return sql`exists (select 1 from ${commissionsTable}
    where ${commissionsTable.id} = ${financialTransactionsTable.commissionId}
      and ${ledgerScope(actor, commissionsTable)})`;
}
