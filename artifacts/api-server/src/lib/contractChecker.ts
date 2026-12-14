import {
  agentApplicationsTable,
  auditLogsTable,
  agentsTable,
  db,
  settingsTable,
  signingSessionsTable,
  usersTable,
} from "@workspace/db";
import { validAgencyStaff } from "./agencyStaff";
import { and, eq, isNotNull, isNull, inArray, lt, or, sql } from "drizzle-orm";
import { revokeAccountAccess } from "./replitAuth";
import { dispatchNotification } from "./notificationDispatcher";
import { formatDate } from "@workspace/i18n";
import { buildAgencyContractReminderEmail, getAppBaseUrl, sendEmail } from "./email";

const CHECK_INTERVAL = 60 * 60 * 1000;

function parseThresholds(csv: string | null | undefined): number[] {
  const raw = (csv || "30,14,7,1").split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n > 0);
  return Array.from(new Set(raw)).sort((a, b) => b - a);
}

function daysBetween(future: Date, now: Date): number {
  return Math.ceil((future.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

const AGENCY_APPLICATION_REMINDER_DAYS = [1, 3, 7] as const;

export function selectAgentApplicationReminderThreshold(
  deadline: Date,
  lastReminderAt: Date | null,
  now: Date,
): number | null {
  const daysLeft = daysBetween(deadline, now);
  if (daysLeft <= 0) return null;
  const threshold = AGENCY_APPLICATION_REMINDER_DAYS.find((day) => daysLeft <= day);
  if (!threshold) return null;
  const windowStart = new Date(deadline.getTime() - threshold * 24 * 60 * 60 * 1000);
  if (lastReminderAt && lastReminderAt >= windowStart) return null;
  return threshold;
}

// A scheduled job has no staff authority. Its only authority is a current,
// still-pending application with this exact provisional principal and session.
function pendingAgreements(tx: Pick<typeof db, "select">, action: "remind" | "restrict", id?: number) {
  const app = agentApplicationsTable, agency = agentsTable, user = usersTable, session = signingSessionsTable;
  return tx.select({
    id: app.id, agencyId: agency.id, userId: user.id, sessionId: session.id, email: app.email,
    referenceCode: app.referenceCode, firstName: app.firstName, contractDeadlineAt: app.contractDeadlineAt,
    lastContractReminderAt: app.lastContractReminderAt, revision: sql<string>`${app}.xmin::text`,
  }).from(app)
    .innerJoin(agency, eq(agency.id, app.provisionalAgentId))
    .innerJoin(user, eq(user.id, app.provisionalUserId))
    .innerJoin(session, eq(session.id, app.signingSessionId))
    .where(and(
      id === undefined ? undefined : eq(app.id, id),
      eq(app.status, "awaiting_signature"), eq(app.portalAccessStatus, "contract_pending"),
      isNull(app.signedContractId), isNotNull(app.emailVerifiedAt),
      eq(agency.userId, user.id), isNull(agency.deletedAt), isNull(agency.parentAgentId),
      eq(agency.status, "provisional"), eq(agency.accessTier, "provisional"),
      eq(user.role, "agent"), isNull(user.deletedAt), eq(user.isActive, true),
      eq(user.email, app.email), eq(session.signerEmail, app.email),
      eq(session.agentId, agency.id), eq(session.templateId, app.contractTemplateId),
      eq(session.subjectType, "agent_application"), eq(session.subjectId, app.id),
      eq(session.isPrimaryOnboarding, true), isNull(session.revokedAt), isNull(session.signedAt),
      eq(session.expiresAt, app.contractDeadlineAt),
      action === "restrict"
        ? and(inArray(session.status, ["review_pending", "verified", "intake_pending", "expired"]),
            sql`${app.contractDeadlineAt} <= clock_timestamp()`)
        : and(inArray(session.status, ["review_pending", "verified", "intake_pending"]),
            sql`${app.contractDeadlineAt} > clock_timestamp()`),
    ));
}

export async function claimAgencyReminder(id: number) {
  return db.transaction(async tx => {
    const [application] = await pendingAgreements(tx, "remind", id).for("update");
    if (!application?.contractDeadlineAt) return null;
    const now = new Date();
    const threshold = selectAgentApplicationReminderThreshold(application.contractDeadlineAt, application.lastContractReminderAt, now);
    if (!threshold) return null;
    const [claimed] = await tx.update(agentApplicationsTable)
      .set({ lastContractReminderAt: now, updatedAt: now })
      .where(and(eq(agentApplicationsTable.id, id), sql`xmin::text = ${application.revision}`))
      .returning({ revision: sql<string>`xmin::text` });
    return claimed && { ...application, threshold, now, revision: claimed.revision };
  });
}

export async function currentAgencyReminder(claim: NonNullable<Awaited<ReturnType<typeof claimAgencyReminder>>>) {
  const [fresh] = await pendingAgreements(db, "remind", claim.id);
  return !!fresh && fresh.revision === claim.revision && fresh.sessionId === claim.sessionId &&
    fresh.agencyId === claim.agencyId && fresh.userId === claim.userId && fresh.email === claim.email;
}

export async function pendingAgencyMail(id: number, userId: number, sessionId: number,
  at: number, threshold: number, address: string) {
  const [fresh] = await pendingAgreements(db, "remind", id);
  return !!fresh?.contractDeadlineAt && fresh.userId === userId && fresh.sessionId === sessionId &&
    fresh.email === address && fresh.lastContractReminderAt?.getTime() === at &&
    selectAgentApplicationReminderThreshold(fresh.contractDeadlineAt, null, new Date()) === threshold;
}

export async function checkAgentApplicationContractReminders(): Promise<void> {
  try {
    if (process.env.ALLOW_LIVE_INTEGRATIONS !== "true" || process.env.EMAIL_DELIVERY_DISABLED === "true") return;
    for (const candidate of await pendingAgreements(db, "remind")) {
      if (!candidate.contractDeadlineAt ||
          !selectAgentApplicationReminderThreshold(candidate.contractDeadlineAt, candidate.lastContractReminderAt, new Date())) continue;
      const application = await claimAgencyReminder(candidate.id);
      if (!application?.contractDeadlineAt) continue;
      const content = await buildAgencyContractReminderEmail({
        firstName: application.firstName,
        referenceCode: application.referenceCode,
        signUrl: `${getAppBaseUrl()}/agent/my-contract`,
        expiresAt: application.contractDeadlineAt,
        daysLeft: daysBetween(application.contractDeadlineAt, application.now),
      });
      if (!await currentAgencyReminder(application)) continue;
      const idempotencyKey = ["expiry", "application", application.id, application.userId,
        application.sessionId, application.now.getTime(), application.threshold].join(":");
      const sent = await sendEmail(application.email, content, { idempotencyKey });
      if (!sent) {
        // A pending/ambiguous message still owns the claim. Never queue another
        // copy or overwrite a later claim when the transport result is unknown.
        const queued = await db.execute(sql`select 1 from email_queue where idempotency_key = ${idempotencyKey}`);
        if (queued.rows.length) continue;
        await db.update(agentApplicationsTable).set({ lastContractReminderAt: application.lastContractReminderAt })
          .where(and(eq(agentApplicationsTable.id, application.id), sql`xmin::text = ${application.revision}`));
        console.error("[AGENCY-APPLICATION] Contract reminder delivery failed");
      }
    }
  } catch {
    console.error("[AGENCY-APPLICATION] Contract reminder check failed");
  }
}

export async function restrictExpiredAgentApplications(): Promise<void> {
  const app = agentApplicationsTable;
  const candidates = await db.select({ id: app.id }).from(app).where(and(
    eq(app.status, "awaiting_signature"), eq(app.portalAccessStatus, "contract_pending"),
    lt(app.contractDeadlineAt, new Date()), isNull(app.signedContractId),
  )).catch(() => { console.error("[AGENCY-APPLICATION] Expiry scan failed"); return []; });
  for (const { id } of candidates) {
    try {
      await db.transaction(async tx => {
        const [current] = await pendingAgreements(tx, "restrict", id).for("update");
        if (!current) return;
        const now = new Date();
        await tx.update(app).set({
          portalAccessStatus: "restricted", accessRestrictedAt: now,
          accessRestrictionReason: "contract_expired", updatedAt: now,
        }).where(eq(app.id, id));
        await tx.update(agentsTable).set({ accessTier: "restricted", updatedAt: now })
          .where(eq(agentsTable.id, current.agencyId));
        await revokeAccountAccess(tx, current.userId);
        await tx.insert(auditLogsTable).values({
          action: "agent.contract_expired", resource: "agent_application", resourceId: id,
          changes: JSON.stringify({ agentId: current.agencyId, signingSessionId: current.sessionId }),
        });
      });
    } catch {
      console.error("[AGENCY-APPLICATION] Expiry restriction rolled back");
    }
  }
}

export async function checkContractExpiries(): Promise<void> {
  try {
    const [settings] = await db.select({ contractExpiryReminderDays: settingsTable.contractExpiryReminderDays, defaultLanguage: settingsTable.defaultLanguage }).from(settingsTable);
    const thresholds = parseThresholds(settings?.contractExpiryReminderDays);
    const lang = settings?.defaultLanguage || "tr";
    if (thresholds.length === 0) return;

    const agents = await db.select({
      id: agentsTable.id,
      revision: sql<string>`xmin::text`,
      userId: agentsTable.userId,
      parentAgentId: agentsTable.parentAgentId,
      firstName: agentsTable.firstName,
      lastName: agentsTable.lastName,
      businessName: agentsTable.businessName,
      contractEndDate: agentsTable.contractEndDate,
      contractLastNotified: agentsTable.contractLastNotified,
      assignedStaffId: agentsTable.assignedStaffId,
    })
      .from(agentsTable)
      .where(and(
        isNotNull(agentsTable.contractEndDate),
        isNull(agentsTable.deletedAt),
        eq(agentsTable.status, "active"),
      ));

    if (agents.length === 0) return;

    // Cache super_admin recipient IDs once per run (active only).
    const supers = await db.select({ id: usersTable.id })
      .from(usersTable)
      .where(and(eq(usersTable.role, "super_admin"), isNull(usersTable.deletedAt), eq(usersTable.isActive, true)));
    const superIds = supers.map(s => s.id);

    const now = new Date();
    const ascending = [...thresholds].sort((a, b) => a - b);

    for (const agent of agents) {
      if (!agent.contractEndDate) continue;
      const endDate = new Date(agent.contractEndDate);
      const daysLeft = daysBetween(endDate, now);
      if (daysLeft <= 0) continue;

      // Pick the smallest threshold >= daysLeft (e.g. daysLeft=6 with [30,14,7,1] → 7).
      // This way each threshold fires exactly once as the deadline approaches.
      const matched = ascending.find(t => daysLeft <= t);
      if (!matched) continue;

      // contractLastNotified is reused as a CSV of already-notified threshold
      // values. Legacy values like "3d" / "60d" are ignored (treated as "no
      // matching threshold yet"), so the new system fires fresh reminders for
      // the configured thresholds.
      const alreadyNotified = (agent.contractLastNotified || "")
        .split(",").map(s => s.trim()).filter(Boolean);
      if (alreadyNotified.includes(String(matched))) continue;

      // Atomically claim this (agent, threshold) by appending the threshold to
      // contract_last_notified only if it is not already present. This guards
      // against concurrent workers double-firing the same reminder.
      const updated = [...alreadyNotified, String(matched)].join(",");
      const claimToken = String(matched);
      const claimRows = await db.execute(sql`
        UPDATE agents
        SET contract_last_notified = ${updated}
        WHERE id = ${agent.id} AND xmin::text = ${agent.revision}
          AND deleted_at IS NULL AND status = 'active' AND contract_end_date > clock_timestamp()
          AND (
            contract_last_notified IS NULL
            OR (
              contract_last_notified NOT LIKE ${claimToken + ',%'}
              AND contract_last_notified NOT LIKE ${'%,' + claimToken + ',%'}
              AND contract_last_notified NOT LIKE ${'%,' + claimToken}
              AND contract_last_notified <> ${claimToken}
            )
          )
        RETURNING id
      `);
      const rows = (claimRows as any).rows ?? claimRows;
      if (!rows || (Array.isArray(rows) && rows.length === 0)) {
        // Another worker already claimed this threshold — skip silently.
        continue;
      }

      const recipientUserIds = new Set<number>(superIds);

      // Assigned staff (agency contact person inside the company).
      if (agent.assignedStaffId) recipientUserIds.add(agent.assignedStaffId);

      // Agency owner: for top-level agents this is the agent's own user; for
      // sub-agents this is the parent agent's user.
      if (agent.parentAgentId) {
        const [parent] = await db.select({ userId: agentsTable.userId })
          .from(agentsTable).where(and(eq(agentsTable.id, agent.parentAgentId), isNull(agentsTable.deletedAt), eq(agentsTable.status,"active")));
        if (parent?.userId) recipientUserIds.add(parent.userId);
      } else if (agent.userId) {
        recipientUserIds.add(agent.userId);
      }

      if (recipientUserIds.size === 0) continue;

      // Filter to active users only so inactive accounts don't receive
      // in-app notifications either.
      const activeRecipients = await db.select({ id: usersTable.id })
        .from(usersTable)
        .where(and(
          inArray(usersTable.id, Array.from(recipientUserIds)),
          agent.assignedStaffId ? or(
            sql`${usersTable.id} <> ${agent.assignedStaffId}`,
            and(validAgencyStaff(agent.id, usersTable.id),
              sql`exists (select 1 from agents current_agency where current_agency.id = ${agent.id}
                 and current_agency.assigned_staff_id = ${usersTable.id})`),
          ) : undefined,
          eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
        ));
      const activeIds = activeRecipients.map(u => u.id);
      if (activeIds.length === 0) continue;

      const agentName = `${agent.firstName} ${agent.lastName}`.trim();
      const businessName = agent.businessName || "";
      const contractEndStr = formatDate(endDate, lang, { day: "2-digit", month: "long", year: "numeric" });
      const title = `Sözleşme ${daysLeft} gün içinde sona eriyor — ${businessName || agentName}`;
      const body = `${businessName ? businessName + " (" + agentName + ")" : agentName} acentesinin sözleşmesi ${contractEndStr} tarihinde sona eriyor (${daysLeft} gün kaldı).`;

      await dispatchNotification({
        event: "agent.contract_expiring",
        title,
        body,
        actionUrl: `/staff/agents`,
        icon: "AlertTriangle",
        recipientUserIds: activeIds,
        data: {
          agentId: agent.id,
          contractEndDate: endDate.toISOString(),
          daysLeft,
          threshold: matched,
        },
        templateVars: {
          agentName,
          businessName,
          contractEndDate: contractEndStr,
          daysLeft: String(daysLeft),
          threshold: String(matched),
        },
      });

    }
  } catch {
    console.error("[CONTRACT] Expiry check failed");
  }
}

// Sweep: transition past-due signing sessions still in non-terminal states
// to status=expired so admin lists/filters/badges reflect reality. The
// public flow also lazily expires on resolve, but this catches sessions
// nobody opens.
export async function sweepExpiredSigningSessions(): Promise<void> {
  try {
    const now = new Date();
    const updated = await db.update(signingSessionsTable)
      .set({ status: "expired" })
      .where(and(
        lt(signingSessionsTable.expiresAt, now), isNull(signingSessionsTable.signedAt), isNull(signingSessionsTable.revokedAt),
        or(
          eq(signingSessionsTable.status, "intake_pending"),
          eq(signingSessionsTable.status, "review_pending"),
          eq(signingSessionsTable.status, "verified"),
        )!,
      ))
      .returning({ id: signingSessionsTable.id });
    if (updated.length > 0) {
      console.log(`[CONTRACT] Swept ${updated.length} expired signing session(s)`);
    }
  } catch {
    console.error("[CONTRACT] Sweep failed");
  }
}

let contractCheckerInterval: ReturnType<typeof setInterval> | null = null;
let contractCheckerInitialTimer: ReturnType<typeof setTimeout> | null = null;

export function startContractChecker(): () => void {
  if (contractCheckerInterval) return stopContractChecker;
  console.log(`[CONTRACT] Checker started, running every ${CHECK_INTERVAL / 60000} minute(s)`);

  contractCheckerInitialTimer = setTimeout(() => {
    contractCheckerInitialTimer = null;
    Promise.all([
      checkContractExpiries(),
      sweepExpiredSigningSessions(),
      checkAgentApplicationContractReminders(),
      restrictExpiredAgentApplications(),
    ]).then(() => {
      console.log("[CONTRACT] Initial check completed");
    });
  }, 12000);

  contractCheckerInterval = setInterval(() => {
    checkContractExpiries();
    sweepExpiredSigningSessions();
    checkAgentApplicationContractReminders();
    restrictExpiredAgentApplications();
  }, CHECK_INTERVAL);
  return stopContractChecker;
}

export function stopContractChecker(): void {
  if (contractCheckerInitialTimer) clearTimeout(contractCheckerInitialTimer);
  if (contractCheckerInterval) clearInterval(contractCheckerInterval);
  contractCheckerInitialTimer = null;
  contractCheckerInterval = null;
}
