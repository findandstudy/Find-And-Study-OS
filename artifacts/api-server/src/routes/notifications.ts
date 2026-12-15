import { crmAction } from "../lib/auth";
import { Router, type IRouter } from "express";
import {
  db,
  usersTable,
  notificationsTable,
  notificationRulesTable,
  applicationsTable,
  studentsTable,
  pipelineStagesTable,
  auditLogsTable,
} from "@workspace/db";
import {
  eq,
  and,
  desc,
  sql,
  isNull,
  inArray,
  like,
  or,
  getTableColumns,
} from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { ADMIN_ROLES } from "../lib/roles";
import { NOTIFICATION_EVENTS, NOTIFICATION_CHANNELS } from "@workspace/db";
import {
  notificationBus,
  type NotificationBusEvent,
} from "../lib/notificationBus";
import {
  NOTIFICATION_PREFERENCE_KEYS,
  notificationActionUrl,
  notificationPreferenceAllows,
  validNotificationRuleFields,
} from "@workspace/api-zod";
import { visibleNotifications } from "../lib/notifications/notificationScope";
import { getSession, getSessionId } from "../lib/replitAuth";
import {
  emailAutomationHumanAllowed,
  requireEmailAutomationHuman,
} from "../lib/notifications/emailAutomationPolicy";
import {
  bindNotificationEmailTemplate,
  REGISTERED_NOTIFICATION_EVENTS,
  emailPolicyErrorCode,
} from "../lib/notifications/emailRuleBinding";
import { coalesceRead } from "../lib/readPathCoalescing";
import {
  cacheNotificationCounts,
  getCachedNotificationCounts,
  invalidateNotificationCounts,
  type NotificationSectionCounts,
} from "../lib/notificationCountCache";
import {
  IMPORTANT_NOTIFICATION_TYPES,
  isImportantNotification,
  notificationPriority,
} from "../lib/notificationPriority";

const router: IRouter = Router();
const preferenceKeys = [...NOTIFICATION_PREFERENCE_KEYS];
router.get("/notification-preferences", crmAction("session.self"), requireAuth, async (req, res) => {
  const [row] = await db
    .select({ preferences: usersTable.notificationPreferences })
    .from(usersTable)
    .where(eq(usersTable.id, req.user!.id));
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    preferences: Object.fromEntries(
      preferenceKeys.map((k) => [k, row?.preferences?.[k] !== false]),
    ),
  });
});
router.patch("/notification-preferences", crmAction("session.self"), requireAuth, async (req, res) => {
  const v = req.body?.preferences;
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    !Object.keys(v).length ||
    Object.keys(v).some(
      (k) => !preferenceKeys.includes(k as any) || typeof v[k] !== "boolean",
    )
  ) {
    res.status(400).json({ error: "Invalid preferences" });
    return;
  }
  // Partial merge preserves absent category consent; changing a popup preference
  // must never implicitly opt a student into external stage email.
  const [row] = await db
    .update(usersTable)
    .set({
      notificationPreferences: sql`COALESCE(${usersTable.notificationPreferences},'{}'::jsonb) || ${JSON.stringify(v)}::jsonb`,
    })
    .where(eq(usersTable.id, req.user!.id))
    .returning({ preferences: usersTable.notificationPreferences });
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    preferences: Object.fromEntries(
      preferenceKeys.map((k) => [k, row.preferences?.[k] !== false]),
    ),
  });
});

/**
 * SQL fragment that excludes notifications whose target resource has been
 * deleted (or, for soft-deletable tables, soft-deleted). The bell badge,
 * the per-section nav badges, and the notification panel listing all share
 * this filter so they stay in sync — a notification pointing at a vanished
 * lead/student/application/conversation never contributes to a count or
 * shows up in the panel.
 *
 * Notifications without a recognised resource reference (system messages,
 * etc.) are kept by default — only known patterns are checked.
 */
