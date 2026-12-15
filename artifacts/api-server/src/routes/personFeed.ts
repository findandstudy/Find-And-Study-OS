import { crmAction } from "../lib/auth";
import { Router, type Request } from "express";
import { db, leadsTable, studentsTable, applicationsTable, notesTable, followUpsTable, auditLogsTable, usersTable, externalContactsTable } from "@workspace/db";
import { and, eq, or, inArray, isNull, desc, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole } from "../lib/auth";
import { STAFF_ROLES, ADMIN_ROLES, AGENT_ROLES, isAgentRole, isStaffRole } from "../lib/roles";
import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { canAccessAssignedRecord } from "../lib/permissions";
import { requireActiveBranch } from "../lib/branchAssignment";
import { currentApplicationAgencyAuthority } from "../lib/applicationAgencyAuthority";
import { lockAssignmentTarget } from "../lib/applicationWriteScope";
import { feedBus, personKeys } from "../lib/feedBus";

const router = Router();

type PersonFeedTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function writePersonFeedAudit(
  tx: PersonFeedTransaction,
  req: any,
  action: string,
  resource: string,
  resourceId: number,
  changes: Record<string, unknown>,
): Promise<void> {
  await tx.insert(auditLogsTable).values({
    userId: req.user!.id,
    action,
    resource,
    resourceId,
    changes: JSON.stringify(changes),
    ipAddress: req.ip || null,
  });
}

const STATUS_CHANGE_ACTIONS = new Set([
  "update_lead", "update_student", "convert_lead",
  "create_lead", "create_student",
]);

const contextQuerySchema = z.object({
  context: z.enum(["lead", "student", "application"]),
  id: z.string().regex(/^\d+$/).transform(Number),
  before: z.string().optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).optional(),
});

interface PersonIds {
  leadId: number | null;
  studentId: number | null;
  applicationId: number | null;
}

async function resolvePersonIds(context: string, id: number): Promise<PersonIds | null> {
  if (context === "lead") {
    const [lead] = await db.select({ id: leadsTable.id, convertedStudentId: leadsTable.convertedStudentId })
      .from(leadsTable).where(and(eq(leadsTable.id, id), isNull(leadsTable.deletedAt)));
    if (!lead) return null;
    return { leadId: lead.id, studentId: lead.convertedStudentId ?? null, applicationId: null };
  }
  if (context === "student") {
    const [student] = await db.select({ id: studentsTable.id, originLeadId: studentsTable.originLeadId })
      .from(studentsTable).where(and(eq(studentsTable.id, id), isNull(studentsTable.deletedAt)));
    if (!student) return null;
    return { leadId: student.originLeadId ?? null, studentId: student.id, applicationId: null };
  }
  if (context === "application") {
    const [app] = await db.select({ id: applicationsTable.id, studentId: applicationsTable.studentId })
      .from(applicationsTable).where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
    if (!app) return null;
    const [student] = await db.select({ id: studentsTable.id, originLeadId: studentsTable.originLeadId })
      .from(studentsTable).where(and(eq(studentsTable.id, app.studentId), isNull(studentsTable.deletedAt)));
    if (!student) return null;
    return { leadId: student.originLeadId ?? null, studentId: student.id, applicationId: app.id };
  }
  return null;
}

type AccessResult = { ok: true; isStaff: boolean } | { ok: false; status: number; error: string };

