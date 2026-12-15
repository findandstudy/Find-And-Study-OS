import { crmAction } from "../lib/auth";
import { Router, type IRouter, type Request } from "express";
import { db, tasksTable, usersTable, auditLogsTable, applicationPassportRenewalsTable, type TaskNote } from "@workspace/db";
import { eq, and, desc, isNull, isNotNull, or, sql, inArray } from "drizzle-orm";
import { requireAuth, requireRole, requireAgentStaffPermission } from "../lib/auth";
import { ADMIN_ROLES, STAFF_ROLES } from "../lib/roles";
import { taskScope } from "../lib/taskScope";
import { getEffectivePermissionSet } from "../lib/permissions";
import { lockWriteActor, WriteAuthorityChanged, handleWriteAuthorityError } from "../lib/writeAuthority";
import { dispatchNotification } from "../lib/notificationDispatcher";

const router: IRouter = Router();

const VALID_PRIORITIES = ["low", "medium", "high"] as const;
const VALID_STATUSES = ["todo", "in_progress", "done"] as const;

type Priority = (typeof VALID_PRIORITIES)[number];
type Status = (typeof VALID_STATUSES)[number];

function isValidPriority(value: unknown): value is Priority {
  return typeof value === "string" && (VALID_PRIORITIES as readonly string[]).includes(value);
}
function isValidStatus(value: unknown): value is Status {
  return typeof value === "string" && (VALID_STATUSES as readonly string[]).includes(value);
}

function isAdmin(role: string): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = NonNullable<Request["user"]>;

function assignable(actor: Actor) {
  return and(inArray(usersTable.role, [...STAFF_ROLES]), eq(usersTable.isActive,true), isNull(usersTable.deletedAt),
    actor.role==="super_admin" ? undefined : eq(usersTable.branchId, actor.branchId ?? -1));
}

async function lockAssignee(tx: Tx, actor: Actor, id:number) {
  const [person] = await tx.select().from(usersTable).where(and(eq(usersTable.id,id), assignable(actor))).for("share");
  if (!person) throw new WriteAuthorityChanged();
  return `${person.firstName ?? ""} ${person.lastName ?? ""}`.trim() || person.email || "Unknown";
}

// Check the whole set before archiving any row. A stale owner, a changed
// session or an unresolvable office invalidates the entire command.
async function lockTasks(tx:Tx, req:Request, ids:number[], archived=false) {
  const grants = await lockWriteActor(tx,req,[]);
  const locked = await tx.select().from(tasksTable).where(and(inArray(tasksTable.id,ids),
    archived ? isNotNull(tasksTable.archivedAt) : isNull(tasksTable.archivedAt),
    taskScope(req.user!,grants,true))).orderBy(tasksTable.id).for("update");
  if (locked.length!==ids.length) throw new WriteAuthorityChanged();
  return locked;
}

async function writeTaskAudit(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  req: Request,
  action: string,
  taskId: number,
  changes: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(auditLogsTable).values({
    userId: req.user!.id,
    action,
    resource: "task",
    resourceId: taskId,
    changes: JSON.stringify(changes),
    ipAddress: req.ip || null,
  });
}

