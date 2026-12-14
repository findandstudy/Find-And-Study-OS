import { requireActiveBranch } from "../branchAssignment";
import { isDeepStrictEqual } from "node:util";
import type { Request } from "express";
import { lockWriteActor, WriteAuthorityChanged } from "../writeAuthority";
import { ADMIN_ROLES, STAFF_ROLES } from "../roles";
import { isInBranchScope } from "../branchScope";
import { isAgentSourcedAndBlockedForStaff } from "../rbac/agentSourceScope";
import {
  applicationsTable,
  conversationsTable,
  channelAccountsTable,
  db,
  documentsTable,
  messagesTable,
  externalContactsTable,
  leadsTable,
  programsTable,
  studentsTable,
  universitiesTable,
} from "@workspace/db";
import { syncApplicationFinance } from "@workspace/portal-runner";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { normalizePhoneField } from "../textNormalize";
import { resolveRecordSeason } from "../season";
import { toE164 } from "./phone";
import {
  readApplicationIntakeState,
  syncApplicationIntakeState,
  type ApplicationIntakeState,
} from "./applicationIntakeOrchestrator";
import { intakeEvidence, type CaptureResult, type StructuredLeadFields } from "./leadCapture";
import { currentAgencyBranches } from "./matchScope";

const ACTION_LOCK_NS = 7314;

export type ApplicationIntakeActionResult = {
  state: ApplicationIntakeState;
  createdStudentId: number | null;
  createdApplicationId: number | null;
};

export function isApplicationIntakeAutoCommitEnabled(): boolean {
  return process.env.AI_APPLICATION_INTAKE_AUTO_COMMIT === "true";
}