// A feed can span a converted lead, student and application. A caller must be able
// to see each linked record. Re-read the exact links under the mutation lock.
async function lockPersonFeed(tx: PersonFeedTransaction, req: Request, ids: PersonIds, context: string,
  write = false, assignedTo?: number | null) {
  const actor = req.user!;
  const grants = await lockWriteActor(tx, req, [
    ...(ids.leadId ? ["leads.view"] : []), ...(ids.studentId ? ["students.view"] : []),
    ...(ids.applicationId ? ["applications.view"] : []),
    ...(write ? [ids.studentId ? "students.edit" : "leads.edit"] : []),
  ]);
  const [student] = ids.studentId ? await tx.select({ origin: studentsTable.originLeadId,
    branchId: studentsTable.branchId, agentId: studentsTable.agentId, assigned: studentsTable.assignedToId })
    .from(studentsTable).where(and(eq(studentsTable.id, ids.studentId), isNull(studentsTable.deletedAt))).for("share") : [];
  const [lead] = ids.leadId ? await tx.select({ converted: leadsTable.convertedStudentId,
    branchId: leadsTable.branchId, agentId: leadsTable.agentId, assigned: leadsTable.assignedToId })
    .from(leadsTable).where(and(eq(leadsTable.id, ids.leadId), isNull(leadsTable.deletedAt))).for("share") : [];
  const [app] = ids.applicationId ? await tx.select({ studentId: applicationsTable.studentId,
    branchId: applicationsTable.branchId, agentId: applicationsTable.agentId, assigned: applicationsTable.assignedToId })
    .from(applicationsTable).where(and(eq(applicationsTable.id, ids.applicationId), isNull(applicationsTable.deletedAt))).for("share") : [];
  const primary = student ?? lead;
  if (!primary?.branchId || (ids.studentId && !student) || (ids.leadId && !lead) ||
      (ids.applicationId && (!app || app.studentId !== ids.studentId)) ||
      (context === "lead" ? lead?.converted !== ids.studentId : student?.origin !== ids.leadId) ||
      (lead?.converted && lead.converted !== ids.studentId) || (student?.origin && student.origin !== ids.leadId)) {
    throw new WriteAuthorityChanged();
  }
  const branchId = await requireActiveBranch(tx, primary.branchId);
  const isStaff = isStaffRole(actor.role);
  if (isStaff) {
    if (actor.role !== "super_admin" && actor.branchId !== branchId) throw new WriteAuthorityChanged();
  } else {
    if (!isAgentRole(actor.role) || !primary.agentId || !await currentApplicationAgencyAuthority(tx,
        { ...actor, managingAgentId: actor.managingAgentId ?? null }, primary.agentId, branchId)) throw new WriteAuthorityChanged();
  }
  for (const entry of [student, lead, app]) {
    if (!entry) continue;
    if (entry.branchId !== branchId || entry.agentId !== primary.agentId ||
        (isStaff && actor.role !== "super_admin" && !canAccessAssignedRecord(grants,
          entry === app ? entry.assigned ?? student?.assigned ?? null : entry.assigned, actor.id))) throw new WriteAuthorityChanged();
  }
  if (assignedTo !== undefined && assignedTo !== actor.id) {
    if (!isStaff || !grants.has("records.change_assigned")) throw new WriteAuthorityChanged();
    await lockAssignmentTarget(tx, assignedTo, [{branchId}]);
  }
  return isStaff;
}

async function checkPersonAccess(req: Request, ids: PersonIds, context: string): Promise<AccessResult> {
  try {
    const isStaff = await db.transaction(tx => lockPersonFeed(tx, req, ids, context));
    return { ok: true, isStaff };
  } catch (error) {
    if (error instanceof WriteAuthorityChanged || [403, 422].includes(Number((error as {status?: number})?.status)))
      return { ok: false, status: 403, error: "Access denied" };
    throw error;
  }
}

function followUpScope(ids: PersonIds) {
  return and(
    ids.leadId ? or(isNull(followUpsTable.leadId), eq(followUpsTable.leadId, ids.leadId)) : isNull(followUpsTable.leadId),
    ids.studentId ? or(isNull(followUpsTable.studentId), eq(followUpsTable.studentId, ids.studentId)) : isNull(followUpsTable.studentId),
    or(ids.leadId ? eq(followUpsTable.leadId, ids.leadId) : undefined,
       ids.studentId ? eq(followUpsTable.studentId, ids.studentId) : undefined),
  );
}

function buildNotesConditions(ids: PersonIds) {
  const conds: ReturnType<typeof eq>[] = [];
  if (ids.leadId) conds.push(and(eq(notesTable.resourceType, "lead"), eq(notesTable.resourceId, ids.leadId)) as any);
  if (ids.studentId) conds.push(and(eq(notesTable.resourceType, "student"), eq(notesTable.resourceId, ids.studentId)) as any);
  if (ids.applicationId) conds.push(and(eq(notesTable.resourceType, "application"), eq(notesTable.resourceId, ids.applicationId)) as any);
  return conds;
}