const liveResourceFilter = sql`(
  CASE
    WHEN ${notificationsTable.actionUrl} ~ '/applications/([0-9]+)' THEN
      EXISTS (
        SELECT 1 FROM applications a
        WHERE a.id = (regexp_match(${notificationsTable.actionUrl}, '/applications/([0-9]+)'))[1]::int
          AND a.deleted_at IS NULL
      )
    WHEN ${notificationsTable.actionUrl} ~ '/leads/([0-9]+)' THEN
      EXISTS (
        SELECT 1 FROM leads l
        WHERE l.id = (regexp_match(${notificationsTable.actionUrl}, '/leads/([0-9]+)'))[1]::int
          AND l.deleted_at IS NULL
      )
    WHEN ${notificationsTable.actionUrl} ~ '/students/([0-9]+)' THEN
      EXISTS (
        SELECT 1 FROM students s
        WHERE s.id = (regexp_match(${notificationsTable.actionUrl}, '/students/([0-9]+)'))[1]::int
          AND s.deleted_at IS NULL
      )
    WHEN ${notificationsTable.actionUrl} ~ 'conversation=([0-9]+)' THEN
      EXISTS (
        SELECT 1 FROM conversations c
        WHERE c.id = (regexp_match(${notificationsTable.actionUrl}, 'conversation=([0-9]+)'))[1]::int
      )
    ELSE TRUE
  END
)`;

/**
 * Map a notification to the sidebar section whose badge it should feed
 * (or null if it belongs to none). Shared by the section-count badge query
 * and the "mark section read on visit" endpoint so they never drift apart.
 */
function bucketSection(
  type: string,
  url: string,
  resourceType: string,
): "leads" | "students" | "applications" | "tasks" | null {
  if (
    type.startsWith("lead.") ||
    resourceType === "lead" ||
    url.includes("/leads/")
  )
    return "leads";
  if (
    type.startsWith("student.") ||
    type.startsWith("document.") ||
    resourceType === "student" ||
    url.includes("/students/")
  )
    return "students";
  if (
    type.startsWith("application.") ||
    resourceType === "application" ||
    url.includes("/applications/")
  )
    return "applications";
  if (
    type.startsWith("task.") ||
    resourceType === "task" ||
    url.includes("/tasks")
  )
    return "tasks";
  return null;
}

type NotificationRow = typeof notificationsTable.$inferSelect;

function dataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Older offer-expiry notifications only stored applicationId/stage/date.
 * Enrich them at read time so the browser can render both old and new rows in
 * the language currently selected by the user. This stays batched (at most two
 * extra queries for the notification page), avoiding an N+1 query path.
 */