async function getUserDisplayName(userId: number): Promise<string> {
  const [u] = await db
    .select({ firstName: usersTable.firstName, lastName: usersTable.lastName, email: usersTable.email })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  if (!u) return "Unknown";
  const full = `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim();
  return full || u.email || "Unknown";
}

router.get("/tasks", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES, "agent_staff"), requireAgentStaffPermission("tasks"), async (req, res): Promise<void> => {
  const archived = String(req.query.archived ?? "") === "true";
  const limit = Math.min(1000, Math.max(1, parseInt(String(req.query.limit ?? "500"), 10) || 500));
  const offset = Math.max(0, parseInt(String(req.query.offset ?? "0"), 10) || 0);
  const assignedToMe = String(req.query.assignedTo ?? "") === "me";
  const me = req.user!;

  res.setHeader("Cache-Control","private, no-store");
  const conditions = [taskScope(me,await getEffectivePermissionSet(me))];
  conditions.push(archived ? isNotNull(tasksTable.archivedAt) : isNull(tasksTable.archivedAt));
  if (assignedToMe || me.role === "agent_staff") {
    // Explicitly request only tasks assigned to the current user (any role).
    conditions.push(eq(tasksTable.assignedTo, me.id));
  } else if (!isAdmin(me.role)) {
    conditions.push(or(eq(tasksTable.assignedTo, me.id), isNull(tasksTable.assignedTo))!);
  }

  const data = await db
    .select()
    .from(tasksTable)
    .where(and(...conditions))
    .orderBy(desc(tasksTable.createdAt))
    .limit(limit)
    .offset(offset);

  res.json({ data });
});

router.get("/tasks/assignees", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  res.setHeader("Cache-Control","private, no-store");
  const data = await db
    .select({
      id: usersTable.id,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
      role: usersTable.role,
    })
    .from(usersTable)
    .where(assignable(req.user!));
  res.json({ data });
});

router.post("/tasks", crmAction("dashboard.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const { title, description, assignedTo, dueDate, priority, status } = req.body ?? {};
  if (!title || typeof title !== "string" || !title.trim()) {
    res.status(400).json({ error: "Title is required" });
    return;
  }
  if (priority !== undefined && priority !== null && !isValidPriority(priority)) {
    res.status(400).json({ error: `Invalid priority. Must be one of: ${VALID_PRIORITIES.join(", ")}` });
    return;
  }
  if (status !== undefined && status !== null && !isValidStatus(status)) {
    res.status(400).json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}` });
    return;
  }

  const target = assignedTo == null ? null : Number(assignedTo);
  if (target !== null && (!Number.isSafeInteger(target) || target<=0)) {
    res.status(400).json({ error: "Invalid assignedTo" });
    return;
  }

  const initialStatus = (status as Status) || "todo";
  const created = await db.transaction(async tx => {
    await lockWriteActor(tx,req,[]);
    const resolvedAssignedToName = target == null ? null : await lockAssignee(tx,req.user!,target);
    const [row] = await tx.insert(tasksTable).values({
      title: title.trim(),
      description: description?.toString().trim() || null,
      assignedTo: target,
      assignedToName: resolvedAssignedToName,
      dueDate: dueDate || null,
      priority: (priority as Priority) || "medium",
      status: initialStatus,
      completedAt: initialStatus === "done" ? new Date() : null,
      taskNotes: [],
      createdBy: req.user!.id,
    }).returning();
    await writeTaskAudit(tx, req, "task.create", row.id, { assigned: row.assignedTo !== null, status: row.status });
    return row;
  });

  if (created.assignedTo) {
    const actorName = `${req.user!.firstName ?? ""} ${req.user!.lastName ?? ""}`.trim() || req.user!.email || "Bir yönetici";
    try {
      await dispatchNotification({
        actorUserId: req.user!.id,
        event: "task.assigned",
        title: "Yeni görev atandı",
        body: `${actorName} size yeni bir görev atadı: "${created.title}"`,
        actionUrl: `/staff/tasks?taskId=${created.id}`,
        icon: "ClipboardList",
        recipientUserIds: [created.assignedTo],
        data: { resourceType: "task", taskId: created.id },
        templateVars: { actorName, taskTitle: created.title },
      });
    } catch {}
  }

  res.status(201).json(created);
});