router.get("/persons/feed", crmAction("leads.view", "students.view"), requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const parsed = contextQuerySchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid query params", details: parsed.error.flatten() }); return; }

  const { context, id, before, limit: rawLimit } = parsed.data;
  const limit = Math.min(rawLimit ?? 50, 100);
  const beforeDate = before ? new Date(before) : null;

  const ids = await resolvePersonIds(context, id);
  if (!ids) { res.status(404).json({ error: "Not found" }); return; }

  const access = await checkPersonAccess(req, ids, context);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const { isStaff } = access;

  const notesOrConds = buildNotesConditions(ids);
  if (notesOrConds.length === 0) {
    res.json({ data: [], meta: { leadId: ids.leadId, studentId: ids.studentId, applicationId: ids.applicationId } });
    return;
  }

  const [rawNotes, rawFollowUps, rawAudits] = await Promise.all([
    db.select({
      id: notesTable.id,
      content: notesTable.content,
      isInternal: notesTable.isInternal,
      authorId: notesTable.authorId,
      authorName: sql<string | null>`(SELECT NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), '') FROM users u WHERE u.id = ${notesTable.authorId})`,
      resourceType: notesTable.resourceType,
      resourceId: notesTable.resourceId,
      createdAt: notesTable.createdAt,
    }).from(notesTable).where(
      and(
        or(...notesOrConds),
        ...(!isStaff ? [eq(notesTable.isInternal, false)] : []),
        ...(beforeDate ? [lt(notesTable.createdAt, beforeDate)] : []),
      )
    ).orderBy(desc(notesTable.createdAt)).limit(limit),

    db.select({
      id: followUpsTable.id,
      title: followUpsTable.title,
      scheduledAt: followUpsTable.scheduledAt,
      completed: followUpsTable.completed,
      completedAt: followUpsTable.completedAt,
      assignedToId: followUpsTable.assignedToId,
      assignedToName: sql<string | null>`(SELECT NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), '') FROM users u WHERE u.id = ${followUpsTable.assignedToId})`,
      notes: followUpsTable.notes,
      leadId: followUpsTable.leadId,
      studentId: followUpsTable.studentId,
      resourceType: followUpsTable.resourceType,
      createdAt: followUpsTable.createdAt,
      updatedAt: followUpsTable.updatedAt,
    }).from(followUpsTable).where(
      and(
        followUpScope(ids),
        ...(beforeDate ? [lt(followUpsTable.createdAt, beforeDate)] : []),
      )
    ).orderBy(desc(followUpsTable.createdAt)).limit(limit),

    isStaff ? db.select({
      id: auditLogsTable.id,
      action: auditLogsTable.action,
      resource: auditLogsTable.resource,
      resourceId: auditLogsTable.resourceId,
      changes: auditLogsTable.changes,
      userId: auditLogsTable.userId,
      actorName: sql<string | null>`(SELECT NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), '') FROM users u WHERE u.id = ${auditLogsTable.userId})`,
      createdAt: auditLogsTable.createdAt,
    }).from(auditLogsTable).where(
      and(
        inArray(auditLogsTable.action, [...STATUS_CHANGE_ACTIONS]),
        or(
          ...(ids.leadId ? [and(eq(auditLogsTable.resource, "lead"), eq(auditLogsTable.resourceId, ids.leadId))] : []),
          ...(ids.studentId ? [and(eq(auditLogsTable.resource, "student"), eq(auditLogsTable.resourceId, ids.studentId))] : []),
        ),
        ...(beforeDate ? [lt(auditLogsTable.createdAt, beforeDate)] : []),
      )
    ).orderBy(desc(auditLogsTable.createdAt)).limit(limit) : Promise.resolve([]),
  ]);

  type FeedItem = {
    id: string; type: string; ts: string;
    [key: string]: unknown;
  };

  const feedItems: FeedItem[] = [
    ...rawNotes.map(n => ({
      id: `note_${n.id}`,
      type: "note",
      ts: n.createdAt.toISOString(),
      noteId: n.id,
      content: n.content,
      isInternal: n.isInternal,
      authorId: n.authorId,
      authorName: n.authorName,
      entityType: n.resourceType,
      entityId: n.resourceId,
    })),
    ...rawFollowUps.map(fu => ({
      id: `followup_${fu.id}`,
      type: "follow_up",
      ts: fu.createdAt.toISOString(),
      followUpId: fu.id,
      title: fu.title,
      dueAt: fu.scheduledAt?.toISOString() ?? null,
      completed: fu.completed,
      completedAt: fu.completedAt?.toISOString() ?? null,
      assignedToId: fu.assignedToId,
      assignedToName: fu.assignedToName,
      followUpNotes: fu.notes,
      entityType: fu.resourceType ?? (fu.studentId ? "student" : "lead"),
    })),
    ...rawAudits.map(a => {
      let changes: Record<string, unknown> | null = null;
      try { changes = a.changes ? JSON.parse(a.changes) : null; } catch { /* ignore */ }
      const hasStatusInChanges = changes && "status" in changes;
      if (!hasStatusInChanges && !["convert_lead", "create_lead", "create_student"].includes(a.action)) return null;
      return {
        id: `audit_${a.id}`,
        type: "status_change",
        ts: a.createdAt.toISOString(),
        auditId: a.id,
        action: a.action,
        entityType: a.resource,
        entityId: a.resourceId,
        actorId: a.userId,
        actorName: a.actorName,
        auditChanges: changes,
      };
    }).filter((x): x is NonNullable<typeof x> => x !== null),
  ];

  feedItems.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());
  const paged = feedItems.slice(0, limit);

  res.json({
    data: paged,
    meta: {
      leadId: ids.leadId,
      studentId: ids.studentId,
      applicationId: ids.applicationId,
      hasMore: feedItems.length > limit,
    },
  });
});