async function enrichOfferExpiryNotifications(
  rows: NotificationRow[],
): Promise<NotificationRow[]> {
  const offerRows = rows.filter(
    (row) => row.type === "application.offer_letter_expiring",
  );
  if (offerRows.length === 0) return rows;

  const applicationIds = Array.from(
    new Set(
      offerRows
        .map((row) => Number(dataRecord(row.data).applicationId))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  );
  const stageKeys = Array.from(
    new Set(
      offerRows
        .map((row) => String(dataRecord(row.data).stage || "").trim())
        .filter(Boolean),
    ),
  );

  const applicationRows =
    applicationIds.length > 0
      ? await db
          .select({
            id: applicationsTable.id,
            universityName: applicationsTable.universityName,
            programName: applicationsTable.programName,
            studentFirstName: studentsTable.firstName,
            studentLastName: studentsTable.lastName,
          })
          .from(applicationsTable)
          .leftJoin(
            studentsTable,
            eq(applicationsTable.studentId, studentsTable.id),
          )
          .where(inArray(applicationsTable.id, applicationIds))
      : [];
  const stageRows =
    stageKeys.length > 0
      ? await db
          .select({
            key: pipelineStagesTable.key,
            label: pipelineStagesTable.label,
          })
          .from(pipelineStagesTable)
          .where(
            and(
              eq(pipelineStagesTable.entityType, "application"),
              inArray(pipelineStagesTable.key, stageKeys),
            ),
          )
      : [];

  const applicationsById = new Map(applicationRows.map((app) => [app.id, app]));
  const stageLabels = new Map(
    stageRows.map((stage) => [stage.key, stage.label]),
  );

  return rows.map((row) => {
    if (row.type !== "application.offer_letter_expiring") return row;
    const currentData = dataRecord(row.data);
    const applicationId = Number(currentData.applicationId);
    const app = applicationsById.get(applicationId);
    const stage = String(currentData.stage || "");
    const studentName = app
      ? [app.studentFirstName, app.studentLastName]
          .filter(Boolean)
          .join(" ")
          .trim()
      : "";
    return {
      ...row,
      data: {
        ...currentData,
        studentName: currentData.studentName || studentName,
        universityName: currentData.universityName || app?.universityName || "",
        programName: currentData.programName || app?.programName || "",
        stageLabel:
          currentData.stageLabel ||
          stageLabels.get(stage) ||
          stage ||
          "Offer Letter",
      },
    };
  });
}

/**
 * Live notification stream (SSE). Replaces the previous 15 s polling loop in
 * the browser NotificationCenter — events are pushed immediately when
 * dispatchNotification() inserts a row. Heartbeat every 25 s keeps idle
 * proxies from closing the connection.
 */
router.get("/notifications/events", crmAction("session.self"), requireAuth, (req, res): void => {
  if (req.apiTokenAuth || !getSessionId(req)) {
    res.status(403).json({ error: "Browser session required" });
    return;
  }
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (
    typeof (res as { flushHeaders?: () => void }).flushHeaders === "function"
  ) {
    (res as { flushHeaders: () => void }).flushHeaders();
  }
  res.write(`retry: 5000\n\n`);

  const userId = req.user!.id;

  const sid = getSessionId(req);
  const sessionAlive = async () => {
    const session = sid ? await getSession(sid) : null;
    if (
      !session ||
      Number(session.user.id) !== userId ||
      (session.originalSid && !(await getSession(session.originalSid)))
    )
      return false;
    const [account] = await db
      .select({ active: usersTable.isActive, deletedAt: usersTable.deletedAt })
      .from(usersTable)
      .where(eq(usersTable.id, userId));
    return Boolean(account?.active && !account.deletedAt);
  };
  const ping = setInterval(async () => {
    try {
      if (!(await sessionAlive())) {
        cleanup();
        return;
      }
      res.write(
        `event: heartbeat\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`,
      );
    } catch {
      cleanup();
    }
  }, 25000);

  const handler = async (event: NotificationBusEvent) => {
    if (event.userId !== userId) return;
    try {
      if (!(await sessionAlive())) {
        cleanup();
        return;
      }
      if (!event.notificationId) return;
      const [row] = await db
        .select()
        .from(notificationsTable)
        .where(
          and(
            eq(notificationsTable.id, event.notificationId),
            eq(notificationsTable.userId, userId),
          ),
        );
      if (
        !row ||
        row.channel !== "in_app" ||
        !(await visibleNotifications(userId, [row])).length
      )
        return;
      const [preferences] = await db
        .select({ p: usersTable.notificationPreferences })
        .from(usersTable)
        .where(eq(usersTable.id, userId));
      if (!notificationPreferenceAllows(row.type, preferences?.p, "in_app"))
        return;
      res.write(`event: notification\n`);
      res.write(
        `data: ${JSON.stringify({ ...event, ...row, popup: notificationPreferenceAllows(row.type, preferences?.p, "popup"), priority: notificationPriority(row.type) })}\n\n`,
      );
    } catch {
      /* socket may be closed */
    }
  };
  const unsubscribe = notificationBus.subscribe(handler);

  const cleanup = () => {
    clearInterval(ping);
    unsubscribe();
    try {
      res.end();
    } catch {
      /* ignore */
    }
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
});

router.get("/notifications", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const {
    limit = "20",
    unreadOnly,
    view = "all",
  } = req.query as Record<string, string>;
  const parsedLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 100));

  const conditions = [
    eq(notificationsTable.userId, userId),
    eq(notificationsTable.channel, "in_app"),
    liveResourceFilter,
  ];
  if (unreadOnly === "true") {
    conditions.push(eq(notificationsTable.isRead, false));
  }
  if (view === "important") {
    conditions.push(
      or(
        inArray(notificationsTable.type, [...IMPORTANT_NOTIFICATION_TYPES]),
        like(notificationsTable.type, "%failed%"),
        like(notificationsTable.type, "%expired%"),
        like(notificationsTable.type, "%missing%"),
        like(notificationsTable.type, "%unmatched%"),
      )!,
    );
  }

  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : null;
  if (cursor) {
    if (cursor.length > 512) {
      res.status(400).json({ error: "Invalid notification cursor" });
      return;
    }
    try {
      const value = JSON.parse(Buffer.from(cursor, "base64url").toString());
      if (
        cursor.length > 256 ||
        !Number.isSafeInteger(value.id) ||
        value.id < 1 ||
        typeof value.at !== "string" ||
        !Number.isFinite(new Date(value.at).getTime())
      )
        throw Error();
      conditions.push(
        sql`(${notificationsTable.createdAt},${notificationsTable.id}) < (${value.at}::timestamptz,${value.id})`,
      );
    } catch {
      res.status(400).json({ error: "Invalid notification cursor" });
      return;
    }
  }
  const notifications = await db
    .select({
      ...getTableColumns(notificationsTable),
      cursorAt: sql<string>`${notificationsTable.createdAt}::text`,
    })
    .from(notificationsTable)
    .where(and(...conditions))
    .orderBy(desc(notificationsTable.createdAt), desc(notificationsTable.id))
    .limit(parsedLimit + 1);

  const page = notifications.slice(0, parsedLimit),
    last = page.at(-1);
  const enriched = await enrichOfferExpiryNotifications(
    await visibleNotifications(userId, page),
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    data: enriched.map((row) => ({
      ...row,
      actionUrl: notificationActionUrl(
        row.actionUrl,
        req.user!.role,
        row.type,
        row.data as Record<string, unknown>,
      ),
      priority: notificationPriority(row.type),
    })),
    nextCursor:
      notifications.length > parsedLimit && last
        ? Buffer.from(
            JSON.stringify({ at: last.cursorAt, id: last.id }),
          ).toString("base64url")
        : null,
  });
});

