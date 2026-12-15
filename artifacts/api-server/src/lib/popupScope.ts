import { and, eq, gte, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { popupsTable as p } from "@workspace/db";
import { isAgentRole } from "@workspace/roles";

type Viewer = { id: number; role: string; branchId?: number | null };

// Targets are login IDs, not the IDs of their agency rows. The active agency
// link must still exist when the notice or the image is read.
function recipientLink(recipient: SQL, branch: SQL) {
  return sql`EXISTS (
    SELECT 1 FROM users u JOIN agents a ON a.user_id=u.id
    JOIN agent_branches ab ON ab.agent_id=a.id
    JOIN branches b ON b.id=ab.branch_id AND b.archived_at IS NULL
    WHERE u.id=${recipient} AND u.is_active AND u.deleted_at IS NULL
      AND u.role IN ('agent','sub_agent') AND a.status='active' AND a.deleted_at IS NULL
      AND b.id=${branch}
  )`;
}

export function managedPopup(user: Viewer) {
  if (user.role === "super_admin") return sql`TRUE`;
  if (user.role !== "admin" || !user.branchId) return sql`FALSE`;
  return and(eq(p.createdBy, user.id), eq(p.targetAudience, "specific_agents"),
    sql`cardinality(${p.targetAgentIds}) > 0 AND NOT EXISTS (
      SELECT 1 FROM unnest(${p.targetAgentIds}) AS dest(uid)
      WHERE NOT ${recipientLink(sql`dest.uid`, sql`${user.branchId}`)}
    )`);
}

export function visiblePopup(user: Viewer, now = new Date()) {
  if (!isAgentRole(user.role)) return sql`FALSE`;
  return and(eq(p.status, "active"),
    or(isNull(p.startsAt), lte(p.startsAt, now)),
    or(isNull(p.expiresAt), gte(p.expiresAt, now)),
    or(eq(p.targetAudience, "all_users"), eq(p.targetAudience, "all_agents"),
      and(eq(p.targetAudience, "specific_agents"), sql`${user.id} = ANY(${p.targetAgentIds})`)),
    sql`EXISTS (SELECT 1 FROM users author WHERE author.id=${p.createdBy}
      AND author.is_active AND author.deleted_at IS NULL
      AND (author.role='super_admin' OR
        (author.role='admin' AND ${p.targetAudience}='specific_agents'
          AND ${recipientLink(sql`${user.id}`, sql`author.branch_id`)})))`);
}