const addNoteBodySchema = z.object({
  content: z.string().min(1).max(4000),
  isInternal: z.boolean().default(false),
});

router.post("/persons/feed/notes", crmAction("leads.edit", "students.edit"), requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const parsed = contextQuerySchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid query params" }); return; }

  const bodyParsed = addNoteBodySchema.safeParse(req.body);
  if (!bodyParsed.success) { res.status(400).json({ error: "Invalid body", details: bodyParsed.error.flatten() }); return; }

  const { context, id } = parsed.data;
  const { content, isInternal } = bodyParsed.data;

  const ids = await resolvePersonIds(context, id);
  if (!ids) { res.status(404).json({ error: "Not found" }); return; }

  const access = await checkPersonAccess(req, ids, context);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  if (isInternal && !access.isStaff) {
    res.status(403).json({ error: "Only staff can create internal notes" });
    return;
  }

  // canonical anchor: student if available, else lead
  const resourceType = ids.studentId ? "student" : "lead";
  const resourceId = (ids.studentId ?? ids.leadId)!;

  const note = await db.transaction(async (tx) => {
    await lockPersonFeed(tx, req, ids, context, true);
    const [created] = await tx.insert(notesTable).values({
      content,
      authorId: req.user!.id,
      resourceType,
      resourceId,
      isInternal,
    }).returning();
    await writePersonFeedAudit(tx, req, "create_note", resourceType, resourceId, {
      noteId: created.id,
      isInternal,
    });
    return created;
  });

  feedBus.publish({ personKeys: personKeys(ids.leadId, ids.studentId), action: "note_added", itemId: note.id });

  res.status(201).json({
    data: {
      id: `note_${note.id}`,
      type: "note",
      ts: note.createdAt.toISOString(),
      noteId: note.id,
      content: note.content,
      isInternal: note.isInternal,
      authorId: note.authorId,
      entityType: resourceType,
      entityId: resourceId,
    },
  });
});