router.get(
  "/notifications/delivery-history",
  crmAction("session.self"),
  requireAuth,
  async (req, res): Promise<void> => {
    const rows = await db
      .select({
        id: auditLogsTable.id,
        createdAt: auditLogsTable.createdAt,
        changes: auditLogsTable.changes,
      })
      .from(auditLogsTable)
      .where(
        and(
          eq(auditLogsTable.resource, "notification_delivery"),
          eq(auditLogsTable.resourceId, req.user!.id),
        ),
      )
      .orderBy(desc(auditLogsTable.id))
      .limit(100);
    const records = rows.flatMap((row) => {
      try {
        const m = JSON.parse(row.changes ?? "{}");
        if (m.version !== 1) return [];
        return [
          {
            id: row.id,
            createdAt: row.createdAt,
            operationId: m.operationId,
            type: m.event,
            channel: m.channel,
            status: m.status,
            notificationId: m.notificationId,
            code: m.code,
            actionUrl: null,
            data: m.binding
              ? { resourceType: m.binding.kind, resourceId: m.binding.id }
              : {},
          },
        ];
      } catch {
        return [];
      }
    });
    const latest = [
      ...new Map(
        records
          .map((row) => [`${row.operationId}:${row.channel}`, row] as const)
          .reverse(),
      ).values(),
    ].sort((a, b) => b.id - a.id);
    const ids = latest
      .map((row) => row.notificationId)
      .filter((id): id is number => Number.isSafeInteger(id) && id > 0);
    const originals = ids.length
      ? await db
          .select({
            id: notificationsTable.id,
            title: notificationsTable.title,
            data: notificationsTable.data,
            actionUrl: notificationsTable.actionUrl,
          })
          .from(notificationsTable)
          .where(
            and(
              eq(notificationsTable.userId, req.user!.id),
              inArray(notificationsTable.id, ids),
            ),
          )
      : [];
    const byId = new Map(originals.map((row) => [row.id, row]));
    const display = latest.map((row) => {
      const original = byId.get(row.notificationId);
      return {
        ...row,
        title: original?.title ?? null,
        actionUrl: original?.actionUrl ?? null,
        data: original?.data ?? row.data,
      };
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ data: await visibleNotifications(req.user!.id, display) });
  },
);

