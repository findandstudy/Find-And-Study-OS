import { agentBranchesTable, branchesTable, db } from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";

type BranchReader = Pick<typeof db, "select">;

export function branchRequired() {
  return Object.assign(new Error("An active branch is required."), { status: 422, code: "BRANCH_REQUIRED" });
}

export function intakeBranchId(): number | null {
  const value = process.env.PUBLIC_INTAKE_BRANCH_ID;
  if (!value || !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647) return null;
  return Number(value);
}

// In a transaction the share lock protects against an archive until commit.
export async function requireActiveBranch(tx: BranchReader, id: number | null | undefined): Promise<number> {
  if (!id || !Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw branchRequired();
  const [branch] = await tx.select({ id: branchesTable.id }).from(branchesTable)
    .where(and(eq(branchesTable.id, id), isNull(branchesTable.archivedAt))).for("share");
  if (!branch) throw branchRequired();
  return branch.id;
}

export async function activeAgencyBranches(tx: BranchReader, agentId: number) {
  const rows = await tx.select({ id: branchesTable.id }).from(agentBranchesTable)
    .innerJoin(branchesTable, eq(branchesTable.id, agentBranchesTable.branchId))
    .where(and(eq(agentBranchesTable.agentId, agentId), isNull(branchesTable.archivedAt)))
    .orderBy(branchesTable.id).for("share");
  return rows.map(row => row.id);
}

// Only routing of new intake may use the configured branch. An existing
// dossier never borrows it, and an agency can only use its own active links.
export async function intakeBranch(tx: BranchReader, agentId?: number | null, requested?: number | null) {
  if (agentId == null) return requireActiveBranch(tx, requested ?? intakeBranchId());
  const ids = await activeAgencyBranches(tx, agentId);
  const target = requested ?? (ids.length === 1 ? ids[0] : intakeBranchId());
  if (!target || !ids.includes(target)) throw branchRequired();
  return target;
}

export async function requireBranchLinks(tx: BranchReader, ids: number[], parentId?: number | null) {
  if (!ids.length || new Set(ids).size !== ids.length) throw branchRequired();
  const rows = await tx.select({ id: branchesTable.id }).from(branchesTable)
    .where(and(inArray(branchesTable.id, ids), isNull(branchesTable.archivedAt)))
    .orderBy(branchesTable.id).for("share");
  if (rows.length !== ids.length) throw branchRequired();
  if (parentId != null) {
    const parent = await activeAgencyBranches(tx, parentId);
    if (ids.some(id => !parent.includes(id))) throw branchRequired();
  }
}
