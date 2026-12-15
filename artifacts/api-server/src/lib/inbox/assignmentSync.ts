import { db, conversationsTable, externalContactsTable, leadsTable, studentsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { cascadeLeadAssignment, cascadeStudentAssignment } from "../leadAssignment";
import { STAFF_ROLES } from "../roles";
import { usersTable, branchesTable, auditLogsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";

/**
 * Single-owner rule helpers for inbox conversations.
 *
 * The CRM chain (lead → student → applications) is the authoritative owner
 * source. A conversation linked to that chain must always show the same
 * owner. `getChainOwner` resolves it (student wins over lead), and
 * `syncConversationOwner` reconciles one conversation both ways:
 *   - chain has an owner  → conversation is set to that owner (chain wins);
 *   - chain has no owner  → a conversation owner is null-filled down the chain.
 */
export async function getChainOwner(link: { leadId: number | null; studentId: number | null }): Promise<number | null> {
  if (link.studentId != null) {
    const [s] = await db
      .select({ assignedToId: studentsTable.assignedToId })
      .from(studentsTable)
      .where(and(eq(studentsTable.id, link.studentId), isNull(studentsTable.deletedAt)));
    if (s?.assignedToId != null) return s.assignedToId;
  }
  if (link.leadId != null) {
    const [l] = await db
      .select({ assignedToId: leadsTable.assignedToId })
      .from(leadsTable)
      .where(and(eq(leadsTable.id, link.leadId), isNull(leadsTable.deletedAt)));
    if (l?.assignedToId != null) return l.assignedToId;
  }
  return null;
}

export async function loadLink(conversationId: number): Promise<{ leadId: number | null; studentId: number | null } | null> {
  const [conv] = await db
    .select({ externalContactId: conversationsTable.externalContactId })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  if (!conv?.externalContactId) return null;
  const [contact] = await db
    .select({ leadId: externalContactsTable.leadId, studentId: externalContactsTable.studentId })
    .from(externalContactsTable)
    .where(eq(externalContactsTable.id, conv.externalContactId));
  if (!contact) return null;
  return { leadId: contact.leadId ?? null, studentId: contact.studentId ?? null };
}

/**
 * Reconcile ONE conversation with its chain. Never throws.
 * Returns the effective owner after the sync (or null).
 */
export async function syncConversationOwner(
  conversationId: number,
  actorUserId: number | null,
  ipAddress?: string,
): Promise<number | null> {
  try {
    return await db.transaction(async tx => {
      // Lock the contact and both ends of the link, not a pre-flight snapshot.
      const [conv] = await tx.select().from(conversationsTable)
        .where(eq(conversationsTable.id,conversationId)).for("update");
      if (!conv?.externalContactId) return conv?.assignedToId ?? null;
      const [link] = await tx.select().from(externalContactsTable)
        .where(eq(externalContactsTable.id,conv.externalContactId)).for("share");
      if (!link || link.isBlocked || link.agentId) return null;
      const [lead] = link.leadId ? await tx.select().from(leadsTable)
        .where(and(eq(leadsTable.id,link.leadId), isNull(leadsTable.deletedAt))).for("update") : [];
      const [student] = link.studentId ? await tx.select().from(studentsTable)
        .where(and(eq(studentsTable.id,link.studentId), isNull(studentsTable.deletedAt))).for("update") : [];
      if ((link.leadId && !lead) || (link.studentId && !student) ||
          (lead && student && (lead.convertedStudentId !== student.id ||
            lead.agentId !== student.agentId || lead.branchId !== student.branchId))) return null;
      if (!lead && !student) return conv.assignedToId;
      const branch = (student ?? lead)!.branchId;
      const owner = student?.assignedToId ?? lead?.assignedToId ?? conv.assignedToId;
      if (!branch || !owner) return null;
      const [eligible] = await tx.select({id:usersTable.id}).from(usersTable)
        .innerJoin(branchesTable,eq(branchesTable.id,branch))
        .where(and(eq(usersTable.id,owner), inArray(usersTable.role, STAFF_ROLES),
          eq(usersTable.branchId,branch),isNull(branchesTable.archivedAt),
          eq(usersTable.isActive,true),isNull(usersTable.deletedAt))).for("share");
      if (!eligible) return null;
      if (student?.assignedToId || lead?.assignedToId) {
        if (conv.assignedToId !== owner) {
          await tx.update(conversationsTable).set({ assignedToId: owner })
            .where(eq(conversationsTable.id, conv.id));
          await tx.insert(auditLogsTable).values({userId:actorUserId,action:"assignment.chain_sync",
            resource:"conversation",resourceId:conversationId,
            changes:JSON.stringify({from:conv.assignedToId,to:owner,branchId:branch})});
        }
        return owner;
      }
      const scope = {newAssignedToId:owner, actorUserId, ipAddress, nullFillOnly:true,
        throwOnError:true, executor:tx, visibleBranchIds:[branch]};
      if (lead) {
        await tx.update(leadsTable).set({assignedToId:owner})
          .where(and(eq(leadsTable.id,lead.id),isNull(leadsTable.assignedToId)));
        await cascadeLeadAssignment({...scope,leadId:lead.id,convertedStudentId:lead.convertedStudentId});
      } else if (student) {
        await tx.update(studentsTable).set({assignedToId:owner})
          .where(and(eq(studentsTable.id,student.id),isNull(studentsTable.assignedToId)));
        await cascadeStudentAssignment({...scope,studentId:student.id});
      }
      return owner;
    });
  } catch (err: any) {
    console.error(`[assignmentSync] syncConversationOwner(${conversationId}) failed:`, err?.message || err);
    return null;
  }
}

/**
 * Explicit operational reconcile: pull every linked conversation onto its
 * chain owner (chain wins). Pure SQL and idempotent, but never run at API boot.
 */
export async function reconcileConversationOwners(pool: { query: (sql: string) => Promise<{ rowCount: number | null }> }): Promise<void> {
  try {
    // Student owner wins first…
    const r1 = await pool.query(`
      UPDATE conversations c
      SET assigned_to_id = s.assigned_to_id
      FROM external_contacts ec
      JOIN students s ON s.id = ec.student_id AND s.deleted_at IS NULL
      JOIN branches b ON b.id=s.branch_id AND b.archived_at IS NULL
      JOIN users u ON u.id=s.assigned_to_id AND u.branch_id=b.id AND u.deleted_at IS NULL AND u.is_active
        AND u.role IN ('admin','manager','staff','consultant','super_admin')
      WHERE ec.id = c.external_contact_id AND ec.agent_id IS NULL AND ec.is_blocked IS NOT TRUE
        AND s.assigned_to_id IS NOT NULL
        AND c.assigned_to_id IS DISTINCT FROM s.assigned_to_id
    `);
    // …then lead owner for contacts without a student link.
    const r2 = await pool.query(`
      UPDATE conversations c
      SET assigned_to_id = l.assigned_to_id
      FROM external_contacts ec
      JOIN leads l ON l.id = ec.lead_id AND l.deleted_at IS NULL
      JOIN branches b ON b.id=l.branch_id AND b.archived_at IS NULL
      JOIN users u ON u.id=l.assigned_to_id AND u.branch_id=b.id AND u.deleted_at IS NULL AND u.is_active
        AND u.role IN ('admin','manager','staff','consultant','super_admin')
      WHERE ec.id = c.external_contact_id AND ec.agent_id IS NULL AND ec.is_blocked IS NOT TRUE
        AND ec.student_id IS NULL
        AND l.assigned_to_id IS NOT NULL
        AND c.assigned_to_id IS DISTINCT FROM l.assigned_to_id
    `);
    const fixed = (r1.rowCount || 0) + (r2.rowCount || 0);
    if (fixed > 0) {
      console.log(`[assignmentSync] Reconciled ${fixed} conversation owner(s) onto their CRM chain owner`);
    }
  } catch (err: any) {
    console.error("[assignmentSync] boot reconcile failed:", err?.message || err);
  }
}