router.put("/tasks/:id", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const me = req.user!;
  const [existing] = await db.select().from(tasksTable).where(and(eq(tasksTable.id,id),taskScope(me,await getEffectivePermissionSet(me))));
  if (!existing || existing.archivedAt) { res.status(404).json({ error: "Task not found" }); return; }

  if (!isAdmin(me.role)) {
    if (existing.assignedTo !== me.id) {
      res.status(403).json({ error: "You can only update tasks assigned to you" });
      return;
    }
  }

  const { title, description, assignedTo, dueDate, priority, status } = req.body ?? {};
  const updates: Record<string, unknown> = {};

  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "Title is required" });
      return;
    }
    updates.title = title.trim();
  }
  if (description !== undefined) updates.description = description?.toString().trim() || null;
  if (dueDate !== undefined) updates.dueDate = dueDate || null;
  if (priority !== undefined) {
    if (!isValidPriority(priority)) {
      res.status(400).json({ error: `Invalid priority. Must be one of: ${VALID_PRIORITIES.join(", ")}` });
      return;
    }
    updates.priority = priority;
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) {
      res.status(400).json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}` });
      return;
    }
    updates.status = status;
    if (status === "done") {
      updates.completedAt = existing.status === "done" && existing.completedAt
        ? existing.completedAt
        : new Date();
    } else {
      updates.completedAt = null;
    }
  }
  if (assignedTo !== undefined) {
    if (!isAdmin(me.role)) {
      res.status(403).json({ error: "Only admins can reassign tasks" });
      return;
    }
    if (assignedTo === null) {
      updates.assignedTo = null;
      updates.assignedToName = null;
    } else {
      const assigneeId = Number(assignedTo);
      if (!Number.isSafeInteger(assigneeId) || assigneeId <= 0) {
        res.status(400).json({ error: "Invalid assignedTo" });
        return;
      }
      updates.assignedTo = assigneeId;
    }
  }

  if (Object.keys(updates).length === 0) {
    res.json(existing);
    return;
  }

  updates.updatedAt = new Date();

  const updated = await db.transaction(async tx => {
    const [current]=await lockTasks(tx,req,[id]);
    if (current.assignedTo!==existing.assignedTo || (!isAdmin(me.role) && current.assignedTo!==me.id))
      throw new WriteAuthorityChanged();
    if (assignedTo !== undefined) {
      if (updates.assignedTo!==current.assignedTo) {
        const [renewal] = await tx.select({ id:applicationPassportRenewalsTable.applicationId })
          .from(applicationPassportRenewalsTable).where(eq(applicationPassportRenewalsTable.taskId,id)).for("share");
        if (renewal) throw new WriteAuthorityChanged();
      }
      if (typeof updates.assignedTo === "number") updates.assignedToName=await lockAssignee(tx,me,updates.assignedTo);
    }
    const [row] = await tx.update(tasksTable).set(updates).where(eq(tasksTable.id, id)).returning();
    if (!row) return null;
    await writeTaskAudit(tx, req, "task.update", id, { changedFields: Object.keys(updates).filter(key => key !== "updatedAt").sort() });
    return row;
  });
  if (!updated) { res.status(404).json({ error: "Task not found" }); return; }

  if (
    updated.assignedTo &&
    updated.assignedTo !== existing.assignedTo &&
    updated.assignedTo !== me.id
  ) {
    const actorName = `${me.firstName ?? ""} ${me.lastName ?? ""}`.trim() || me.email || "Bir yönetici";
    try {
      await dispatchNotification({
        actorUserId: me.id,
        event: "task.assigned",
        title: "Yeni görev atandı",
        body: `${actorName} size bir görev atadı: "${updated.title}"`,
        actionUrl: `/staff/tasks?taskId=${updated.id}`,
        icon: "ClipboardList",
        recipientUserIds: [updated.assignedTo],
        data: { resourceType: "task", taskId: updated.id },
        templateVars: { actorName, taskTitle: updated.title },
      });
    } catch {}
  }

  res.json(updated);
});

router.delete("/tasks/:id", crmAction("dashboard.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const now = new Date();
  const updated = await db.transaction(async tx => {
    await lockTasks(tx,req,[id]);
    const [row] = await tx.update(tasksTable)
      .set({ archivedAt: now, updatedAt: now })
      .where(and(eq(tasksTable.id, id), isNull(tasksTable.archivedAt)))
      .returning();
    if (!row) return null;
    await writeTaskAudit(tx, req, "task.archive", id);
    return row;
  });
  if (!updated) { res.status(404).json({ error: "Task not found" }); return; }
  res.json({ success: true });
});

router.post("/tasks/bulk-archive", crmAction("dashboard.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids: number[] = Array.from(new Set<number>(
    rawIds
      .map((value: unknown) => Number(value))
      .filter((value: number) => Number.isInteger(value) && value > 0),
  ));

  if (ids.length === 0 || rawIds.some((v:unknown)=>!Number.isSafeInteger(v) || Number(v)<1 || Number(v)>2147483647)) {
    res.status(400).json({ error: "At least one valid task id is required" });
    return;
  }
  if (ids.length > 500) {
    res.status(400).json({ error: "A maximum of 500 tasks can be archived at once" });
    return;
  }

  const now = new Date();
  const updated = await db.transaction(async tx => {
    await lockTasks(tx,req,ids);
    const rows = await tx.update(tasksTable)
      .set({ archivedAt: now, updatedAt: now })
      .where(and(inArray(tasksTable.id, ids), isNull(tasksTable.archivedAt)))
      .returning({ id: tasksTable.id });
    if (rows.length > 0) {
      await tx.insert(auditLogsTable).values(rows.map(task => ({
        userId: req.user!.id,
        action: "task.archive",
        resource: "task",
        resourceId: task.id,
        changes: JSON.stringify({ source: "bulk" }),
        ipAddress: req.ip || null,
      })));
    }
    return rows;
  });

  res.json({ success: true, archived: updated.length });
});

router.post("/tasks/restore/:id", crmAction("dashboard.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const updated = await db.transaction(async tx => {
    await lockTasks(tx,req,[id],true);
    const [row] = await tx.update(tasksTable)
      .set({ archivedAt: null, updatedAt: new Date() })
      .where(and(eq(tasksTable.id, id), isNotNull(tasksTable.archivedAt)))
      .returning();
    if (!row) return null;
    await writeTaskAudit(tx, req, "task.restore", id);
    return row;
  });
  if (!updated) { res.status(404).json({ error: "Archived task not found" }); return; }
  res.json(updated);
});

router.post("/tasks/:id/notes", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES, "agent_staff"), requireAgentStaffPermission("tasks"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text) { res.status(400).json({ error: "Note text is required" }); return; }

  const me = req.user!;
  const [task] = await db.select().from(tasksTable).where(and(eq(tasksTable.id, id), isNull(tasksTable.archivedAt),taskScope(me,await getEffectivePermissionSet(me))));
  if (!task) { res.status(404).json({ error: "Task not found" }); return; }

  if (!isAdmin(me.role)) {
    const allowed = task.assignedTo === me.id || (me.role !== "agent_staff" && task.assignedTo === null);
    if (!allowed) { res.status(403).json({ error: "You cannot comment on this task" }); return; }
  }

  // Validate mention IDs: must be active, non-deleted users; dedupe and exclude self.
  const rawMentions = Array.isArray(req.body?.mentions) ? req.body.mentions : [];
  const requestedIds = Array.from(new Set(
    rawMentions
      .map((v: unknown) => Number(v))
      .filter((n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647 && n !== me.id)
  )) as number[];

  if (requestedIds.length>30) { res.status(400).json({error:"Too many mentions"});return; }
  const validMentions: number[] = [];
  if (requestedIds.length > 0) {
    const validUsers = await db
      .select({ id:usersTable.id,role:usersTable.role,branchId:usersTable.branchId })
      .from(usersTable).where(and(inArray(usersTable.id,requestedIds),assignable(me)));
    for (const viewer of validUsers) {
      const [permitted]=await db.select({id:tasksTable.id}).from(tasksTable)
        .where(and(eq(tasksTable.id,id),taskScope(viewer,await getEffectivePermissionSet(viewer))));
      if (permitted) validMentions.push(viewer.id);
    }
  }

  const authorName = await getUserDisplayName(me.id);
  const note: TaskNote = {
    id: crypto.randomUUID(),
    text,
    createdAt: new Date().toISOString(),
    authorName,
    ...(validMentions.length > 0 ? { mentions: validMentions } : {}),
  };
  // Atomic JSONB append to avoid races where two concurrent appends
  // both read the same baseline and one overwrites the other.
  const noteJson = JSON.stringify([note]);
  const updated=await db.transaction(async tx=>{
    const [current]=await lockTasks(tx,req,[id]);
    if (current.assignedTo!==task.assignedTo) throw new WriteAuthorityChanged();
    const [row] = await tx
      .update(tasksTable)
      .set({
        taskNotes: sql`COALESCE(${tasksTable.taskNotes}, '[]'::jsonb) || ${noteJson}::jsonb`,
        updatedAt: new Date(),
      })
      .where(and(eq(tasksTable.id, id), isNull(tasksTable.archivedAt),
        task.assignedTo == null ? isNull(tasksTable.assignedTo) : eq(tasksTable.assignedTo, task.assignedTo)))
      .returning();
    if (row) await writeTaskAudit(tx,req,"task.note.create",id,{noteId:note.id});
    return row;
  });
  if (!updated) { res.status(409).json({error:"Task assignment changed"}); return; }

  if (validMentions.length > 0) {
    const snippet = text.length > 140 ? `${text.slice(0, 140)}…` : text;
    try {
      await dispatchNotification({
        actorUserId: me.id,
        event: "task.mention",
        data: {resourceType:"task",taskId:id},
        title: `${authorName} mentioned you in a task`,
        body: `${authorName} mentioned you in a note on "${task.title}": ${snippet}`,
        actionUrl: `/staff/tasks?taskId=${task.id}&noteId=${note.id}`,
        icon: "AtSign",
        recipientUserIds: validMentions,
        templateVars: {
          authorName,
          taskTitle: task.title,
          snippet,
        },
      });
    } catch {}
  }

  res.status(201).json(updated);
});

router.delete("/tasks/:id/notes/:noteId", crmAction("dashboard.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const noteId = req.params.noteId;
  if (!Number.isFinite(id) || !noteId) { res.status(400).json({ error: "Invalid id" }); return; }
  const updated=await db.transaction(async tx=>{
    const [task]=await lockTasks(tx,req,[id]);
    const notes=Array.isArray(task.taskNotes) ? task.taskNotes as TaskNote[] : [];
    if (!notes.some(n=>n.id===noteId)) return null;
    const [row]=await tx.update(tasksTable).set({taskNotes:notes.filter(n=>n.id!==noteId),updatedAt:new Date()})
      .where(eq(tasksTable.id,id)).returning();
    if (row) await writeTaskAudit(tx,req,"task.note.delete",id,{noteId});
    return row;
  });
  if (!updated) { res.status(404).json({ error:"Note not found" });return; }
  res.json(updated);
});

router.use(handleWriteAuthorityError);
export default router;
