import { db, pool } from "@workspace/db";
import { ADMIN_ROLES, STAFF_ROLES } from "@workspace/roles";
import { sql } from "drizzle-orm";
import { buildNotificationEmail, getAppBaseUrl, sendEmail } from "../email";
import { emailDeliveryAllowed } from "../emailDeliveryPolicy";
import { inboxEffectiveAssignedToSql, inboxStaffWaitingSinceSql } from "../inboxConversationIndicators";
import { getEffectivePermissionSet } from "../permissions";
import { taskScope } from "../taskScope";
import { isValidTimeZone } from "./botSchedule";
import { STAFF_INBOX_TEST_DIGEST_EMAIL, staffInboxFeatures, staffInboxWorkflowUatEnabled } from "./staffInboxFeatures";
import { staffInboxUrgencySql } from "./staffInboxUrgency";

export type DigestSchedule = { weekday: number; start_minutes: number; end_minutes: number };
type StaffMember = { id: number; email: string | null; role: string; branch_id: number | null; timezone: string | null; label: string };

function localClock(now: Date, timezone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(part => [part.type, part.value]));
  const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  return { date, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

function shiftEnd(rows: DigestSchedule[], weekday: number) {
  const valid = rows.filter(row => row.weekday >= 0 && row.weekday <= 6
    && row.start_minutes >= 0 && row.start_minutes < 1440 && row.end_minutes >= 0 && row.end_minutes <= 1440
    && row.start_minutes !== row.end_minutes);
  const ends = (day: number) => valid.filter(row => row.weekday === day)
    .map(row => row.end_minutes + (row.end_minutes < row.start_minutes ? 1440 : 0));
  const today = ends(weekday);
  if (today.length) return Math.max(...today);
  const typical = [1, 2, 3, 4, 5].flatMap(day => {
    const values = ends(day);
    return values.length ? [Math.max(...values)] : [];
  });
  const count = (value: number) => typical.filter(ending => ending === value).length;
  typical.sort((a, b) => count(b) - count(a) || b - a);
  return typical[0] ?? null;
}

export function dueStaffDigestDay(now: Date, timezone: string, schedules: DigestSchedule[]) {
  const { date, minute } = localClock(now, timezone);
  for (const offset of [1, 0]) {
    const day = new Date(date.getTime() - offset * 86_400_000);
    const end = shiftEnd(schedules, day.getUTCDay());
    if (end === null) continue;
    const elapsed = minute + offset * 1440 - end;
    if (elapsed >= 0 && elapsed < 90) return day.toISOString().slice(0, 10);
  }
  return null;
}

function staffZone(person: StaffMember) {
  return person.timezone && isValidTimeZone(person.timezone) ? person.timezone : "Europe/Istanbul";
}

const selectedStaffColumns = `u.id,u.email,u.role,u.branch_id,u.timezone,
  trim(concat_ws(' ',u.first_name,u.last_name)) AS label`;

async function readStaff(id: number) {
  const { rows: [person] } = await pool.query<StaffMember>(`
    SELECT ${selectedStaffColumns} FROM users u WHERE u.id=$1
      AND u.role=ANY($2) AND u.deleted_at IS NULL AND u.is_active=true
  `, [id, STAFF_ROLES]);
  return person ?? null;
}

async function readTeam(person: StaffMember) {
  if (!ADMIN_ROLES.includes(person.role) || (person.role !== "super_admin" && person.branch_id === null)) return [person];
  const result = await pool.query<StaffMember>(`
    SELECT ${selectedStaffColumns} FROM users u WHERE u.deleted_at IS NULL AND u.is_active=true
      AND u.role=ANY($1) AND ($2 OR u.branch_id=$3 OR u.id=$4) ORDER BY u.id LIMIT 200
  `, [STAFF_ROLES, person.role === "super_admin", person.branch_id, person.id]);
  return result.rows.some(row => row.id === person.id) ? result.rows : [person, ...result.rows];
}

async function readSchedule(userIds: number[]) {
  const result = await pool.query<DigestSchedule & { user_id: number }>(
    "SELECT user_id,weekday,start_minutes,end_minutes FROM staff_work_schedules WHERE user_id=ANY($1::integer[]) ORDER BY user_id,weekday,start_minutes",
    [userIds]);
  const schedules = new Map<number, DigestSchedule[]>();
  for (const row of result.rows) {
    const list = schedules.get(row.user_id) ?? [];
    list.push(row);
    schedules.set(row.user_id, list);
  }
  return schedules;
}

const staffRolesSql = sql.join(STAFF_ROLES.map(role => sql`${role}`), sql`, `);

async function makeDigest(person: StaffMember, now = new Date()) {
  const people = await readTeam(person);
  const timezone = staffZone(person);
  const teamIds = people.map(row => row.id);
  const ids = sql.join(teamIds.map(id => sql`${id}`), sql`, `);
  const schedules = await readSchedule(teamIds);
  const day = localClock(now, timezone).date.toISOString().slice(0, 10);
  const unrestricted = person.role === "super_admin";
  const seesAgentRecords = ADMIN_ROLES.includes(person.role);
  const urgent = staffInboxFeatures().urgency ? sql`${staffInboxUrgencySql()} IS NOT NULL` : sql`false`;
  const viewer = { id:person.id, role:person.role, branchId:person.branch_id };
  const scopedTasks = taskScope(viewer,await getEffectivePermissionSet(viewer));
  const [inbox, documents, tasks] = await Promise.all([
    db.execute<{ owner: number; waiting: number; urgent: number; oldest: string | null; oldest_id: number | null }>(sql`
      WITH scoped AS (
        SELECT conversations.id,(${inboxEffectiveAssignedToSql()}) AS owner, ${inboxStaffWaitingSinceSql()} AS waiting_since,
          (${urgent}) AS urgent FROM conversations
        LEFT JOIN external_contacts ec ON ec.id=conversations.external_contact_id
        LEFT JOIN students s ON s.id=ec.student_id AND s.deleted_at IS NULL
        LEFT JOIN leads l ON l.id=ec.lead_id AND l.deleted_at IS NULL
        WHERE conversations.is_archived=false AND conversations.status IN ('open','needs_human') AND conversations.channel<>'internal'
          AND (${inboxEffectiveAssignedToSql()}) IN (${ids})
          AND NOT coalesce(ec.is_blocked,false)
          AND (${seesAgentRecords} OR coalesce(s.agent_id,l.agent_id) IS NULL)
          AND (${unrestricted} OR coalesce(s.branch_id,l.branch_id) IS NULL OR coalesce(s.branch_id,l.branch_id)=${person.branch_id})
      )
      SELECT owner,count(*) FILTER(WHERE waiting_since <= ${now.toISOString()}::timestamptz-interval '12 hours')::integer AS waiting,
        count(*) FILTER(WHERE urgent AND waiting_since IS NOT NULL)::integer AS urgent,
        min(waiting_since)::text AS oldest,
        (array_agg(id ORDER BY waiting_since,id) FILTER (WHERE waiting_since IS NOT NULL))[1] AS oldest_id
      FROM scoped GROUP BY owner`),
    db.execute<{ owner: number; count: number }>(sql`
      SELECT coalesce(a.assigned_to_id,s.assigned_to_id) AS owner,count(*)::integer
      FROM applications a JOIN students s ON s.id=a.student_id
      WHERE a.deleted_at IS NULL AND s.deleted_at IS NULL AND coalesce(a.assigned_to_id,s.assigned_to_id) IN (${ids})
        AND (${unrestricted} OR coalesce(a.branch_id,s.branch_id) IS NULL OR coalesce(a.branch_id,s.branch_id)=${person.branch_id})
        AND (${seesAgentRecords} OR s.agent_id IS NULL)
        AND EXISTS (SELECT 1 FROM application_stage_documents d WHERE d.application_id=a.id
          AND d.is_missing_doc_note AND d.fulfilled_at IS NULL AND d.responded_at IS NULL
          AND d.uploaded_by_role IN (${staffRolesSql}) AND (d.stage=a.stage OR d.action_target_stage_key=a.stage))
      GROUP BY owner`),
    db.execute<{ owner: number; count: number }>(sql`
      SELECT owner,sum(total)::integer AS count FROM (
        SELECT assigned_to_id AS owner,count(*) AS total FROM follow_ups
        WHERE assigned_to_id IN (${ids}) AND NOT completed
          AND scheduled_at < ((${day}::date + 1)::timestamp AT TIME ZONE ${timezone}) GROUP BY assigned_to_id
        UNION ALL
        SELECT assigned_to AS owner,count(*) AS total FROM tasks WHERE assigned_to IN (${ids}) AND ${scopedTasks}
        AND archived_at IS NULL AND completed_at IS NULL AND status NOT IN ('done','completed','cancelled')
        AND due_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' AND left(due_date, 10) <= ${day} GROUP BY assigned_to
      ) AS pending GROUP BY owner`),
  ]);
  const inboxFor = new Map(inbox.rows.map(row => [row.owner, row]));
  const documentsFor = new Map(documents.rows.map(row => [row.owner, row.count]));
  const tasksFor = new Map(tasks.rows.map(row => [row.owner, row.count]));
  const rows = people.map(member => {
    const item = inboxFor.get(member.id);
    const zone = staffZone(member);
    const local = localClock(now, zone);
    const end = shiftEnd(schedules.get(member.id) ?? [], local.date.getUTCDay());
    return {
      staffId: member.id, label: member.label, waiting: item?.waiting ?? 0, urgent: item?.urgent ?? 0,
      documents: documentsFor.get(member.id) ?? 0, tasks: tasksFor.get(member.id) ?? 0,
      oldestMinutes: item?.oldest ? Math.max(0, Math.floor((now.getTime() - Date.parse(item.oldest)) / 60_000)) : null,
      oldestConversationId: item?.oldest_id ?? null,
      stillWorking: end !== null && local.minute < end,
    };
  });
  const end = shiftEnd(schedules.get(person.id) ?? [], localClock(now, timezone).date.getUTCDay());
  const totals = { waiting: 0, urgent: 0, documents: 0, tasks: 0 };
  for (const row of rows) {
    totals.waiting += row.waiting;
    totals.urgent += row.urgent;
    totals.documents += row.documents;
    totals.tasks += row.tasks;
  }
  return { timezone, day, shiftEndMinutes: end, totals, people: rows };
}

export async function readStaffInboxDigest(actorId: number) {
  const person = await readStaff(actorId);
  if (!person) return null;
  const [summary, outcome] = await Promise.all([
    makeDigest(person),
    pool.query<{ local_day: string; status: string }>(
      "SELECT local_day::text,status FROM inbox_staff_digest_runs WHERE user_id=$1 ORDER BY local_day DESC LIMIT 1", [actorId]),
  ]);
  return { ...summary, lastRun: outcome.rows[0] ?? null };
}

export function staffInboxDigestDeliveryEnabled() {
  return staffInboxFeatures().digest && process.env.INBOX_STAFF_DIGEST_DELIVERY_ENABLED === "true"
    && process.env.BACKGROUND_JOBS_ENABLED === "true" && emailDeliveryAllowed();
}

export async function runStaffInboxDigestTick(now = new Date()) {
  const synthetic = staffInboxWorkflowUatEnabled();
  const delivery = staffInboxDigestDeliveryEnabled();
  if (!staffInboxFeatures().digest || !(synthetic || delivery)) return;
  const people = (await pool.query<StaffMember>(`
    SELECT ${selectedStaffColumns} FROM users u WHERE u.is_active=true AND u.deleted_at IS NULL AND u.email_verified=true
      AND u.role=ANY($1) AND EXISTS (SELECT 1 FROM staff_work_schedules WHERE user_id=u.id)
      AND (($2 AND u.email=$3) OR ($4 AND u.email NOT LIKE '%@example.invalid'))
    ORDER BY u.id LIMIT 200
  `, [STAFF_ROLES, synthetic, STAFF_INBOX_TEST_DIGEST_EMAIL, delivery])).rows;
  if (!people.length) return;
  const schedules = await readSchedule(people.map(person => person.id));
  for (const person of people) {
    if (!person.email) continue;
    const localDay = dueStaffDigestDay(now, staffZone(person), schedules.get(person.id) ?? []);
    if (!localDay) continue;
    const simulation = synthetic && person.email === STAFF_INBOX_TEST_DIGEST_EMAIL;
    const prior = await pool.query("SELECT 1 FROM inbox_staff_digest_runs WHERE user_id=$1 AND local_day=$2", [person.id, localDay]);
    if (prior.rowCount) continue;
    const summary = await makeDigest(person, now);
    const { rowCount } = await pool.query(`
      INSERT INTO inbox_staff_digest_runs(user_id,local_day,status,summary) VALUES ($1,$2,$3,$4::jsonb)
      ON CONFLICT DO NOTHING
    `, [person.id, localDay, simulation ? "simulated" : "claimed", JSON.stringify(summary)]);
    if (!rowCount || simulation) continue;
    const key = `staff-inbox-digest:${person.id}:${localDay}`;
    let status = "unavailable";
    try {
      const current = await pool.query("SELECT 1 FROM users WHERE id=$1 AND email=$2 AND email_verified=true AND is_active=true AND deleted_at IS NULL AND role=$3",
        [person.id, person.email, person.role]);
      if (current.rowCount && staffInboxDigestDeliveryEnabled()) {
        const { waiting, documents, tasks, urgent } = summary.totals;
        const totals = [
          `Waiting at least 12 hours: ${waiting}`, `Applications with outstanding documents: ${documents}`,
          `Due or overdue follow-ups: ${tasks}`, `Urgent conversations: ${urgent}`,
        ];
        const encode = (value: string) => value.replace(/[&<>"']/g, token => ({
          "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
        }[token]!));
        const team = summary.people.length > 1 ? summary.people.map(row =>
          `<p>${encode(row.label || "#" + row.staffId)}${row.stillWorking ? " (current snapshot)" : ""} ·
          Waiting ${row.waiting} · Documents ${row.documents} · Follow-ups ${row.tasks} · Urgent ${row.urgent}
          ${row.oldestMinutes === null ? "" : " · Longest wait " + row.oldestMinutes + " min"}</p>`).join("\n") : "";
        const email = await buildNotificationEmail({
          subject: "Staff Inbox end-of-shift summary",
          bodyHtml: totals.map(line => `<p>${line}</p>`).join("\n") + team,
          actionUrl: new URL("/staff/messages", getAppBaseUrl()).toString(),
          actionLabel: "Open Staff Inbox",
        });
        const sent = await sendEmail(person.email, email, { idempotencyKey: key });
        const queued = await pool.query("SELECT 1 FROM email_queue WHERE idempotency_key=$1 AND status IN ('pending','processing')", [key]);
        status = sent ? "sent" : queued.rowCount ? "queued" : "unavailable";
      }
    } catch {
      console.warn("[staff-inbox-digest] delivery unavailable", person.id);
    } finally {
      await pool.query("UPDATE inbox_staff_digest_runs SET status=$3 WHERE user_id=$1 AND local_day=$2 AND status='claimed'",
        [person.id, localDay, status]);
    }
  }
}
