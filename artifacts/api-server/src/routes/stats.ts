import { conversationInBranch } from "../lib/workforceScope";
import { crmAction } from "../lib/auth";
import { Router, type IRouter } from "express";
import { activityWindow } from "@workspace/i18n";
import {
  db,
  leadsTable,
  studentsTable,
  applicationsTable,
  agentsTable,
  documentsTable,
  pipelineStagesTable,
  channelAccountsTable,
  usersTable,
} from "@workspace/db";
import { sql, eq, and, isNull, inArray, or, ne, notInArray } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { STAFF_ROLES, AGENT_ROLES, FINANCE_ROLES } from "../lib/roles";
import { isAgentRole, isAdminRole } from "../lib/roles";
import { getAgentVisibleIds, getAgentRecord } from "../lib/agentVisibility";
import { z } from "zod";
import { validate, getValidated } from "../middlewares/validate";
import { readDashboardRevenue } from "../lib/dashboardRevenue";
import { dashboardGrowthQuery, dashboardGrowthQuerySchema, type DashboardGrowthRow } from "../lib/dashboardGrowthTrends";
import { getVisibleBranchIds, visibleRecordBranches } from "../lib/branchScope";
import { taskScope } from "../lib/taskScope";
import { currentMemberSwitches, getAssignmentVisibility, getEffectivePermissionSet, userHasPermission } from "../lib/permissions";
import { getAgencyMemberAgentIds } from "../lib/agencyStaff";
import { applicationInStaffBranchScope, GLOBAL_APPLICATION_STAFF_ROLES, staffLeadReadScope, staffStudentReadScope } from "../lib/recordReadScope";
import type { SessionUser } from "../lib/replitAuth";

const router: IRouter = Router();

async function dashboardRecordScope(user: SessionUser) {
  const branchIds = await getVisibleBranchIds(user.id, user.role, user);
  const leadBranch = visibleRecordBranches(leadsTable.branchId, branchIds);
  const studentBranch = visibleRecordBranches(studentsTable.branchId, branchIds);

  if (isAgentRole(user.role)) {
    const agentIds = await getAgentVisibleIds(user.id, user.role);
    const enabled = user.role === "agent_staff" ? await currentMemberSwitches(user) : null;
    const allowed = (permission: string) => !enabled || enabled.has(permission);
    return {
      leads: and(leadBranch, allowed("leads") ? inArray(leadsTable.agentId, agentIds) : sql`false`),
      students: and(studentBranch, allowed("students") ? inArray(studentsTable.agentId, agentIds) : sql`false`),
      applications: and(
        visibleRecordBranches(applicationsTable.branchId, branchIds),
        allowed("applications") ? inArray(applicationsTable.agentId, agentIds) : sql`false`,
      ),
      agentIds,
      canViewAgentRevenue: allowed("commissions"),
    };
  }

  const permissions = isAdminRole(user.role) ? null : await getEffectivePermissionSet(user);
  const assignmentVisibility = permissions ? getAssignmentVisibility(permissions) : null;
  const agencyAgentIds = assignmentVisibility && assignmentVisibility !== "all" ? await getAgencyMemberAgentIds(user.id) : [];
  return {
    leads: and(leadBranch, staffLeadReadScope(user.id, permissions)),
    students: and(studentBranch, staffStudentReadScope(user.id, assignmentVisibility, agencyAgentIds)),
    applications: GLOBAL_APPLICATION_STAFF_ROLES.has(user.role) ? undefined : applicationInStaffBranchScope(branchIds ?? []),
    agentIds: [],
    canViewAgentRevenue: false,
  };
}

async function dashboardRevenue(
  user: SessionUser, season: string | null, { agentIds, canViewAgentRevenue }: Awaited<ReturnType<typeof dashboardRecordScope>>,
) {
  const isAgent = isAgentRole(user.role);
  if (isAgent) {
    if (!canViewAgentRevenue || !agentIds.length) return;
  } else if (!FINANCE_ROLES.includes(user.role) ||
    !await userHasPermission(user, "finance.view") || !await userHasPermission(user, "finance.commissions_view")) {
    return;
  }

  const agent = isAgent ? await getAgentRecord(user.id, user.role) : undefined;
  if (isAgent && (!agent || !agentIds.includes(agent.id))) return;
  const subAgent = user.role === "sub_agent" || Boolean(agent?.parentAgentId);
  return readDashboardRevenue(
    agent ? { kind: subAgent ? "subAgent" : "agent", agentIds: [agent.id] } : { kind: "company", viewer: user },
    season,
  );
}

