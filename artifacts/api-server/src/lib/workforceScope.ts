// Fixed aliases only. Used by both parameterised pg and Drizzle reporting queries.
// A staff assignment cannot pull a different branch's linked contact into a report.
export const conversationInBranch = `EXISTS (
  SELECT 1 FROM users report_owner
  LEFT JOIN external_contacts report_contact ON report_contact.id = c.external_contact_id
  WHERE report_owner.id = COALESCE(c.assigned_to_id, c.created_by_id)
    AND report_owner.is_active AND report_owner.deleted_at IS NULL
    AND report_owner.branch_id = report_branch.id
    AND (c.external_contact_id IS NULL OR report_contact.id IS NOT NULL)
    AND (report_contact.lead_id IS NULL OR EXISTS (
      SELECT 1 FROM leads l WHERE l.id=report_contact.lead_id AND l.deleted_at IS NULL AND l.branch_id=report_branch.id))
    AND (report_contact.student_id IS NULL OR EXISTS (
      SELECT 1 FROM students s WHERE s.id=report_contact.student_id AND s.deleted_at IS NULL AND s.branch_id=report_branch.id))
    AND (report_contact.agent_id IS NULL OR EXISTS (
      SELECT 1 FROM agent_branches ab JOIN agents a ON a.id=ab.agent_id AND a.deleted_at IS NULL
      WHERE ab.agent_id=report_contact.agent_id AND ab.branch_id=report_branch.id))
)`;
