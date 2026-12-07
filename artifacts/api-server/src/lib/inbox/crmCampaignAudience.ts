import { pool } from "@workspace/db";
import { z } from "zod";
import { ADMIN_ROLES, MANAGER_ROLES, STAFF_ROLES } from "../roles";
import { canAccessAssignedRecord, getEffectivePermissionSet } from "../permissions";
import { isAgentSourcedAndBlockedForStaff } from "../rbac/agentSourceScope";
import { toE164 } from "./phone";

export const crmCampaignEntityType = z.enum(["lead", "student", "application", "agent"]);
export type CrmCampaignEntityType = z.infer<typeof crmCampaignEntityType>;
export const campaignRecordId = z.number().int().min(1).max(2_147_483_647);

export class CrmCampaignError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

type Actor = { id: number; role: string };
type CurrentActor = Actor & { branch_id: number | null };

export async function requireCrmCampaignActor(actor: Actor, kind: CrmCampaignEntityType) {
  const { rows: [user] } = await pool.query<CurrentActor>(
    "SELECT id,role,branch_id FROM users WHERE id=$1 AND is_active=true AND deleted_at IS NULL",
    [actor.id],
  );
  const allowed = kind === "agent" ? MANAGER_ROLES : STAFF_ROLES;
  if (!user || user.role !== actor.role || !allowed.includes(user.role)) {
    throw new CrmCampaignError(403, "campaign_role_required");
  }
  return user;
}

interface RecipientRow {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  phone_e164: string | null;
  branch_id?: number | null;
  assigned_to_id?: number | null;
  agent_id?: number | null;
  student_id?: number;
  program_name?: string | null;
  university_name?: string | null;
  country?: string | null;
  nationality?: string | null;
  level?: string | null;
  intake?: string | null;
  deadline?: string | null;
  stage?: string | null;
  company_name?: string | null;
  business_name?: string | null;
  in_scope?: boolean;
}

const contactColumns = "first_name,last_name,email,phone,phone_e164";
const queries = {
  lead: `SELECT id,${contactColumns},branch_id,assigned_to_id,agent_id,country,nationality,
    interested_program AS program_name,interested_university AS university_name,interested_level AS level
    FROM leads WHERE id=ANY($1::integer[]) AND deleted_at IS NULL`,
  student: `SELECT id,${contactColumns},branch_id,assigned_to_id,agent_id,nationality,interested_level AS level
    FROM students WHERE id=ANY($1::integer[]) AND deleted_at IS NULL`,
  application: `SELECT a.id,s.first_name,s.last_name,s.email,s.phone,s.phone_e164,s.nationality,
    COALESCE(a.branch_id,s.branch_id) AS branch_id,COALESCE(a.assigned_to_id,s.assigned_to_id) AS assigned_to_id,
    COALESCE(a.agent_id,s.agent_id) AS agent_id,s.id AS student_id,a.program_name,a.university_name,a.level,a.intake,a.deadline,a.stage
    FROM applications a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL
    WHERE a.id=ANY($1::integer[]) AND a.deleted_at IS NULL`,
  agent: `SELECT id,${contactColumns},country,company_name,business_name,
    EXISTS (SELECT 1 FROM agent_branches b WHERE b.agent_id=agents.id AND b.branch_id=$2) AS in_scope
    FROM agents WHERE id=ANY($1::integer[]) AND deleted_at IS NULL`,
};

export interface CrmCampaignRecipient {
  id: number;
  studentId: number | null;
  displayName: string;
  email: string | null;
  phone: string | null;
  variables: Record<string, string>;
}

/** Resolve only the chosen records. One missing or unauthorized ID rejects the selection. */
export async function loadCrmCampaignAudience(actor: Actor, kind: CrmCampaignEntityType, ids: number[]) {
  const user = await requireCrmCampaignActor(actor, kind);
  const isAdmin = ADMIN_ROLES.includes(user.role);
  const permissions = isAdmin ? null : await getEffectivePermissionSet(user);
  const { rows } = await pool.query<RecipientRow>(
    queries[kind], kind === "agent" ? [ids, user.branch_id] : [ids],
  );
  const byId = new Map(rows.map(row => [row.id, row]));
  const globallyVisible = user.role === "super_admin" || (kind === "application" && user.role === "admin");
  return ids.map((id): CrmCampaignRecipient => {
    const row = byId.get(id);
    const inBranch = kind === "agent"
      ? row?.in_scope
      : row?.branch_id == null || row.branch_id === user.branch_id;
    if (!row || (!globallyVisible && !inBranch) || (permissions && (
      isAgentSourcedAndBlockedForStaff(user, row.agent_id) ||
      !canAccessAssignedRecord(permissions, row.assigned_to_id ?? null, user.id)
    ))) {
      throw new CrmCampaignError(404, "campaign_recipient_unavailable");
    }
    const displayName = [row.first_name.trim(), row.last_name.trim()].filter(Boolean).join(" ");
    const phone = toE164(row.phone_e164?.trim() || row.phone?.trim() || "");
    const values = {
      firstName: row.first_name, lastName: row.last_name,
      recipientName: displayName, recordName: displayName, recordId: String(id),
      studentName: kind === "agent" ? undefined : displayName,
      agentName: kind === "agent" ? displayName : undefined,
      companyName: row.company_name, businessName: row.business_name,
      email: row.email, phone, country: row.country, nationality: row.nationality,
      applicationId: kind === "application" ? String(id) : undefined,
      universityName: row.university_name, programName: row.program_name,
      level: row.level, intake: row.intake, deadline: row.deadline, stageName: row.stage,
    };
    const variables: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "string" && value.trim()) variables[key] = value.trim();
    }
    return {
      id, displayName, email: row.email, phone, variables,
      studentId: kind === "student" ? id : row.student_id ?? null,
    };
  });
}

export async function blockedCampaignPhones(phones: string[]): Promise<Set<string>> {
  if (!phones.length) return new Set();
  const { rows } = await pool.query<{ phone_e164: string }>(
    "SELECT phone_e164 FROM external_contacts WHERE channel='whatsapp' AND is_blocked=true AND phone_e164=ANY($1::text[])",
    [phones],
  );
  return new Set(rows.map(row => row.phone_e164));
}
