import { db, followUpsTable, leadsTable, usersTable, branchesTable } from "@workspace/db";
import { STAFF_ROLES } from "./roles";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { sendEmail } from "./email";
import { dispatchNotification } from "./notificationDispatcher";
import { isFtcEmbedSource } from "./ga4LeadTracking";
import { getFtcAutomationForSource } from "./ftcLeadAutomationConfig";
import { buildFtcLeadAcknowledgementEmail } from "./ftcLeadEmail";

/** Runs only for a newly inserted FTC embed lead; never sends retroactive mail. */
export async function runFtcNewLeadAutomation(leadId: number): Promise<void> {
  const [lead] = await db.select().from(leadsTable).innerJoin(branchesTable, eq(branchesTable.id, leadsTable.branchId))
    .where(and(eq(leadsTable.id, leadId), isNull(leadsTable.deletedAt), isNull(branchesTable.archivedAt)))
    .then(rows => rows.map(r => r.leads));
  if (!lead?.branchId) return;
  if (!isFtcEmbedSource(lead.source)) return;
  const config = getFtcAutomationForSource(lead.source);
  if (!config) return;

  if (lead.assignedToId) {
    try {
      const { assignedToId, branchId } = lead;
      await db.transaction(async tx => {
        const [active] = await tx.select({ id: usersTable.id }).from(leadsTable)
          .innerJoin(usersTable, eq(leadsTable.assignedToId, usersTable.id))
          .innerJoin(branchesTable, eq(branchesTable.id, leadsTable.branchId))
          .where(and(eq(leadsTable.id, leadId), isNull(leadsTable.deletedAt),
            isNull(leadsTable.convertedStudentId), eq(leadsTable.branchId, branchId),
            isNull(branchesTable.archivedAt), eq(usersTable.branchId, branchId),
            eq(usersTable.id, assignedToId), eq(usersTable.isActive, true),
            isNull(usersTable.deletedAt), inArray(usersTable.role, STAFF_ROLES)))
          .for("share");
        if (!active) return;
        await tx.insert(followUpsTable).values({
          leadId: lead.id,
          resourceType: "lead",
          title: config.taskTitle,
          scheduledAt: new Date(Date.now() + 15 * 60_000),
          assignedToId,
          createdById: assignedToId,
          notes: "Automatically created for a new Free Turkish Course enquiry. Contact within 15 minutes when business hours allow.",
        });
      });
    } catch (error) {
      console.error("[FTC-AUTOMATION] follow-up task failed:", error);
    }
  }

  try {
    await dispatchNotification({
      event: "lead.created",
      title: `New Free Turkish Course ${config.label} lead`,
      body: `${lead.firstName} ${lead.lastName} submitted a ${config.label} enquiry.`,
      actionUrl: `/staff/leads/${lead.id}`,
      icon: "UserPlus",
      data: { leadId: lead.id },
      recipientUserIds: lead.assignedToId ? [lead.assignedToId] : undefined,
      templateVars: {
        firstName: lead.firstName,
        lastName: lead.lastName,
        email: lead.email || "",
        phone: lead.phone || "",
      },
    });
  } catch (error) {
    console.error("[FTC-AUTOMATION] staff notification failed:", error);
  }

  if (!lead.email) return;
  try {
    const email = buildFtcLeadAcknowledgementEmail(lead.firstName, config);
    await sendEmail(lead.email, email);
  } catch (error) {
    console.error("[FTC-AUTOMATION] acknowledgement email failed:", error);
  }
}