router.get(
  "/notifications/unread-count",
  crmAction("session.self"),
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = req.user!.id;

    const { value: count } = await coalesceRead({
      namespace: "notification-unread-count",
      key: String(userId),
      execute: async () => {
        const rows = await db
          .select({
            type: notificationsTable.type,
            actionUrl: notificationsTable.actionUrl,
            data: notificationsTable.data,
          })
          .from(notificationsTable)
          .where(
            and(
              eq(notificationsTable.userId, userId),
              eq(notificationsTable.channel, "in_app"),
              eq(notificationsTable.isRead, false),
              liveResourceFilter,
            ),
          );
        return (await visibleNotifications(userId, rows)).length;
      },
    });

    res.json({ count });
  },
);

router.get(
  "/notifications/section-counts",
  crmAction("session.self"),
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = req.user!.id;
    const { value: sections } = await coalesceRead({
      namespace: "notification-section-counts",
      key: String(userId),
      execute: async () => {
        const rows = await db
          .select({
            type: notificationsTable.type,
            actionUrl: notificationsTable.actionUrl,
            data: notificationsTable.data,
          })
          .from(notificationsTable)
          .where(
            and(
              eq(notificationsTable.userId, userId),
              eq(notificationsTable.channel, "in_app"),
              eq(notificationsTable.isRead, false),
              liveResourceFilter,
            ),
          );

        const visible = await visibleNotifications(userId, rows);
        const result: NotificationSectionCounts = {
          total: visible.length,
          importantTotal: visible.filter((row) =>
            isImportantNotification(row.type || ""),
          ).length,
          leads: 0,
          students: 0,
          applications: 0,
          tasks: 0,
        };
        for (const row of visible) {
          const section = bucketSection(
            row.type || "",
            row.actionUrl || "",
            (row.data as any)?.resourceType || "",
          );
          if (section) result[section]++;
        }
        return result;
      },
    });
    cacheNotificationCounts(userId, sections);
    res.setHeader("X-Notification-Count-Cache", "miss");
    res.json(sections);
  },
);

/**
 * Mark every unread notification belonging to a sidebar section as read.
 * Driven by the same bucketing rules used for the section badge counts, so
 * visiting a section page (Leads/Students/Applications/Tasks) clears its badge.
 */
router.post(
  "/notifications/section/:section/read",
  crmAction("session.self"),
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = req.user!.id;
    const section = String(req.params.section);
    if (!["leads", "students", "applications", "tasks"].includes(section)) {
      res.status(400).json({ error: "Unknown section" });
      return;
    }

    const rows = await db
      .select({
        id: notificationsTable.id,
        type: notificationsTable.type,
        actionUrl: notificationsTable.actionUrl,
        data: notificationsTable.data,
      })
      .from(notificationsTable)
      .where(
        and(
          eq(notificationsTable.userId, userId),
          eq(notificationsTable.channel, "in_app"),
          eq(notificationsTable.isRead, false),
          liveResourceFilter,
        ),
      );

    const ids = rows
      .filter(
        (r) =>
          bucketSection(
            r.type || "",
            r.actionUrl || "",
            (r.data as any)?.resourceType || "",
          ) === section,
      )
      .map((r) => r.id);

    if (ids.length > 0) {
      await db
        .update(notificationsTable)
        .set({ isRead: true, readAt: new Date() })
        .where(
          and(
            eq(notificationsTable.userId, userId),
            eq(notificationsTable.channel, "in_app"),
            inArray(notificationsTable.id, ids),
          ),
        );
      invalidateNotificationCounts(userId);
    }

    res.json({ success: true, marked: ids.length });
  },
);