router.delete("/persons/feed/notes/:noteId", crmAction("leads.edit", "students.edit"), requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const parsedQ = contextQuerySchema.safeParse(req.query);
  if (!parsedQ.success) { res.status(400).json({ error: "Invalid query params" }); return; }

  const noteId = parseInt(req.params["noteId"] as string, 10);
  if (isNaN(noteId)) { res.status(400).json({ error: "Invalid noteId" }); return; }

  const { context, id } = parsedQ.data;
  const ids = await resolvePersonIds(context, id);
  if (!ids) { res.status(404).json({ error: "Not found" }); return; }

  const access = await checkPersonAccess(req, ids, context);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const contextOrConds = buildNotesConditions(ids);
  const [note] = await db.select().from(notesTable).where(
    and(eq(notesTable.id, noteId), or(...contextOrConds), access.isStaff ? undefined : eq(notesTable.isInternal, false)),
  );
  if (!note) { res.status(404).json({ error: "Note not found" }); return; }

  if (note.authorId !== req.user!.id && !access.isStaff) {
    res.status(403).json({ error: "Can only delete your own notes" });
    return;
  }

  const deleted = await db.transaction(async (tx) => {
    await lockPersonFeed(tx, req, ids, context, true);
    const removed = await tx.delete(notesTable).where(and(eq(notesTable.id, noteId), or(...contextOrConds), eq(notesTable.authorId, note.authorId!), access.isStaff ? undefined : eq(notesTable.isInternal, false))).returning({ id: notesTable.id });
    if (removed.length === 0) return false;
    await writePersonFeedAudit(tx, req, "delete_note", note.resourceType, note.resourceId, { noteId });
    return true;
  });
  if (!deleted) { res.status(404).json({ error: "Note not found" }); return; }
  feedBus.publish({ personKeys: personKeys(ids.leadId, ids.studentId), action: "note_deleted", itemId: noteId });

  res.status(204).end();
});

const addFollowUpBodySchema = z.object({
  title: z.string().min(1).max(500),
  scheduledAt: z.string().refine(s => !isNaN(Date.parse(s)), { message: "Invalid date" }),
  notes: z.string().max(2000).optional(),
  assignedToId: z.number().int().positive().optional(),
});

router.post("/persons/feed/follow-ups", crmAction("leads.edit", "students.edit"), requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const parsedQ = contextQuerySchema.safeParse(req.query);
  if (!parsedQ.success) { res.status(400).json({ error: "Invalid query params" }); return; }

  const bodyParsed = addFollowUpBodySchema.safeParse(req.body);
  if (!bodyParsed.success) { res.status(400).json({ error: "Invalid body", details: bodyParsed.error.flatten() }); return; }

  const { context, id } = parsedQ.data;
  const ids = await resolvePersonIds(context, id);
  if (!ids) { res.status(404).json({ error: "Not found" }); return; }

  const access = await checkPersonAccess(req, ids, context);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const resourceType: "lead" | "student" = ids.studentId ? "student" : "lead";

  const fu = await db.transaction(async (tx) => {
    await lockPersonFeed(tx, req, ids, context, true, bodyParsed.data.assignedToId);
    const [created] = await tx.insert(followUpsTable).values({
      leadId: ids.leadId,
      studentId: ids.studentId,
      resourceType,
      title: bodyParsed.data.title,
      scheduledAt: new Date(bodyParsed.data.scheduledAt),
      notes: bodyParsed.data.notes ?? null,
      assignedToId: bodyParsed.data.assignedToId ?? req.user!.id,
      createdById: req.user!.id,
    }).returning();
    await writePersonFeedAudit(tx, req, "create_follow_up", resourceType, (ids.studentId ?? ids.leadId)!, {
      followUpId: created.id,
    });
    return created;
  });

  feedBus.publish({ personKeys: personKeys(ids.leadId, ids.studentId), action: "followup_added", itemId: fu.id });

  res.status(201).json({
    data: {
      id: `followup_${fu.id}`,
      type: "follow_up",
      ts: fu.createdAt.toISOString(),
      followUpId: fu.id,
      title: fu.title,
      dueAt: fu.scheduledAt?.toISOString() ?? null,
      completed: fu.completed,
      assignedToId: fu.assignedToId,
      entityType: resourceType,
    },
  });
});

const patchFollowUpBodySchema = z.object({
  completed: z.boolean().optional(),
  title: z.string().min(1).max(500).optional(),
  scheduledAt: z.string().refine(s => !isNaN(Date.parse(s)), { message: "Invalid date" }).optional(),
  notes: z.string().max(2000).nullable().optional(),
  assignedToId: z.number().int().positive().nullable().optional(),
});

