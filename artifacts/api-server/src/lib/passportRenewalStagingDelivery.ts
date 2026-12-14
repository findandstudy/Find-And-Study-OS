
import { createTransport } from "nodemailer";
import {
  db, applicationPassportRenewalsTable as renewals, applicationPassportRenewalDeliveriesTable as deliveries,
  applicationsTable, branchesTable, integrationsTable, studentsTable, usersTable,
} from "@workspace/db";
import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { classifyEmailTransportReceipt, isEmailMailbox } from "./emailDeliveryPolicy";
import { toE164 } from "./inbox/phone";
import {
  parseStoredZernioSandboxConfig, readZernioSandboxChat, sendZernioSandboxChat,
  zernioSandboxAllowed, ZERNIO_SANDBOX_KEY, ZERNIO_SANDBOX_STAGING_ORIGIN,
} from "./inbox/zernioWhatsAppSandbox";
import { passportRenewalTicket } from "./passportRenewal";

export const PASSPORT_QA_SMTP_PORT = 25252;

function testRecipients(emails: string[]): string[] {
  if (!zernioSandboxAllowed() || emails.length === 0 || emails.length > 2 ||
      new Set(emails).size !== emails.length || emails.some(email => !/^passport-(web|embed)-qa-[a-z0-9]+@example\.invalid$/.test(email))) {
    throw new Error("PASSPORT_RENEWAL_STAGING_SCOPE_REQUIRED");
  }
  return emails;
}

/** Only current, active student accounts with matching application and branch. */
export function passportNoticeRecipients(allowed: string[]) {
  return db.select({
    branchId:sql<number>`${branchesTable.id}`.as("scope_branch"), studentId:sql<number>`${studentsTable.id}`.as("scope_student"), userId:sql<number>`${usersTable.id}`.as("scope_user"),
    applicationId: deliveries.applicationId, channel: deliveries.channel, state: deliveries.state, operationId: deliveries.operationId,
    email: studentsTable.email, userEmail: sql<string>`${usersTable.email}`.as("user_email"), phone: studentsTable.phone,
    consent: renewals.channelConsent, createdAt: renewals.createdAt, reason: renewals.reason,
  }).from(deliveries)
    .innerJoin(renewals, eq(deliveries.applicationId, renewals.applicationId))
    .innerJoin(applicationsTable, eq(renewals.applicationId, applicationsTable.id))
    .innerJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
    .innerJoin(usersTable, eq(studentsTable.userId, usersTable.id))
    .innerJoin(branchesTable,eq(branchesTable.id,applicationsTable.branchId))
    .where(and(inArray(studentsTable.email, allowed),eq(studentsTable.branchId,branchesTable.id),
      isNull(branchesTable.archivedAt),eq(usersTable.isActive,true),eq(usersTable.email,studentsTable.email),
      sql`${renewals.createdAt} > now() - interval '7 days'`,
      isNull(renewals.resolvedAt), isNull(applicationsTable.deletedAt), isNull(studentsTable.deletedAt),
      isNull(usersTable.deletedAt), eq(usersTable.role, "student"))).as("eligible");
}

/** Staging receipt driver. Only explicit synthetic accounts can use the
 * local test inbox and the already-pinned WhatsApp sandbox recipient. */