export function isApplicationIntakeActionsEnabled(): boolean {
  return isApplicationIntakeAutoCommitEnabled()
    || process.env.AI_APPLICATION_INTAKE_ACTIONS_ENABLED === "true";
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

const EMPTY_FIELDS: StructuredLeadFields = {
  firstName: null, lastName: null, email: null, motherName: null, fatherName: null,
  program: null, language: null, country: null, city: null, university: null,
  department: null, campus: null, gender: null, checkInDate: null, duration: null,
  budget: null, level: null, dateOfBirth: null, nationality: null,
  passportNumber: null, passportIssueDate: null, passportExpiry: null,
  address: null, addressCity: null, postalCode: null, highSchool: null,
  universityBachelor: null, universityMaster: null, graduationYear: null, gpa: null,
};

function captureFromState(state: ApplicationIntakeState): CaptureResult {
  return {
    leadId: state.leadId,
    studentId: state.studentId,
    created: false,
    stage: null,
    level: state.level,
    capturedFields: { ...EMPTY_FIELDS },
  };
}

type IntakeExecution = {
  conversationId: number;
  inboundMessageId: number;
  staff?: { request: Request; authorizedState: ApplicationIntakeState };
};
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const intakeReadGrants = ["leads.view", "students.view", "applications.view"] as const;

// A metadata snapshot is never authority to link a contact or move documents.
// Lock the same identity chain and message for each of the two separate commits.
async function lockIntake(tx: Tx, opts: IntakeExecution, state: ApplicationIntakeState) {
  const req = opts.staff?.request;
  if (req) {
    const required = [...intakeReadGrants, "applications.create"];
    if (state.pendingAction === "create_student") {
      required.push("leads.edit", "leads.change_stage", "students.create");
    }
    await lockWriteActor(tx, req, required);
    if (!STAFF_ROLES.includes(req.user!.role)) throw new WriteAuthorityChanged();
  } else if (!isApplicationIntakeAutoCommitEnabled()) {
    throw new WriteAuthorityChanged();
  }
  const [conv] = await tx.select().from(conversationsTable)
    .where(eq(conversationsTable.id, opts.conversationId)).for("update");
  if (!conv?.externalContactId || conv.isArchived || conv.channel === "internal" ||
      conv.status !== "open" || (!req && (!conv.botEnabled || conv.needsHuman ||
        conv.botLastHandledMessageId !== opts.inboundMessageId)) || !isDeepStrictEqual(readApplicationIntakeState(conv.metadata), state) ||
      state.lastProcessedInboundMessageId !== opts.inboundMessageId) throw new WriteAuthorityChanged();
  if (conv.channelAccountId != null) {
    const [account] = await tx.select({ id: channelAccountsTable.id }).from(channelAccountsTable)
      .where(and(eq(channelAccountsTable.id, conv.channelAccountId), eq(channelAccountsTable.channel, conv.channel),
        eq(channelAccountsTable.isActive, true), eq(channelAccountsTable.status, "active"))).for("share");
    if (!account) throw new WriteAuthorityChanged();
  }
  const [inbound] = await tx.select({ id: messagesTable.id, channel: messagesTable.channel,
    status: messagesTable.status, metadata: messagesTable.metadata }).from(messagesTable).where(and(
    eq(messagesTable.conversationId, conv.id), eq(messagesTable.direction, "inbound"),
  )).orderBy(desc(messagesTable.id)).limit(1).for("share");
  const flags = objectValue(inbound?.metadata);
  if (inbound?.id !== opts.inboundMessageId || inbound.channel !== conv.channel ||
      !["received", "read", "sent", "delivered"].includes(inbound.status) ||
      flags.botSent || flags.simulated || flags.systemEvent || flags.botHandoffNote) throw new WriteAuthorityChanged();

  const [contact] = await tx.select().from(externalContactsTable)
    .where(eq(externalContactsTable.id, conv.externalContactId)).for("update");
  if (!contact || contact.isBlocked || contact.agentId != null || contact.channel !== conv.channel || contact.leadId !== state.leadId ||
      contact.studentId !== state.studentId) throw new WriteAuthorityChanged();
  const [lead] = state.leadId ? await tx.select().from(leadsTable)
    .where(and(eq(leadsTable.id, state.leadId), isNull(leadsTable.deletedAt))).for("update") : [];
  const [student] = state.studentId ? await tx.select().from(studentsTable)
    .where(and(eq(studentsTable.id, state.studentId), isNull(studentsTable.deletedAt))).for("share") : [];
  if ((state.leadId && !lead) || (state.studentId && !student) ||
      (lead && lead.convertedStudentId !== state.studentId) ||
      (student && lead && (student.agentId !== lead.agentId || student.branchId !== lead.branchId))) {
    throw new WriteAuthorityChanged();
  }
  const branchId = await requireActiveBranch(tx, student?.branchId ?? lead?.branchId);
  const agentId = student?.agentId ?? lead?.agentId;
  if (agentId != null && !(await currentAgencyBranches(tx, agentId)).includes(branchId)) throw new WriteAuthorityChanged();
  if (req) {
    const user = req.user!;
    const owner = student?.assignedToId ?? lead?.assignedToId ?? conv.assignedToId;
    if (!ADMIN_ROLES.includes(user.role) && owner !== user.id) throw new WriteAuthorityChanged();
    for (const row of [lead, student]) {
      if (row && (isAgentSourcedAndBlockedForStaff(user, row.agentId) ||
          !await isInBranchScope(user.id, user.role, row.branchId, user))) throw new WriteAuthorityChanged();
    }
  }
  return { contact, lead, student };
}

async function requireIdentityReview(tx: Tx, conversationId: number, state: ApplicationIntakeState) {
  const review: ApplicationIntakeState = {
    ...state, phase: "needs_review", pendingAction: null, updatedAt: new Date().toISOString(),
    reviewReason: "A student identity needs staff verification before any records can be linked.",
  };
  await tx.update(conversationsTable).set({
    metadata: sql`jsonb_set(${conversationsTable.metadata}, '{aiApplicationIntake}', ${JSON.stringify(review)}::jsonb)`,
  }).where(eq(conversationsTable.id, conversationId));
  return review;
}

async function createStudentFromReadyLead(opts: IntakeExecution, state: ApplicationIntakeState) {
  if (!state.leadId) throw new Error("AI intake has no linked lead");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ACTION_LOCK_NS}, ${state.leadId})`);
    const { lead, contact, student: linked } = await lockIntake(tx, opts, state);
    if (!lead || linked) throw new WriteAuthorityChanged();
    if (!lead.firstName?.trim() || !lead.lastName?.trim() || !lead.email?.trim() || !lead.phone?.trim()) {
      throw new Error("Lead identity is incomplete");
    }

    const profile = objectValue(objectValue(lead.educationData).applicationIntake);
    const normalizedEmail = lead.email.trim().toLowerCase();
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${normalizedEmail}, 0))`);
    const matchingStudents = await tx.select({ id: studentsTable.id }).from(studentsTable).where(and(
      sql`lower(trim(${studentsTable.email})) = ${normalizedEmail}`,
      isNull(studentsTable.deletedAt),
    )).limit(1);
    if (matchingStudents.length) return requireIdentityReview(tx, opts.conversationId, state);

    const passportNumber = text(profile.passportNumber)?.toUpperCase() ?? null;
    if (passportNumber) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${passportNumber}, 1))`);
      const passportMatches = await tx.select({ id: studentsTable.id }).from(studentsTable).where(and(
        sql`upper(trim(${studentsTable.passportNumber})) = ${passportNumber}`,
        isNull(studentsTable.deletedAt),
      )).limit(1);
      if (passportMatches.length) return requireIdentityReview(tx, opts.conversationId, state);
    }

    const values = {
      branchId: lead.branchId,
      firstName: lead.firstName,
      lastName: lead.lastName,
      email: normalizedEmail,
      phone: normalizePhoneField(lead.phone),
      phoneE164: lead.phoneE164 || toE164(normalizePhoneField(lead.phone)),
      nationality: lead.nationality || text(profile.nationality),
      dateOfBirth: text(profile.dateOfBirth),
      gender: text(profile.gender)?.toLowerCase() ?? null,
      passportNumber,
      passportIssueDate: text(profile.passportIssueDate),
      passportExpiry: text(profile.passportExpiry),
      motherName: lead.motherName || text(profile.motherName),
      fatherName: lead.fatherName || text(profile.fatherName),
      address: text(profile.address),
      addressCity: text(profile.addressCity),
      postalCode: text(profile.postalCode),
      highSchool: text(profile.highSchool),
      universityBachelor: text(profile.universityBachelor),
      universityMaster: text(profile.universityMaster),
      graduationYear: text(profile.graduationYear)
        ? Number.parseInt(text(profile.graduationYear)!, 10) || null
        : null,
      gpa: text(profile.gpa),
      interestedLevel: lead.interestedLevel,
      season: lead.season,
      status: "active",
      agentId: lead.agentId,
      assignedToId: lead.assignedToId,
      originType: lead.originType || "direct",
      originEntityType: lead.originEntityType,
      originEntityId: lead.originEntityId,
      originDisplayName: lead.originDisplayName || "Find And Study",
      originLocked: true,
      originLeadId: lead.id,
    };

    const [student] = await tx.insert(studentsTable).values(values).returning();
    if (!student) throw new Error("Student could not be created");

    await tx.update(documentsTable).set({ studentId: student.id })
      .where(and(eq(documentsTable.leadId, lead.id), isNull(documentsTable.studentId),
        isNull(documentsTable.applicationId), isNull(documentsTable.deletedAt)));
    await tx.update(leadsTable).set({
      status: "converted",
      convertedStudentId: student.id,
    }).where(eq(leadsTable.id, lead.id));
    await tx.update(externalContactsTable).set({ studentId: student.id })
      .where(eq(externalContactsTable.id, contact.id));
    return student.id;
  });
}

async function createApplicationFromReadyIntake(opts: IntakeExecution, state: ApplicationIntakeState): Promise<number> {
  const universityName = state.programCandidate?.universityName;
  if (!state.studentId || !state.programCandidate || !universityName) {
    throw new Error("AI intake does not have a confirmed Student and programme");
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ACTION_LOCK_NS}, ${state.studentId})`);
    const { student } = await lockIntake(tx, opts, state);
    if (!student) throw new WriteAuthorityChanged();
    const season = await resolveRecordSeason(undefined, student.season, tx);
    const [existing] = await tx.select({ id: applicationsTable.id, branchId: applicationsTable.branchId,
      agentId: applicationsTable.agentId, universityId: applicationsTable.universityId }).from(applicationsTable).where(and(
      eq(applicationsTable.studentId, state.studentId!),
      eq(applicationsTable.programId, state.programCandidate!.programId),
      eq(applicationsTable.season, season),
      isNull(applicationsTable.deletedAt),
    )).for("share");
    if (existing) {
      if (existing.branchId !== student.branchId || existing.agentId !== student.agentId ||
          existing.universityId !== state.programCandidate!.universityId) throw new WriteAuthorityChanged();
      return existing.id;
    }
    const evidence = await intakeEvidence({ studentId: student.id, leadId: state.leadId, level: state.level }, tx);
    if (!evidence.approved) throw new WriteAuthorityChanged();
    const [program] = await tx.select().from(programsTable).where(and(
      eq(programsTable.id, state.programCandidate!.programId),
      eq(programsTable.isActive, true),
      eq(programsTable.universityId, state.programCandidate!.universityId),
      eq(programsTable.name, state.programCandidate!.programName),
    )).for("share");
    if (!program) throw new Error("Confirmed programme is no longer active");
    const [university] = await tx.select().from(universitiesTable).where(and(
      eq(universitiesTable.id, program.universityId), eq(universitiesTable.isActive, true),
      eq(universitiesTable.name, universityName),
      eq(universitiesTable.status, "open"),
    )).for("share");
    if (!university) throw new Error("Confirmed university no longer exists");

    const [application] = await tx.insert(applicationsTable).values({
      studentId: student.id,
      leadId: state.leadId,
      programId: program.id,
      universityId: university.id,
      programName: program.name,
      universityName: university.name,
      country: university.country,
      level: program.degree,
      instructionLanguage: program.language,
      intake: program.intakes,
      tuitionFee: program.tuitionFee,
      discountedFee: program.discountedFee,
      scholarship: program.scholarship,
      commissionRate: program.commissionRate,
      serviceFeeAmount: program.serviceFeeAmount,
      applicationFee: program.applicationFee,
      enrollmentFee: program.enrollmentFee,
      depositFee: program.depositFee,
      advancedFee: program.advancedFee,
      languageFee: program.languageFee,
      currency: program.currency,
      stage: "inquiry",
      season,
      agentId: student.agentId,
      assignedToId: student.assignedToId,
      branchId: student.branchId,
      createdSource: "automation",
      originType: student.originType,
      originEntityType: student.originEntityType,
      originEntityId: student.originEntityId,
      originDisplayName: student.originDisplayName,
      originLocked: true,
      originStudentId: student.id,
    }).returning({ id: applicationsTable.id });
    if (!await syncApplicationFinance(application.id, tx)) throw new WriteAuthorityChanged();
    return application.id;
  });
}