router.patch("/persons/feed/follow-ups/:fuId", crmAction("leads.edit", "students.edit"), requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const parsedQ = contextQuerySchema.safeParse(req.query);
  if (!parsedQ.success) { res.status(400).json({ error: "Invalid query params" }); return; }

  const fuId = parseInt(req.params["fuId"] as string, 10);
  if (isNaN(fuId)) { res.status(400).json({ error: "Invalid fuId" }); return; }

  const bodyParsed = patchFollowUpBodySchema.safeParse(req.body);
  if (!bodyParsed.success) { res.status(400).json({ error: "Invalid body" }); return; }

  const { context, id } = parsedQ.data;
  const ids = await resolvePersonIds(context, id);
  if (!ids) { res.status(404).json({ error: "Not found" }); return; }

  const access = await checkPersonAccess(req, ids, context);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const updates: Record<string, unknown> = { updatedById: req.user!.id };
  const { completed, title, scheduledAt, notes, assignedToId } = bodyParsed.data;
  if (completed !== undefined) {
    updates.completed = completed;
    updates.completedAt = completed ? new Date() : null;
  }
  if (title !== undefined) updates.title = title;
  if (scheduledAt !== undefined) updates.scheduledAt = new Date(scheduledAt);
  if (notes !== undefined) updates.notes = notes;
  if (assignedToId !== undefined) updates.assignedToId = assignedToId;

  const updated = await db.transaction(async (tx) => {
    await lockPersonFeed(tx, req, ids, context, true, bodyParsed.data.assignedToId);
    const [saved] = await tx.update(followUpsTable).set(updates as any).where(
      and(eq(followUpsTable.id, fuId), followUpScope(ids)),
    ).returning();
    if (!saved) return null;
    await writePersonFeedAudit(
      tx,
      req,
      "update_follow_up",
      saved.resourceType ?? (saved.studentId ? "student" : "lead"),
      (saved.studentId ?? saved.leadId)!,
      { followUpId: fuId, fields: Object.keys(bodyParsed.data).sort() },
    );
    return saved;
  });
  if (!updated) { res.status(404).json({ error: "Follow-up not found" }); return; }

  feedBus.publish({ personKeys: personKeys(ids.leadId, ids.studentId), action: "followup_updated", itemId: fuId });

  res.json({ data: updated });
});

router.get("/persons/feed/stream", crmAction("leads.view", "students.view"), requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const parsed = contextQuerySchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid query params" }); return; }

  const { context, id } = parsed.data;
  const ids = await resolvePersonIds(context, id);
  if (!ids) { res.status(404).json({ error: "Not found" }); return; }

  const access = await checkPersonAccess(req, ids, context);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const myKeys = new Set(personKeys(ids.leadId, ids.studentId));

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof (res as any).flushHeaders === "function") (res as any).flushHeaders();
  res.write(`retry: 5000\n\n`);

  const ping = setInterval(() => {
    try { res.write(`event: heartbeat\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`); } catch { /* ignore */ }
  }, 25000);

  const handler = async (event: { personKeys: string[]; action: string; itemId: number }) => {
    if (!event.personKeys.some(k => myKeys.has(k))) return;
    try {
      const accessNow = await checkPersonAccess(req, ids, context);
      if (!accessNow.ok || res.writableEnded) { cleanup(); return; }
      if (!accessNow.isStaff && event.action.startsWith("note_")) {
        // A deleted note no longer carries a visibility proof.
        if (event.action === "note_deleted") return;
        const [visible] = await db.select({id: notesTable.id}).from(notesTable).where(and(
          eq(notesTable.id, event.itemId), eq(notesTable.isInternal, false), or(...buildNotesConditions(ids))));
        if (!visible) return;
      }
      res.write(`event: feed_update\n`);
      res.write(`data: ${JSON.stringify({ action: event.action, itemId: event.itemId })}\n\n`);
    } catch { cleanup(); }
  };

  const unsubscribe = feedBus.subscribe(handler);
  const cleanup = () => {
    clearInterval(ping);
    unsubscribe();
    try { res.end(); } catch { /* ignore */ }
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
});

export default router;
