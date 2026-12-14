
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  db, applicationPassportRenewalsTable as renewals, applicationPassportRenewalDeliveriesTable as deliveries,
  applicationPassportRenewalReadsTable as reads,
  applicationStageDocumentsTable, applicationsTable, branchesTable, auditLogsTable, documentsTable, notificationsTable, studentsTable, tasksTable, usersTable,
} from "@workspace/db";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { findMissingMandatoryTypes } from "@workspace/doc-equivalence";
import type { Request } from "express";
import { lockStaffCommands } from "./applicationWriteScope";
import { WriteAuthorityChanged } from "./writeAuthority";
import { STAFF_ROLES } from "./roles";
import { canonicalJson } from "./jsonCanonical";
import { parseFlexibleDate, isPassportExpired } from "./passportValidity";
import { validatePassportNumber } from "@workspace/portal-adapters/identity-validation";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type PassportRenewalReason = "expired" | "needs_review";
export type PassportRenewalConsent = { email: boolean; whatsapp: boolean };
export type PassportRenewalHold = {
  reason: PassportRenewalReason;
  consent: PassportRenewalConsent;
  webAttempt?: { keyHash: string; bodyHash: string };
};

export function passportRenewalReason(expiry: unknown, suppliedPassport: boolean): PassportRenewalReason | null {
  const parsed = typeof expiry === "string" ? parseFlexibleDate(expiry.trim()) : null;
  if (!parsed) return suppliedPassport ? "needs_review" : null;
  return isPassportExpired(parsed.toISOString().slice(0, 10)) ? "expired" : null;
}

export function passportRenewalConsent(body: { passportRenewalEmail?: unknown; passportRenewalWhatsApp?: unknown }): PassportRenewalConsent {
  return { email: body.passportRenewalEmail === true, whatsapp: body.passportRenewalWhatsApp === true };
}

export function webPassportRenewalAttempt(body: Record<string, unknown>): PassportRenewalHold["webAttempt"] {
  const { applicationSubmissionKey: key, leadId: _leadId, ...content } = body;
  if (typeof key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) return undefined;
  const keyHash = createHash("sha256").update("web-passport-renewal:" + key.toLowerCase()).digest("hex");
  const bodyHash = createHash("sha256").update(canonicalJson(content)).digest("hex");
  return { keyHash, bodyHash };
}

export async function findWebPassportRenewalAttempt(attempt: NonNullable<PassportRenewalHold["webAttempt"]>) {
  const [found] = await db.select({
    applicationId: applicationsTable.id,
    bodyHash: renewals.requestBodyHash,
    reason: renewals.reason,
  }).from(renewals).innerJoin(applicationsTable, eq(applicationsTable.id, renewals.applicationId))
    .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
    .where(and(eq(renewals.requestKeyHash, attempt.keyHash), isNull(applicationsTable.deletedAt), isNull(studentsTable.deletedAt)));
  return found;
}

export function passportRenewalResponse(reason: PassportRenewalReason) {
  return { status: "missing_documents" as const, missing: ["passport"], passportRenewal: reason };
}

export async function createPassportRenewalHold(
  tx: Tx,
  app: { id: number; assignedToId: number | null },
  resumeStage: string,
  hold: PassportRenewalHold,
) {
  await tx.insert(renewals).values({
    applicationId: app.id, reason: hold.reason, resumeStage, channelConsent: hold.consent,
    requestKeyHash: hold.webAttempt?.keyHash, requestBodyHash: hold.webAttempt?.bodyHash,
  });
  await syncPassportRenewalTask(tx, app.id, app.assignedToId);
  const channels = (["email", "whatsapp"] as const).filter(channel => hold.consent[channel]);
  if (channels.length) await tx.insert(deliveries).values(channels.map(channel => ({
    applicationId: app.id, channel, operationId: randomUUID(),
  })));
}