export async function deliverStagingPassportRenewalNotices(emails: string[]) {
  const allowed = testRecipients(emails);
  const eligible = passportNoticeRecipients(allowed);
  const jobs = await db.select().from(eligible).where(eq(eligible.state, "queued"))
    .orderBy(eligible.applicationId, eligible.channel);

  const outcomes: Array<{ applicationId: number; channel: "email" | "whatsapp"; state: string }> = [];
  for (const job of jobs) {
    if (!job.consent[job.channel] || !isEmailMailbox(job.email) || job.userEmail !== job.email) continue;
    const [row] = job.channel === "whatsapp" ? await db.select({ config: integrationsTable.config }).from(integrationsTable)
      .where(eq(integrationsTable.key, ZERNIO_SANDBOX_KEY)) : [];
    const sandbox = parseStoredZernioSandboxConfig(row?.config);
    if (job.channel === "whatsapp") {
      if (!sandbox || toE164(job.phone) !== sandbox.phone) continue;
      const chat = await readZernioSandboxChat(sandbox.apiKey, sandbox.phone);
      if (chat.status !== "active" || chat.conversation?.replyAllowed !== true) {
        outcomes.push({ applicationId: job.applicationId, channel: job.channel, state: "sandbox_reply_unavailable" });
        continue;
      }
    }

    const stillEligible = db.select({id:eligible.applicationId}).from(eligible)
      .where(and(eq(eligible.operationId,job.operationId),eq(eligible.applicationId,job.applicationId),
        eq(eligible.channel,job.channel),eq(eligible.branchId,job.branchId),eq(eligible.studentId,job.studentId),
        eq(eligible.userId,job.userId),eq(eligible.email,job.email),sql`date_trunc('milliseconds',${eligible.createdAt}) = ${job.createdAt.toISOString()}::timestamptz`,
        sql`${eligible.phone} is not distinct from ${job.phone}`,
        sql`${eligible.consent} -> ${job.channel}::text = 'true'::jsonb`));
    const [claimed] = await db.update(deliveries).set({ state:"attempting" }).where(and(
      eq(deliveries.operationId, job.operationId), eq(deliveries.state, "queued"),exists(stillEligible),
    )).returning({ id: deliveries.applicationId });
    if (!claimed) continue;

    let receipt: string | null = null;
    try {
      if (!zernioSandboxAllowed() || !(await stillEligible).length) throw new Error("PASSPORT_RENEWAL_SCOPE_CHANGED");
      const link = ZERNIO_SANDBOX_STAGING_ORIGIN + "/api/public/passport-renewal#" +
        passportRenewalTicket(job.applicationId, job.createdAt, job.studentId, job.branchId);
      const title = "Passport update for application #" + job.applicationId;
      const message = "We received your application #" + job.applicationId + ". " +
        (job.reason === "expired" ? "Please upload a current passport." : "Please upload a clear passport copy so we can check the expiry date.") +
        "\n" + link;
      if (job.channel === "email") {
        const from = "passport-staging@staging.findandstudy.com";
        const messageId = "<passport-renewal-" + job.operationId + "@staging.findandstudy.com>";
        const smtp = createTransport({ host:"127.0.0.1", port:PASSPORT_QA_SMTP_PORT, ignoreTLS:true,
          connectionTimeout:5000, greetingTimeout:5000, socketTimeout:10000 });
        try {
          const result = await smtp.sendMail({ from, to:job.email, envelope:{from,to:[job.email]},
            messageId, subject:title, text:message, disableFileAccess:true, disableUrlAccess:true });
          if (classifyEmailTransportReceipt(result, job.email, messageId).status === "sent") receipt = messageId;
        } finally { smtp.close(); }
      } else if (sandbox && toE164(job.phone) === sandbox.phone && zernioSandboxAllowed()) {
        receipt = await sendZernioSandboxChat(sandbox.apiKey, sandbox.phone, {
          action:"reply", message, requestId:job.operationId,
        }, async () => false);
      }
    } catch {
      // An ambiguous external response requires inspection of the test inbox.
      // Never automatically resend a notice whose provider may have accepted it.
    }
    const state = receipt ? "accepted" : "review";
    await db.update(deliveries).set({ state, providerReceipt:receipt }).where(and(
      eq(deliveries.operationId, job.operationId), eq(deliveries.state, "attempting"),
    ));
    outcomes.push({ applicationId: job.applicationId, channel: job.channel, state });
  }
  return outcomes;
}


export function startStagingPassportRenewalNotices() {
  const configured = process.env.STAGING_PASSPORT_RENEWAL_TEST_RECIPIENTS;
  if (!configured || !zernioSandboxAllowed()) return () => {};
  const emails = testRecipients(configured.split(",").map(value => value.trim()));
  let active = false;
  const tick = async () => {
    if (active) return;
    active = true;
    try {
      await deliverStagingPassportRenewalNotices(emails);
    } catch {
      // The credentials, recipient, and link stay out of the server logs.
      console.warn("[passport-renewal] Staging notice delivery needs attention.");
    } finally {
      active = false;
    }
  };
  const timer = setInterval(() => void tick(), 10_000);
  timer.unref();
  return () => clearInterval(timer);
}