router.patch(
  "/notifications/:id/read",
  crmAction("session.self"),
  requireAuth,
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id), 10);
    const userId = req.user!.id;

    const [candidate] = await db
      .select()
      .from(notificationsTable)
      .where(
        and(
          eq(notificationsTable.id, id),
          eq(notificationsTable.userId, userId),
          eq(notificationsTable.channel, "in_app"),
        ),
      );
    if (
      !candidate ||
      !(await visibleNotifications(userId, [candidate])).length
    ) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }

    const [notification] = await db
      .update(notificationsTable)
      .set({ isRead: true, readAt: new Date() })
      .where(
        and(
          eq(notificationsTable.id, id),
          eq(notificationsTable.userId, userId),
        ),
      )
      .returning();

    if (!notification) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }
    invalidateNotificationCounts(userId);
    res.json({ success: true });
  },
);

router.post(
  "/notifications/mark-all-read",
  crmAction("session.self"),
  requireAuth,
  async (req, res): Promise<void> => {
    const userId = req.user!.id;
    await db
      .update(notificationsTable)
      .set({ isRead: true, readAt: new Date() })
      .where(
        and(
          eq(notificationsTable.userId, userId),
          eq(notificationsTable.channel, "in_app"),
          eq(notificationsTable.isRead, false),
        ),
      );

    invalidateNotificationCounts(userId);
    res.json({ success: true });
  },
);

router.get(
  "/notification-rules",
  crmAction("settings.view"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (_req, res): Promise<void> => {
    const rules = await db
      .select()
      .from(notificationRulesTable)
      .orderBy(notificationRulesTable.category, notificationRulesTable.event);

    res.json({ data: rules });
  },
);

router.get(
  "/notification-rules/schema",
  crmAction("settings.view"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  async (_req, res): Promise<void> => {
    res.json({
      events: NOTIFICATION_EVENTS,
      channels: NOTIFICATION_CHANNELS,
    });
  },
);

router.patch(
  "/notification-rules/:id",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  requireEmailAutomationHuman,
  async (req, res): Promise<void> => {
    const id = parseInt(String(req.params.id), 10);
    const expectedUpdatedAt = new Date(
      String(req.body.expectedUpdatedAt ?? ""),
    );
    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      Number.isNaN(expectedUpdatedAt.getTime())
    ) {
      res
        .status(400)
        .json({ error: "A valid rule id and expectedUpdatedAt are required" });
      return;
    }
    const updates: Record<string, unknown> = {};
    const [existing] = await db
      .select({
        template: notificationRulesTable.template,
        event: notificationRulesTable.event,
      })
      .from(notificationRulesTable)
      .where(eq(notificationRulesTable.id, id));
    if (!existing) {
      res.status(404).json({ error: "Rule not found" });
      return;
    }
    if (!validNotificationRuleFields(req.body, existing.event)) {
      res.status(400).json({ error: "INVALID_NOTIFICATION_RULE_FIELDS" });
      return;
    }
    const oldBinding = existing.template as {
      emailTemplateVersionId?: number;
      emailSenderAccountId?: number;
    } | null;
    if (
      (oldBinding?.emailTemplateVersionId ||
        oldBinding?.emailSenderAccountId ||
        req.body.template?.emailTemplateVersionId ||
        req.body.template?.emailSenderAccountId) &&
      !(await emailAutomationHumanAllowed(req))
    ) {
      res
        .status(403)
        .json({ error: "EMAIL_CONFIGURATION_HUMAN_ADMIN_REQUIRED" });
      return;
    }

    if (req.body.channels !== undefined) updates.channels = req.body.channels;
    if (req.body.recipientType !== undefined)
      updates.recipientType = req.body.recipientType;
    if (req.body.recipientRoles !== undefined)
      updates.recipientRoles = req.body.recipientRoles;
    if (req.body.isActive !== undefined) updates.isActive = req.body.isActive;
    if (req.body.template !== undefined) {
      try {
        updates.template = await bindNotificationEmailTemplate(
          req.body.template,
          existing.event,
        );
      } catch (error) {
        res.status(400).json({ error: emailPolicyErrorCode(error) });
        return;
      }
    }

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No valid fields to update" });
      return;
    }

    const rule = await db.transaction(async (tx) => {
      const [updatedRule] = await tx
        .update(notificationRulesTable)
        // The API exposes milliseconds. Advance even on simultaneous saves or clock skew.
        .set({
          ...updates,
          updatedAt: sql`greatest(
            date_trunc('milliseconds', clock_timestamp()),
            date_trunc('milliseconds', ${notificationRulesTable.updatedAt}) + interval '1 millisecond'
          )`,
        })
        .where(
          and(
            eq(notificationRulesTable.id, id),
            sql`date_trunc('milliseconds', ${notificationRulesTable.updatedAt}) = ${expectedUpdatedAt.toISOString()}::timestamptz`,
          ),
        )
        .returning();

      if (!updatedRule) return null;
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "update_notification_rule",
        resource: "notification_rule",
        resourceId: id,
        changes: JSON.stringify({
          event: existing.event,
          changedFields: Object.keys(updates).sort(),
        }),
        ipAddress: req.ip ?? null,
      });
      return updatedRule;
    });

    if (!rule) {
      res.status(409).json({
        error: "Notification rule changed since it was loaded",
        code: "NOTIFICATION_RULE_VERSION_CONFLICT",
      });
      return;
    }

    res.json(rule);
  },
);