export async function syncPassportRenewalTask(tx: Tx, applicationId: number, assignedToId: number | null) {
  const [renewal] = await tx.select({ taskId: renewals.taskId, reason: renewals.reason }).from(renewals)
    .where(and(eq(renewals.applicationId, applicationId), isNull(renewals.resolvedAt))).for("update");
  if (!renewal) return;
  const [owner] = assignedToId ? await tx.select({
    id: usersTable.id, name: sql<string>`trim(concat_ws(' ', ${usersTable.firstName}, ${usersTable.lastName}))`,
    role: usersTable.role,
  }).from(usersTable)
    .innerJoin(applicationsTable, eq(applicationsTable.assignedToId, usersTable.id))
    .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
    .innerJoin(branchesTable, eq(branchesTable.id, applicationsTable.branchId))
    .where(and(eq(applicationsTable.id, applicationId), eq(usersTable.id, assignedToId),
      eq(usersTable.isActive, true), isNull(usersTable.deletedAt), isNull(studentsTable.deletedAt),
      isNull(applicationsTable.deletedAt), isNull(branchesTable.archivedAt),
      eq(studentsTable.branchId, branchesTable.id),
      or(eq(usersTable.role,"super_admin"),eq(usersTable.branchId, branchesTable.id)))).for("share") : [];
  const assignee = owner && STAFF_ROLES.some(role => role === owner.role) ? owner : null;
  const assignedTo = assignee?.id ?? null;
  const assignedToName = assignee?.name || null;
  const title = "Passport renewal · #" + applicationId;
  const detail = renewal.reason === "expired" ? "The passport has expired." : "Check the passport expiry date.";
  const description = detail + " Review the replacement passport in application #" + applicationId + ".";
  const [task] = renewal.taskId ? await tx.select({ id: tasksTable.id, assignedTo: tasksTable.assignedTo }).from(tasksTable)
    .where(eq(tasksTable.id, renewal.taskId)).for("update") : [];
  if (task && task.assignedTo === assignedTo) return;
  let taskId = task?.id;
  if (taskId) {
    await tx.update(tasksTable).set({ assignedTo, assignedToName, updatedAt: new Date() }).where(eq(tasksTable.id, taskId));
  } else {
    const [created] = await tx.insert(tasksTable).values({ title, description, assignedTo, assignedToName, priority: "high" })
      .returning({ id: tasksTable.id });
    taskId = created.id;
    await tx.update(renewals).set({ taskId }).where(eq(renewals.applicationId, applicationId));
  }
  if (assignedTo) {
    const [notice] = await tx.insert(notificationsTable).values({
      userId: assignedTo, channel: "in_app", type: "application.passport_renewal", title, body: description,
      actionUrl: "/staff/applications/" + applicationId, data: { applicationId, taskId },
    }).returning({ id: notificationsTable.id });
    await tx.execute(sql`select pg_notify('notification_events', ${JSON.stringify({
      userId: assignedTo, notificationId: notice.id, type: "application.passport_renewal", title,
    })})`);
  }
}

export async function hasOpenPassportRenewal(applicationId: number) {
  const [open] = await db.select({ id: renewals.applicationId }).from(renewals)
    .where(and(eq(renewals.applicationId, applicationId), isNull(renewals.resolvedAt)));
  return !!open;
}

const LINK_LIFETIME = 7 * 24 * 60 * 60 * 1000;

function ticketSignature(material: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("PASSPORT_RENEWAL_LINK_UNAVAILABLE");
  return createHmac("sha256", secret).update("passport-renewal-v2:" + material).digest();
}

export function passportRenewalTicket(applicationId: number, createdAt: Date, studentId: number, branchId: number) {
  const expires = createdAt.getTime() + LINK_LIFETIME;
  const payload = applicationId + "." + expires;
  return payload + "." + ticketSignature([payload, studentId, branchId].join(".")).toString("base64url");
}