router.get("/stats/overview", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const user = req.user!;
  const season = typeof req.query.season === "string" && req.query.season ? req.query.season : null;
  const [scope, stages] = await Promise.all([
    dashboardRecordScope(user),
    db.select({ key: pipelineStagesTable.key, variant: pipelineStagesTable.variant }).from(pipelineStagesTable).where(and(
      eq(pipelineStagesTable.entityType, "application"),
      inArray(pipelineStagesTable.variant, ["won", "lost"]),
    )),
  ]);
  const wonKeys = stages.filter(stage => stage.variant === "won").map(stage => stage.key);
  const terminalKeys = stages.map(stage => stage.key);
  const leadFilter = and(isNull(leadsTable.deletedAt), scope.leads, season ? eq(leadsTable.season, season) : undefined);
  const studentFilter = and(isNull(studentsTable.deletedAt), scope.students, season ? eq(studentsTable.season, season) : undefined);
  const appFilter = and(isNull(applicationsTable.deletedAt), scope.applications, season ? eq(applicationsTable.season, season) : undefined);

  const [[{ leads }], [{ students }], [{ applications, active, enrolled }], revenue] = await Promise.all([
    db.select({ leads: sql<number>`count(*)` }).from(leadsTable).where(leadFilter),
    db.select({ students: sql<number>`count(*)` }).from(studentsTable).where(studentFilter),
    db.select({
      applications: sql<number>`count(*)`,
      active: terminalKeys.length
        ? sql<number>`count(*) FILTER (WHERE ${notInArray(applicationsTable.stage, terminalKeys)})`
        : sql<number>`count(*)`,
      enrolled: wonKeys.length
        ? sql<number>`count(DISTINCT ${applicationsTable.studentId}) FILTER (WHERE ${inArray(applicationsTable.stage, wonKeys)})`
        : sql<number>`0`,
    }).from(applicationsTable).where(appFilter),
    dashboardRevenue(user, season, scope),
  ]);

  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    totalLeads: Number(leads),
    totalStudents: Number(students),
    totalApplications: Number(applications),
    activeApplications: Number(active),
    enrolledStudents: Number(enrolled),
    ...revenue,
  });
});

router.get("/stats/growth/trends", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES), validate({ query: dashboardGrowthQuerySchema }), async (req, res): Promise<void> => {
  const { query } = getValidated<{ query: typeof dashboardGrowthQuerySchema }>(req);
  if (query.staffId !== undefined && !isAdminRole(req.user!.role)) {
    res.status(403).json({ error: "Staff filtering is not available to this role" });
    return;
  }
  const scope = await dashboardRecordScope(req.user!);
  const { rows } = await db.execute<DashboardGrowthRow>(dashboardGrowthQuery(query, scope));
  const { date, from, through } = rows[0];
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    date,
    from,
    through,
    buckets: rows.map(({ start, leads, applications }) => ({ start, leads: Number(leads), applications: Number(applications) })),
  });
});

router.get("/stats/growth", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const season = typeof req.query.season === "string" && /^[1-9]\d{3}$/.test(req.query.season) ? req.query.season : null;
  const scope = await dashboardRecordScope(req.user!);
  res.setHeader("Cache-Control", "private, no-store");

  if (season) {
    const { rows } = await db.execute<DashboardGrowthRow>(dashboardGrowthQuery({ season, range: "yearly" }, scope, true));
    const spansYears = rows.some(row => row.start.slice(0, 4) !== season);
    const label = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC", month: "short", ...(spansYears ? { year: "numeric" } : {}),
    });
    res.json(rows.map(row => ({
      name: label.format(new Date(row.start + "Z")),
      leads: Number(row.leads), students: Number(row.students), applications: Number(row.applications),
    })));
    return;
  }

  const now = new Date();
  const result = await Promise.all(Array.from({ length: 6 }, async (_, index) => {
    const start = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    const dateFilter = sql`created_at >= ${start.toISOString()} AND created_at < ${end.toISOString()}`;
    const [[{ leads }], [{ students }], [{ applications }]] = await Promise.all([
      db.select({ leads: sql<number>`count(*)` }).from(leadsTable).where(and(isNull(leadsTable.deletedAt), dateFilter, scope.leads)),
      db.select({ students: sql<number>`count(*)` }).from(studentsTable).where(and(isNull(studentsTable.deletedAt), dateFilter, scope.students)),
      db.select({ applications: sql<number>`count(*)` }).from(applicationsTable).where(and(isNull(applicationsTable.deletedAt), dateFilter, scope.applications)),
    ]);
    return {
      name: start.toLocaleString("en-US", { month: "short" }),
      leads: Number(leads), students: Number(students), applications: Number(applications),
    };
  }));
  res.json(result);
});

const kommoQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  staffId: z.coerce.number().int().positive().optional(),
});

const emptyWorkMetrics = () => ({
  created: 0,
  scheduled: 0,
  completed: 0,
  open: 0,
  pending: 0,
  overdue: 0,
  completionRate: 0,
  onTimeRate: 0,
});

router.get("/stats/kommo-summary", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), validate({ query: kommoQuerySchema }), async (req, res): Promise<void> => {
  const user = req.user!;
  const { from: fromStr, to: toStr, staffId: rawStaffId } = getValidated<{ query: typeof kommoQuerySchema }>(req).query;

  res.setHeader("Cache-Control", "private, no-store");
  const today = activityWindow("daily");
  const to = toStr ? new Date(toStr) : today.to;
  const from = fromStr ? new Date(fromStr) : today.from;
  if (isNaN(from.getTime()) || isNaN(to.getTime())) {
    res.status(400).json({ error: "Invalid from/to date" });
    return;
  }
  if (from >= to) {
    res.status(400).json({ error: "from must be before to" });
    return;
  }

  const isAdmin = isAdminRole(user.role);
  const isAgent = isAgentRole(user.role);

  let staffFilter: number | null = null;
  let agentIds: number[] = [];
  let visibleMessageUserIds: number[] = [];

  if (isAdmin) {
    staffFilter = rawStaffId ?? null;
  } else if (isAgent) {
    agentIds = await getAgentVisibleIds(user.id, user.role);
    if (agentIds.length === 0) {
      res.json({
        avgReplyTime: 0,
        medianReplyTime: 0,
        longestAwaiting: 0,
        awaitingReplyCount: 0,
        replySamples: 0,
        activeLeads: 0,
        wonLeads: 0,
        lostLeads: 0,
        incomingMessages: 0,
        outgoingMessages: 0,
        channels: [],
        tasks: emptyWorkMetrics(),
        followUps: emptyWorkMetrics(),
      });
      return;
    }
    const [agentUsers, agentStaffUsers] = await Promise.all([
      db
        .select({ id: agentsTable.userId })
        .from(agentsTable)
        .where(inArray(agentsTable.id, agentIds)),
      db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(inArray(usersTable.managingAgentId, agentIds)),
    ]);
    visibleMessageUserIds = Array.from(new Set([
      ...agentUsers.map((row) => row.id).filter((id): id is number => id !== null),
      ...agentStaffUsers.map((row) => row.id),
    ]));
  } else {
    staffFilter = user.id;
  }

  const dateFrom = from.toISOString();
  const dateTo = to.toISOString();

  const wonLeadStatus = "won";
  const lostLeadStatus = "lost";

  const scope = await dashboardRecordScope(user);
  const branchIds = await getVisibleBranchIds(user.id, user.role, user);
  const leadWhere = and(isNull(leadsTable.deletedAt), scope.leads,
    staffFilter !== null ? eq(leadsTable.assignedToId, staffFilter) : undefined);
  const leadWhereWon = and(leadWhere, eq(leadsTable.status, wonLeadStatus));
  const leadWhereLost = and(leadWhere, eq(leadsTable.status, lostLeadStatus));
  const leadWhereActive = and(leadWhere, ne(leadsTable.status, wonLeadStatus), ne(leadsTable.status, lostLeadStatus));

  const branches = branchIds?.length ? sql.join(branchIds.map(id => sql`${id}`), sql`,`) : sql`NULL`;
  const agencies = agentIds.length ? sql.join(agentIds.map(id => sql`${id}`), sql`,`) : sql`NULL`;
  const agencyUsers = visibleMessageUserIds.length ? sql.join(visibleMessageUserIds.map(id => sql`${id}`), sql`,`) : sql`NULL`;
  const conversationFilter = branchIds === null ? sql`` : isAgent
    ? sql`AND COALESCE(c.assigned_to_id, c.created_by_id) IN (${agencyUsers})
        AND EXISTS (SELECT 1 FROM external_contacts ec WHERE ec.id=c.external_contact_id
          AND (ec.agent_id IN (${agencies}) OR ec.lead_id IS NOT NULL OR ec.student_id IS NOT NULL)
          AND (ec.agent_id IS NULL OR ec.agent_id IN (${agencies}))
          AND (ec.lead_id IS NULL OR EXISTS (SELECT 1 FROM leads WHERE id=ec.lead_id AND deleted_at IS NULL AND ${scope.leads}))
          AND (ec.student_id IS NULL OR EXISTS (SELECT 1 FROM students WHERE id=ec.student_id AND deleted_at IS NULL AND ${scope.students})))`
    : sql`AND EXISTS (SELECT 1 FROM branches report_branch WHERE report_branch.archived_at IS NULL
        AND report_branch.id IN (${branches}) AND ${sql.raw(conversationInBranch)})`;
  const authorFilter = branchIds === null ? sql`` : isAgent
    ? sql`AND (m.direction <> 'outbound' OR m.sender_id IN (${agencyUsers}))`
    : sql`AND (m.direction <> 'outbound' OR EXISTS (SELECT 1 FROM users author WHERE author.id=m.sender_id
        AND author.deleted_at IS NULL AND author.branch_id IN (${branches})))`;

  const [[{ active }], [{ won }], [{ lost }]] = await Promise.all([
    db.select({ active: sql<number>`count(*)` }).from(leadsTable).where(leadWhereActive),
    db.select({ won: sql<number>`count(*)` }).from(leadsTable).where(leadWhereWon),
    db.select({ lost: sql<number>`count(*)` }).from(leadsTable).where(leadWhereLost),
  ]);

  // Staff attribution model:
  //   - incoming = conversations currently assigned to that staff member;
  //   - outgoing = messages actually authored by that staff member;
  //   - All Staff excludes sender-less AI/system outbound messages so the
  //     performance panel cannot credit automation to humans.
  const messageScopeSql = staffFilter !== null
    ? sql`AND (
        (m.direction = 'inbound' AND c.assigned_to_id = ${staffFilter})
        OR (m.direction = 'outbound' AND m.sender_id = ${staffFilter})
      )`
    : isAgent
      ? visibleMessageUserIds.length > 0
        ? sql`AND (
            (m.direction = 'inbound' AND (
              c.assigned_to_id IN (${sql.join(visibleMessageUserIds.map((id) => sql`${id}`), sql`, `)})
              OR c.created_by_id IN (${sql.join(visibleMessageUserIds.map((id) => sql`${id}`), sql`, `)})
            ))
            OR (m.direction = 'outbound' AND m.sender_id IN (${sql.join(visibleMessageUserIds.map((id) => sql`${id}`), sql`, `)}))
          )`
        : sql`AND false`
      : sql`AND (m.direction = 'inbound' OR (m.direction = 'outbound' AND m.sender_id IS NOT NULL))`;

  const msgCountResult = await db.execute<{
    incoming: string | number | null;
    outgoing: string | number | null;
  }>(sql`
    SELECT
      COALESCE(SUM(CASE WHEN m.direction = 'inbound' THEN 1 ELSE 0 END), 0) AS incoming,
      COALESCE(SUM(CASE WHEN m.direction = 'outbound' THEN 1 ELSE 0 END), 0) AS outgoing
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE m.created_at >= ${dateFrom}
      AND m.created_at < ${dateTo}
      ${messageScopeSql} ${conversationFilter} ${authorFilter}
  `);
  const msgCounts = (((msgCountResult as any).rows ?? msgCountResult) as any[])?.[0] ?? {};

  // Per-channel breakdown uses the exact same ownership predicate as totals.
  const channelResult = await db.execute<{
    channel: string | null;
    incoming: string | number | null;
    outgoing: string | number | null;
  }>(sql`
    SELECT
      COALESCE(m.channel, 'other') AS channel,
      COALESCE(SUM(CASE WHEN m.direction = 'inbound' THEN 1 ELSE 0 END), 0) AS incoming,
      COALESCE(SUM(CASE WHEN m.direction = 'outbound' THEN 1 ELSE 0 END), 0) AS outgoing
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE m.created_at >= ${dateFrom}
      AND m.created_at < ${dateTo}
      ${messageScopeSql} ${conversationFilter} ${authorFilter}
    GROUP BY COALESCE(m.channel, 'other')
  `);
  const channelRows = (((channelResult as any).rows ?? channelResult) as any[]) ?? [];

  // "Connected" = an active channel_accounts row exists for that channel.
  const connectedRows = await db.select({ channel: channelAccountsTable.channel })
    .from(channelAccountsTable)
    .where(eq(channelAccountsTable.isActive, true))
    .groupBy(channelAccountsTable.channel);
  const connectedSet = new Set(connectedRows.map((r) => String(r.channel)));

  const channels = channelRows.map((r) => ({
    channel: String(r.channel ?? "other"),
    incoming: Number(r.incoming ?? 0),
    outgoing: Number(r.outgoing ?? 0),
    connected: connectedSet.has(String(r.channel)),
  }));
  // Include connected-but-silent channels so the UI can show them as 0/0 connected.
  for (const ch of connectedSet) {
    if (!channels.some((c) => c.channel === ch)) {
      channels.push({ channel: ch, incoming: 0, outgoing: 0, connected: true });
    }
  }

  const replyOwnerSql = staffFilter !== null
    ? sql`AND p.first_reply_sender_id = ${staffFilter}`
    : isAgent
      ? visibleMessageUserIds.length > 0
        ? sql`AND p.first_reply_sender_id IN (${sql.join(visibleMessageUserIds.map((id) => sql`${id}`), sql`, `)})`
        : sql`AND false`
      : sql`AND p.first_reply_sender_id IS NOT NULL`;
  const awaitingOwnerSql = staffFilter !== null
    ? sql`AND c.assigned_to_id = ${staffFilter}`
    : isAgent
      ? visibleMessageUserIds.length > 0
        ? sql`AND (
            c.assigned_to_id IN (${sql.join(visibleMessageUserIds.map((id) => sql`${id}`), sql`, `)})
            OR c.created_by_id IN (${sql.join(visibleMessageUserIds.map((id) => sql`${id}`), sql`, `)})
          )`
        : sql`AND false`
      : sql``;

  // One response sample per sender-backed human reply. It is paired with the
  // first inbound message received after that conversation's previous human
  // reply. This treats consecutive customer messages as one turn and prevents
  // sender-less bot/system messages from ending that turn or being credited to
  // a staff member. Current waiting conversations use the same human-only rule.
  const replyRows = await db.execute<{
    avg_reply_seconds: string | null;
    median_reply_seconds: string | null;
    reply_samples: string | number | null;
    longest_awaiting_seconds: string | null;
    awaiting_reply_count: string | number | null;
  }>(sql`
    WITH human_replies AS (
      SELECT
        m.id,
        m.conversation_id,
        m.sender_id,
        m.created_at,
        LAG(m.created_at) OVER (
          PARTITION BY m.conversation_id
          ORDER BY m.created_at, m.id
        ) AS previous_reply_at,
        LAG(m.id) OVER (
          PARTITION BY m.conversation_id
          ORDER BY m.created_at, m.id
        ) AS previous_reply_id
      FROM messages m
      JOIN conversations c ON c.id=m.conversation_id
      WHERE m.direction = 'outbound'
        AND m.sender_id IS NOT NULL ${conversationFilter} ${authorFilter}
    ),
    pairs AS (
      SELECT
        hr.conversation_id,
        inbound.created_at AS inbound_at,
        hr.created_at AS first_reply_at,
        hr.sender_id AS first_reply_sender_id,
        EXTRACT(EPOCH FROM (hr.created_at - inbound.created_at)) AS reply_seconds
      FROM human_replies hr
      JOIN LATERAL (
        SELECT mi.created_at
        FROM messages mi
        WHERE mi.conversation_id = hr.conversation_id
          AND mi.direction = 'inbound'
          AND (mi.created_at, mi.id) < (hr.created_at, hr.id)
          AND (
            hr.previous_reply_at IS NULL
            OR (mi.created_at, mi.id) > (hr.previous_reply_at, hr.previous_reply_id)
          )
        ORDER BY mi.created_at ASC, mi.id ASC
        LIMIT 1
      ) inbound ON true
      WHERE hr.created_at >= ${from}
        AND hr.created_at < ${to}
    ),
    reply_stats AS (
      SELECT
        AVG(p.reply_seconds) AS avg_reply_seconds,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY p.reply_seconds) AS median_reply_seconds,
        COUNT(*) AS reply_samples
      FROM pairs p
      WHERE p.first_reply_at IS NOT NULL ${replyOwnerSql}
    ),
    current_conversation_turns AS (
      SELECT
        c.id AS conversation_id,
        c.assigned_to_id,
        c.created_by_id,
        last_human.created_at AS human_reply_at,
        last_human.id AS human_reply_id,
        first_unanswered.created_at AS inbound_at,
        first_unanswered.id AS inbound_id
      FROM conversations c
      LEFT JOIN LATERAL (
        SELECT mo.id, mo.created_at
        FROM messages mo
        WHERE mo.conversation_id = c.id
          AND mo.direction = 'outbound'
          AND mo.sender_id IS NOT NULL
        ORDER BY mo.created_at DESC, mo.id DESC
        LIMIT 1
      ) last_human ON true
      LEFT JOIN LATERAL (
        SELECT mi.id, mi.created_at
        FROM messages mi
        WHERE mi.conversation_id = c.id
          AND mi.direction = 'inbound'
          AND (
            last_human.created_at IS NULL
            OR (mi.created_at, mi.id) > (last_human.created_at, last_human.id)
          )
        ORDER BY mi.created_at ASC, mi.id ASC
        LIMIT 1
      ) first_unanswered ON true
      WHERE COALESCE(c.status, 'open') = 'open' ${conversationFilter}
    ),
    awaiting_stats AS (
      SELECT
        MAX(EXTRACT(EPOCH FROM (now() - c.inbound_at))) AS longest_awaiting_seconds,
        COUNT(*) AS awaiting_reply_count
      FROM current_conversation_turns c
      WHERE c.inbound_at IS NOT NULL
        ${awaitingOwnerSql}
    )
    SELECT *
    FROM reply_stats
    CROSS JOIN awaiting_stats
  `);

  const replyRow = ((replyRows as any).rows ?? (replyRows as any))?.[0] ?? {};
  const avgReplyTime = replyRow.avg_reply_seconds != null ? Math.round(Number(replyRow.avg_reply_seconds)) : 0;
  const medianReplyTime = replyRow.median_reply_seconds != null ? Math.round(Number(replyRow.median_reply_seconds)) : 0;
  const longestAwaiting = replyRow.longest_awaiting_seconds != null
    ? Math.max(0, Math.round(Number(replyRow.longest_awaiting_seconds)))
    : 0;
  const replySamples = Number(replyRow.reply_samples ?? 0);
  const awaitingReplyCount = Number(replyRow.awaiting_reply_count ?? 0);

  const workOwnerIds = staffFilter !== null
    ? [staffFilter]
    : isAgent
      ? visibleMessageUserIds
      : [];
  const visibleTasks = taskScope(user, await getEffectivePermissionSet(user));
  const taskOwnerSql = workOwnerIds.length > 0
    ? sql`AND t.assigned_to IN (${sql.join(workOwnerIds.map((id) => sql`${id}`), sql`, `)})`
    : isAgent
      ? sql`AND false`
      : sql``;
  const followUpOwnerSql = workOwnerIds.length > 0
    ? sql`AND COALESCE(f.assigned_to_id, f.created_by_id) IN (${sql.join(workOwnerIds.map((id) => sql`${id}`), sql`, `)})`
    : isAgent
      ? sql`AND false`
      : sql``;

  const [taskResult, followUpResult] = await Promise.all([
    db.execute(sql`
      WITH scoped_tasks AS (
        SELECT
          t.*,
          CASE
            WHEN t.due_date ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN t.due_date::date
            ELSE NULL
          END AS due_on
        FROM tasks t
        WHERE t.archived_at IS NULL
          AND t.id IN (SELECT tasks.id FROM tasks WHERE ${visibleTasks})
          ${taskOwnerSql}
      )
      SELECT
        COUNT(*) FILTER (WHERE created_at >= ${from} AND created_at < ${to}) AS created,
        COUNT(*) FILTER (WHERE completed_at >= ${from} AND completed_at < ${to}) AS completed,
        COUNT(*) FILTER (WHERE status <> 'done') AS open,
        COUNT(*) FILTER (WHERE status <> 'done' AND due_on < (now() AT TIME ZONE 'Europe/Istanbul')::date) AS overdue,
        COUNT(*) FILTER (
          WHERE due_on >= (${dateFrom}::timestamptz AT TIME ZONE 'Europe/Istanbul')::date
            AND due_on <= ((${dateTo}::timestamptz - interval '1 microsecond') AT TIME ZONE 'Europe/Istanbul')::date
        ) AS due_in_period,
        COUNT(*) FILTER (
          WHERE status = 'done'
            AND due_on >= (${dateFrom}::timestamptz AT TIME ZONE 'Europe/Istanbul')::date
            AND due_on <= ((${dateTo}::timestamptz - interval '1 microsecond') AT TIME ZONE 'Europe/Istanbul')::date
        ) AS completed_due,
        COUNT(*) FILTER (
          WHERE status = 'done'
            AND completed_at IS NOT NULL
            AND completed_at < ((due_on + 1)::timestamp AT TIME ZONE 'Europe/Istanbul')
            AND due_on >= (${dateFrom}::timestamptz AT TIME ZONE 'Europe/Istanbul')::date
            AND due_on <= ((${dateTo}::timestamptz - interval '1 microsecond') AT TIME ZONE 'Europe/Istanbul')::date
        ) AS on_time
      FROM scoped_tasks
    `),
    db.execute(sql`
      WITH scoped_followups AS (
        SELECT f.*
        FROM follow_ups f
        WHERE true
          ${followUpOwnerSql}
        AND (f.lead_id IS NULL OR EXISTS (SELECT 1 FROM leads WHERE id=f.lead_id AND deleted_at IS NULL AND ${scope.leads ?? sql`true`}))
        AND (f.student_id IS NULL OR EXISTS (SELECT 1 FROM students WHERE id=f.student_id AND deleted_at IS NULL AND ${scope.students ?? sql`true`}))
        ${branchIds === null ? sql`` : sql`AND (f.student_id IS NOT NULL OR f.lead_id IS NOT NULL)`}
      )
      SELECT
        COUNT(*) FILTER (WHERE scheduled_at >= ${from} AND scheduled_at < ${to}) AS scheduled,
        COUNT(*) FILTER (WHERE completed_at >= ${from} AND completed_at < ${to}) AS completed,
        COUNT(*) FILTER (WHERE completed = false) AS pending,
        COUNT(*) FILTER (WHERE completed = false AND scheduled_at < now()) AS overdue,
        COUNT(*) FILTER (
          WHERE completed = true
            AND scheduled_at >= ${from}
            AND scheduled_at < ${to}
        ) AS completed_scheduled,
        COUNT(*) FILTER (
          WHERE completed = true
            AND completed_at IS NOT NULL
            AND completed_at <= scheduled_at
            AND scheduled_at >= ${from}
            AND scheduled_at < ${to}
        ) AS on_time
      FROM scoped_followups
    `),
  ]);

  const taskRow = (((taskResult as any).rows ?? taskResult) as any[])?.[0] ?? {};
  const followUpRow = (((followUpResult as any).rows ?? followUpResult) as any[])?.[0] ?? {};
  const percentage = (numerator: unknown, denominator: unknown): number => {
    const n = Number(numerator ?? 0);
    const d = Number(denominator ?? 0);
    return d > 0 ? Math.round((n / d) * 100) : 0;
  };
  const tasks = {
    created: Number(taskRow.created ?? 0),
    completed: Number(taskRow.completed ?? 0),
    open: Number(taskRow.open ?? 0),
    overdue: Number(taskRow.overdue ?? 0),
    completionRate: percentage(taskRow.completed_due, taskRow.due_in_period),
    onTimeRate: percentage(taskRow.on_time, taskRow.completed_due),
  };
  const followUps = {
    scheduled: Number(followUpRow.scheduled ?? 0),
    completed: Number(followUpRow.completed ?? 0),
    pending: Number(followUpRow.pending ?? 0),
    overdue: Number(followUpRow.overdue ?? 0),
    completionRate: percentage(followUpRow.completed_scheduled, followUpRow.scheduled),
    onTimeRate: percentage(followUpRow.on_time, followUpRow.completed_scheduled),
  };

  res.json({
    avgReplyTime,
    medianReplyTime,
    longestAwaiting,
    awaitingReplyCount,
    replySamples,
    activeLeads: Number(active),
    wonLeads: Number(won),
    lostLeads: Number(lost),
    incomingMessages: Number(msgCounts.incoming ?? 0),
    outgoingMessages: Number(msgCounts.outgoing ?? 0),
    channels,
    tasks,
    followUps,
  });
});

export default router;