/**
 * Execute at most the two guarded CRM commits in order: Lead -> Student, then
 * Student -> exact Application. Re-running is safe; locks and exact duplicate
 * checks return the existing canonical rows.
 *
 * This deliberately does NOT submit an application to a university portal.
 * Portal submission remains a separate reviewed action with its own preflight.
 */
export async function executeApplicationIntakePendingActions(opts: IntakeExecution): Promise<ApplicationIntakeActionResult> {
  if (!isApplicationIntakeActionsEnabled()) {
    throw new Error("AI application intake actions are disabled");
  }
  if (!opts.staff && !isApplicationIntakeAutoCommitEnabled()) throw new WriteAuthorityChanged();
  const [conversation] = await db.select({ metadata: conversationsTable.metadata })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, opts.conversationId));
  let state = readApplicationIntakeState(conversation?.metadata);
  if (!state) throw new Error("Application intake state is not initialized");
  if (opts.staff && !isDeepStrictEqual(opts.staff.authorizedState, state)) throw new WriteAuthorityChanged();
  let createdStudentId: number | null = null;
  let createdApplicationId: number | null = null;

  if (state.pendingAction === "create_student" && state.phase === "ready_for_student") {
    const outcome = await createStudentFromReadyLead(opts, state);
    if (typeof outcome !== "number") return { state: outcome, createdStudentId: null, createdApplicationId: null };
    createdStudentId = outcome;
    state = await syncApplicationIntakeState({
      conversationId: opts.conversationId,
      inboundMessageId: opts.inboundMessageId,
      expectedState: state,
      capture: { ...captureFromState(state), studentId: createdStudentId },
    });
  }
  if (state.pendingAction === "create_application" && state.phase === "ready_for_application") {
    createdApplicationId = await createApplicationFromReadyIntake(opts, state);
    state = await syncApplicationIntakeState({
      conversationId: opts.conversationId,
      inboundMessageId: opts.inboundMessageId,
      expectedState: state,
      capture: captureFromState(state),
    });
  }
  return { state, createdStudentId, createdApplicationId };
}