export async function verifyPassportRenewalTicket(token: unknown, now = Date.now()) {
  if (typeof token !== "string" || !/^\d{1,10}\.\d{13}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [id, expires, signature] = token.split(".");
  const applicationId = Number(id);
  const expiresAt = Number(expires);
  if (!Number.isSafeInteger(applicationId) || applicationId <= 0 || applicationId > 2147483647 || expiresAt <= now) return null;
  const [subject] = await db.select({ studentId: studentsTable.id, branchId: branchesTable.id })
    .from(applicationsTable).innerJoin(studentsTable,eq(studentsTable.id,applicationsTable.studentId))
    .innerJoin(branchesTable,eq(branchesTable.id,studentsTable.branchId))
    .where(and(eq(applicationsTable.id,applicationId),eq(applicationsTable.branchId,branchesTable.id),
      isNull(branchesTable.archivedAt),isNull(applicationsTable.deletedAt),isNull(studentsTable.deletedAt)));
  if (!subject) return null;
  const expected = ticketSignature([id,expires,subject.studentId,subject.branchId].join(".")).toString("base64url");
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? { applicationId, expiresAt, ...subject } : null;
}

type RenewalTicket = { applicationId: number; expiresAt: number; studentId: number; branchId: number };

function ticketMatches(renewal: { createdAt: Date; resolvedAt: Date | null } | undefined, ticket: RenewalTicket) {
  return !!renewal && !renewal.resolvedAt && renewal.createdAt.getTime() + LINK_LIFETIME === ticket.expiresAt &&
    ticket.expiresAt > Date.now();
}

export async function isPassportRenewalTicketOpen(ticket: RenewalTicket) {
  const [renewal] = await db.select({createdAt: renewals.createdAt, resolvedAt: renewals.resolvedAt}).from(renewals)
    .innerJoin(applicationsTable, eq(applicationsTable.id, renewals.applicationId))
    .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
    .innerJoin(branchesTable, eq(branchesTable.id,applicationsTable.branchId))
    .where(and(eq(renewals.applicationId, ticket.applicationId), eq(studentsTable.id,ticket.studentId),
      eq(branchesTable.id,ticket.branchId),eq(studentsTable.branchId,ticket.branchId),
      isNull(branchesTable.archivedAt),isNull(applicationsTable.deletedAt), isNull(studentsTable.deletedAt)));
  return ticketMatches(renewal, ticket);
}

async function queuePassportRead(tx: Tx, applicationId: number, documentId: number, policyHash?: string) {
  if (!policyHash) return;
  await tx.insert(reads).values({applicationId, documentId, policyHash}).onConflictDoNothing();
}

export async function storePassportReplacement(
  ticket: RenewalTicket,
  file: { base64: string; mime: string; size: number },
  policyHash?: string,
) {
  return db.transaction(async tx => {
    const [app] = await tx.select({ studentId: applicationsTable.studentId }).from(applicationsTable)
      .where(and(eq(applicationsTable.id, ticket.applicationId), eq(applicationsTable.studentId,ticket.studentId),
        eq(applicationsTable.branchId,ticket.branchId),isNull(applicationsTable.deletedAt))).for("update");
    if (!app) return false;
    const [renewal] = await tx.select().from(renewals)
      .where(eq(renewals.applicationId, ticket.applicationId)).for("update");
    if (!renewal || !ticketMatches(renewal, ticket)) return false;
    const [student] = await tx.select({ id: studentsTable.id }).from(studentsTable)
      .innerJoin(branchesTable,eq(branchesTable.id,studentsTable.branchId))
      .where(and(eq(studentsTable.id, app.studentId),eq(branchesTable.id,ticket.branchId),isNull(branchesTable.archivedAt),
        isNull(studentsTable.deletedAt))).for("share");
    if (!student) return false;
    if (renewal.replacementDocumentId) {
      const [previous] = await tx.select({ id: documentsTable.id, fileData: documentsTable.fileData, status: documentsTable.status }).from(documentsTable)
        .where(and(eq(documentsTable.id, renewal.replacementDocumentId), eq(documentsTable.applicationId, ticket.applicationId),
          eq(documentsTable.studentId, app.studentId), eq(documentsTable.source, "passport_renewal"),
          eq(documentsTable.type, "passport"), isNull(documentsTable.deletedAt))).for("share");
      if (!previous) return false;
      if (previous.status !== "rejected") {
        if (previous.fileData !== file.base64) return "awaiting_review";
        if (previous.status === "pending") await queuePassportRead(tx, ticket.applicationId, previous.id, policyHash);
        return "received";
      }
    }
    const extension = { "application/pdf":"pdf", "image/png":"png", "image/jpeg":"jpg" }[file.mime] ?? "jpg";
    const [replacement] = await tx.insert(documentsTable).values({
      studentId: app.studentId, applicationId: ticket.applicationId, type: "passport",
      name: "Replacement passport." + extension, mimeType: file.mime, sizeBytes: file.size,
      fileData: file.base64, status: "pending", source: "passport_renewal",
    }).returning({ id: documentsTable.id });
    await tx.update(renewals).set({ replacementDocumentId: replacement.id })
      .where(eq(renewals.applicationId, ticket.applicationId));
    await queuePassportRead(tx, ticket.applicationId, replacement.id, policyHash);
    await tx.insert(auditLogsTable).values({
      action: "passport_renewal_upload_received", resource: "application", resourceId: ticket.applicationId,
      changes: JSON.stringify({ documentId: replacement.id, branchId: ticket.branchId }),
    });
    return "received";
  });
}

export function validReplacementPassport(passportNumber: string, expiry: string, issueDate: string | null) {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? parseFlexibleDate(expiry) : null;
  const issue = issueDate ? parseFlexibleDate(issueDate) : null;
  const today = new Date().toISOString().slice(0,10);
  return !!passportNumber && !validatePassportNumber(passportNumber) && !!parsed &&
    parsed.toISOString().slice(0,10) === expiry && !isPassportExpired(expiry) &&
    (!issueDate || issue?.toISOString().slice(0,10) === issueDate && issueDate <= today && issueDate < expiry);
}

export const passportReadGrants = ["applications.view","documents.view","documents.download"];
export const passportReviewGrants = [...passportReadGrants,"documents.verify","students.edit","applications.change_stage"];

export async function finishPassportRenewal(
  applicationId: number, documentId: number, req: Request, passportNumber: string,
  expiry: string, passportIssueDate: string | null, mandatory: string[],
  expected: Pick<typeof applicationsTable.$inferSelect, "programId" | "level" | "studentId" | "branchId">,
) {
  return db.transaction(async tx => {
    const actorUserId = req.user!.id;
    const { rows: [app] } = await lockStaffCommands(tx, req, [applicationId], passportReviewGrants);
    if (!app || !app.branchId || app.branchId !== expected.branchId || app.studentId !== expected.studentId ||
        app.programId !== expected.programId || app.level !== expected.level) throw new WriteAuthorityChanged();
    const [renewal] = await tx.select().from(renewals).where(eq(renewals.applicationId, app.id)).for("update");
    if (!renewal || renewal.resolvedAt || renewal.replacementDocumentId !== documentId) return false;
    const [doc] = await tx.select({
      id: documentsTable.id, name: documentsTable.name, fileData: documentsTable.fileData,
      mimeType: documentsTable.mimeType, sizeBytes: documentsTable.sizeBytes,
    }).from(documentsTable)
      .where(and(eq(documentsTable.id, documentId), eq(documentsTable.applicationId, app.id), eq(documentsTable.studentId, app.studentId),
        eq(documentsTable.type, "passport"), isNull(documentsTable.deletedAt),
        eq(documentsTable.status, "pending"), eq(documentsTable.source, "passport_renewal"), sql`length(${documentsTable.fileData}) > 0`)).for("update");
    if (!doc) return false;
    const [student] = await tx.select({ id: studentsTable.id }).from(studentsTable)
      .where(and(eq(studentsTable.id, app.studentId), isNull(studentsTable.deletedAt))).for("update");
    if (!student) return false;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"passport:" + passportNumber},0))`);
    const [duplicate] = await tx.select({ id: studentsTable.id }).from(studentsTable)
      .where(and(eq(studentsTable.passportNumber, passportNumber), isNull(studentsTable.deletedAt),
        sql`${studentsTable.id} <> ${app.studentId}`)).limit(1);
    if (duplicate) return false;

    const now = new Date();
    await tx.update(studentsTable).set({ passportNumber, passportExpiry: expiry, passportIssueDate, updatedAt: now })
      .where(eq(studentsTable.id, student.id));
    // Keep superseded bytes for the case history and prevent them from
    // satisfying future passport reuse checks on this application/profile.
    await tx.update(documentsTable).set({ status: "rejected", updatedAt: now }).where(and(
      eq(documentsTable.studentId, app.studentId), eq(documentsTable.type, "passport"), ne(documentsTable.id, doc.id),
      or(eq(documentsTable.applicationId, app.id), isNull(documentsTable.applicationId)), isNull(documentsTable.deletedAt),
    ));
    await tx.update(documentsTable).set({ status: "approved", reviewedBy: actorUserId, updatedAt: now })
      .where(eq(documentsTable.id, doc.id));
    await tx.insert(documentsTable).values({
      studentId: app.studentId, type: "passport", name: doc.name, status: "approved",
      fileData: doc.fileData, mimeType: doc.mimeType, sizeBytes: doc.sizeBytes, reviewedBy: actorUserId,
      source: "passport_renewal",
    });
    await tx.update(renewals).set({ resolvedAt: now }).where(eq(renewals.applicationId, app.id));
    if (renewal.taskId) await tx.update(tasksTable).set({ status: "done", completedAt: now, updatedAt: now })
      .where(eq(tasksTable.id, renewal.taskId));

    const types = await tx.select({ type: documentsTable.type }).from(documentsTable)
      .where(and(eq(documentsTable.studentId, app.studentId), or(isNull(documentsTable.applicationId),eq(documentsTable.applicationId,app.id)), isNull(documentsTable.deletedAt), sql`${documentsTable.status} <> 'rejected'`));
    // Keep room for other mandatory files and for any later staff stage change.
    const [anotherRequest] = await tx.select({ id: applicationStageDocumentsTable.id }).from(applicationStageDocumentsTable)
      .where(and(eq(applicationStageDocumentsTable.applicationId, app.id), eq(applicationStageDocumentsTable.isMissingDocNote, true),
        isNull(applicationStageDocumentsTable.fulfilledAt))).limit(1);
    if (app.stage === "missing_docs" && !anotherRequest && findMissingMandatoryTypes(mandatory, new Set(types.map(row => row.type))).length === 0) {
      await tx.update(applicationsTable).set({ stage: renewal.resumeStage, updatedAt: now }).where(eq(applicationsTable.id, app.id));
    }
    await tx.insert(auditLogsTable).values({
      userId: actorUserId, action: "passport_renewal_verified", resource: "application", resourceId: app.id,
      changes: JSON.stringify({ documentId, taskId: renewal.taskId, branchId: app.branchId }),
    });
    return true;
  });
}