router.post(
  "/notification-rules",
  crmAction("settings.edit"),
  requireAuth,
  requireRole(...ADMIN_ROLES),
  requireEmailAutomationHuman,
  async (req, res): Promise<void> => {
    const {
      event,
      name,
      category,
      channels,
      recipientType,
      recipientRoles,
      template,
    } = req.body;

    if (!event || !name) {
      res.status(400).json({ error: "Event and name are required" });
      return;
    }

    if (!REGISTERED_NOTIFICATION_EVENTS.has(event)) {
      res.status(400).json({ error: "NOTIFICATION_EVENT_NOT_REGISTERED" });
      return;
    }
    if (!validNotificationRuleFields(req.body, event)) {
      res.status(400).json({ error: "INVALID_NOTIFICATION_RULE_FIELDS" });
      return;
    }
    let boundTemplate = template || {};
    if (template?.emailTemplateVersionId || template?.emailSenderAccountId) {
      if (!(await emailAutomationHumanAllowed(req))) {
        res
          .status(403)
          .json({ error: "EMAIL_CONFIGURATION_HUMAN_ADMIN_REQUIRED" });
        return;
      }
      try {
        boundTemplate = await bindNotificationEmailTemplate(template, event);
      } catch (error) {
        res.status(400).json({ error: emailPolicyErrorCode(error) });
        return;
      }
    }

    const rule = await db.transaction(async (tx) => {
      const [createdRule] = await tx
        .insert(notificationRulesTable)
        .values({
          event,
          name,
          category: category || "general",
          channels: channels || ["in_app"],
          recipientType: recipientType || "specific",
          recipientRoles: recipientRoles || [],
          isActive: true,
          template: boundTemplate,
        })
        .returning();
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "create_notification_rule",
        resource: "notification_rule",
        resourceId: createdRule.id,
        changes: JSON.stringify({ event }),
        ipAddress: req.ip ?? null,
      });
      return createdRule;
    });

    res.status(201).json(rule);
  },
);

export default router;
