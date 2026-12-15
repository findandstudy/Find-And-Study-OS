import type { Request } from "express";
import type { PoolClient } from "pg";
import type { VisaCase, VisaWorkflowActor } from "@workspace/api-zod";
import { lockInteractiveActor, WriteAuthorityChanged } from "../writeAuthority";
import { isManagerRole } from "../roles";
import { VisaPreparationError } from "./catalog";
import { resolveVisaPortalActor } from "./portalIdentity";
import { limitToRequest } from "../permissions";
import { visaTransaction } from "./store";

type VisaHelpAttempt = NonNullable<VisaCase["helpAttempts"]>[number];

export const VISA_HELP_TTL_MS = 60_000;

// A timeout or cancellation is terminal. A delayed response must never take
// ownership of a later attempt or overwrite a different explanation.
export function pendingVisaHelp(
  item: VisaCase,
  expected: Pick<VisaHelpAttempt, "id" | "inputHash" | "locale" | "requirementCode"> & { mode: string },
  now = Date.now(),
): VisaHelpAttempt {
  const row = item.helpAttempts?.find((attempt) => attempt.id === expected.id);
  const age = row ? now - Date.parse(row.createdAt) : Number.NaN;
  if (!row || row.status !== "pending" || !Number.isFinite(age) || age < 0 || age > VISA_HELP_TTL_MS ||
      row.mode !== expected.mode || row.locale !== expected.locale ||
      row.requirementCode !== expected.requirementCode || row.inputHash !== expected.inputHash)
    throw new VisaPreparationError(409, "stale_revision");
  return row;
}

export async function visaRequestTransaction<T>(
  req: Request, run: (client: PoolClient, tenant: string) => Promise<T>,
) {
  return visaTransaction(async (client, tenant) => {
    try {
      await lockInteractiveActor(client, req);
      const result = await run(client, tenant);
      // Also enforce expiry after a long PDF/workbook operation.
      await lockInteractiveActor(client, req);
      return result;
    } catch (err) {
      if (err instanceof WriteAuthorityChanged) throw new VisaPreparationError(403, "forbidden");
      throw err;
    }
  });
}

// Only management access is checked here. Students and agencies additionally
// use resolveVisaPortalActor and visaCaseAccess for the specific operation.
export async function managerApplicationInScope(client: PoolClient, req: Request, applicationId: number, studentId?: number) {
  const user = req.user;
  if (!user) return false;
  if (!isManagerRole(user.role)) return false;
  if (user.role !== "super_admin" && !user.branchId) return false;
  const result = await client.query(
    `SELECT a.id FROM applications a
     JOIN students s ON s.id=a.student_id AND s.branch_id=a.branch_id
     JOIN branches b ON b.id=a.branch_id AND b.archived_at IS NULL
     WHERE a.id=$1 AND ($2::int IS NULL OR s.id=$2) AND ($3::boolean OR a.branch_id=$4)
       AND a.deleted_at IS NULL AND s.deleted_at IS NULL FOR SHARE OF a,s,b`,
    [applicationId, studentId ?? null, user.role === "super_admin", user.branchId ?? null],
  );
  return result.rowCount === 1;
}

export function visaCaseInScope(client: PoolClient, req: Request, item: VisaCase) {
  if (!req.user || !isManagerRole(req.user.role)) return false;
  const binding = item.application.recordBinding;
  return binding
    ? managerApplicationInScope(client, req, binding.applicationId, binding.studentId)
    : req.user.role === "super_admin" && !req.impersonatedSession;
}

export async function requireVisaCaseScope(client: PoolClient, req: Request, item: VisaCase | undefined) {
  if (!item || !(await visaCaseInScope(client, req, item))) throw new VisaPreparationError(404, "not_found");
}

export async function requestVisaActor(client: PoolClient, req: Request, item: VisaCase, actor: VisaWorkflowActor) {
  if (!req.user || req.user.id !== actor.id || req.user.role !== actor.role)
    throw new VisaPreparationError(403, "forbidden");
  // Synthetic actor numbers are not grants to a live user with the same id.
  if (!item.application.recordBinding || isManagerRole(actor.role)) await requireVisaCaseScope(client, req, item);
  const current = await resolveVisaPortalActor(client, item, actor);
  if (current.role !== "agent_staff") return current;
  if (!req.user || !current.recordAccess || !item.application.recordBinding)
    throw new VisaPreparationError(403, "forbidden");
  const switches = limitToRequest(req.user, new Set(["documents", "applications"]), "switches");
  return { ...current, recordAccess: {
    ...current.recordAccess,
    agency: current.recordAccess.agency && switches.has("applications"),
    agencyDocuments: current.recordAccess.agencyDocuments && switches.has("documents"),
  } };
}
