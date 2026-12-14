import { createHash, randomUUID } from "node:crypto";
import { db, auditLogsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { staffInboxWorkflowUatEnabled } from "./inbox/staffInboxFeatures";
import { MergePreflightError } from "./studentMergePreflight";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const linkLimit = 250;
const relations = {
  applications: "student_id",
  documents: "student_id",
  education_records: "student_id",
  student_education_records: "student_id",
  external_contacts: "student_id",
  follow_ups: "student_id",
  leads: "converted_student_id",
  notes: "resource_id",
} as const;
const historical = [
  "application_creation_requests", "application_eligibility_receipts", "commissions", "document_profile_reviews",
  "invoices", "message_campaign_recipients", "portal_submissions", "service_fees", "staff_commissions",
  "student_verified_sat_scores", "application_alternative_decisions", "application_alternative_preparations",
  "pipeline_stage_email_dispatches",
] as const;
type Relation = keyof typeof relations;
type Links = Array<{ relation: Relation; rows: { id: number; fingerprint: string }[] }>;
type Plan = { sourceId: number; targetId: number; fingerprints: string[]; links: Links };
type Review = { id: string; source_id: number; target_id: number; requested_by: number; approved_by: number | null;
  state: "pending" | "applied" | "reverted"; plan_hash: string; plan: Plan; applied_links: Plan | null;
  expires_at: string; applied_at: string | null; created_at: string };
const fail = (code: string, status = 409): never => { throw new MergePreflightError(status, code); };
const hash = (plan: Plan) => createHash("sha256").update(JSON.stringify([
  plan.sourceId, plan.targetId, plan.fingerprints,
  plan.links.map(item => [item.relation, item.rows.map(row => [row.id, row.fingerprint])]),
])).digest("hex");

export function studentMergeReviewEnabled() {
  return process.env.STUDENT_MERGE_REVIEW_ENABLED === "true" && staffInboxWorkflowUatEnabled();
}

function assertFixtureScope(rows: Array<{ email: string | null; first_name: string; last_name: string; user_id: number | null;
  agent_id: number | null; branch_id: number | null; assigned_to_id: number | null; deleted_at: string | null }>) {
  const [source, target] = rows;
  const email = source?.email?.trim().toLowerCase() ?? "";
  if (!source || !target || !/^inbox-merge-uat-[a-z0-9-]{1,48}@example\.invalid$/.test(email)
    || target.email?.trim().toLowerCase() !== email || rows.some(row => row.first_name !== "Staff Inbox Merge UAT"
      || row.user_id !== null || row.agent_id !== null)) fail("MERGE_FIXTURE_SCOPE_ONLY");
  if (source.last_name.trim().toLowerCase() !== target.last_name.trim().toLowerCase()) fail("MERGE_IDENTITY_CONFLICT");
  if (!source.branch_id || source.branch_id !== target.branch_id || source.assigned_to_id !== target.assigned_to_id) fail("MERGE_OWNERSHIP_CONFLICT");
}

async function loadPeople(tx: Tx, sourceId: number, targetId: number, lock: boolean) {
  if (!Number.isSafeInteger(sourceId) || !Number.isSafeInteger(targetId) || sourceId<=0 || targetId<=0 ||
      sourceId===targetId) return fail("MERGE_PREVIEW_NOT_AVAILABLE",404);
  const { rows } = await tx.execute<{
    id: number; email: string | null; first_name: string; last_name: string; user_id: number | null; agent_id: number | null;
    branch_id: number | null; assigned_to_id: number | null; deleted_at: string | null; fingerprint: string;
  }>(sql`SELECT p.id,p.email,p.first_name,p.last_name,p.user_id,p.agent_id,p.branch_id,p.assigned_to_id,p.deleted_at::text AS deleted_at,
      encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') AS fingerprint FROM students p
    WHERE p.id IN (${sourceId},${targetId}) ORDER BY p.id ${lock ? sql`FOR UPDATE` : sql`FOR SHARE`}`);
  const source = rows.find(r => r.id === sourceId);
  const target = rows.find(r => r.id === targetId);
  if (!source || !target) return fail("MERGE_PREVIEW_NOT_AVAILABLE", 404);
  assertFixtureScope([source, target]);
  const office=await tx.execute(sql`select b.id from branches b where b.id=${source.branch_id} and b.archived_at is null
    and (${source.assigned_to_id}::integer is null or exists (
      select 1 from users u where u.id=${source.assigned_to_id} and u.is_active and u.deleted_at is null
        and u.branch_id=b.id for share of u)) for share of b`);
  if (office.rows.length!==1) return fail("MERGE_OWNERSHIP_CONFLICT");
  return { source, target, fingerprints: [source.fingerprint, target.fingerprint] };
}

function relationSql(relation: Relation) {
  return { table: sql.identifier(relation), column: sql.identifier(relations[relation]),
    type: relation === "notes" ? sql`AND r.resource_type='student'` : sql.empty() };
}

async function assertSupportedReferences(tx: Tx, sourceId: number) {
  const reviewed = [
    ...Object.entries(relations).map(([table, field]) => table + "." + field),
    ...historical.map(table => table + ".student_id"),
    "journey_subjects.legacy_student_id", "social_attributed_leads.converted_student_id",
  ];
  const { rows: unexpected } = await tx.execute(sql`
    SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
    JOIN pg_namespace n ON n.oid=t.relnamespace
    JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND c.confrelid='public.students'::regclass
      AND (cardinality(c.conkey)<>1 OR n.nspname<>'public' OR NOT (t.relname||'.'||a.attname IN (${sql.join(reviewed.map(value => sql`${value}`), sql`, `)})))
    LIMIT 1`);
  if (unexpected.length) fail("MERGE_REFERENCE_SCHEMA_CHANGED");
  const probes = historical.map(table => sql`SELECT 1 FROM ${sql.identifier(table)} WHERE student_id=${sourceId}`);
  // Identity-bound or immutable records require a migration of their own.
  // Protected Journey/social bindings are outside this synthetic-only corridor.
  const { rows: history } = await tx.execute(sql`SELECT 1 FROM (${sql.join(probes, sql` UNION ALL `)}) AS found LIMIT 1`);
  if (history.length) fail("MERGE_HISTORY_REQUIRES_REVIEW");
}

async function readLinks(tx: Tx, ownerId: number, lock: boolean, only?: Links): Promise<Links> {
  // A student pair cannot move an application, lead or document into the
  // target if the record belongs to a different office or agency.
  const mismatch = await tx.execute(sql`
    select 1 from students s where s.id=${ownerId} and (
      exists(select 1 from applications a where a.student_id=s.id and
        (a.branch_id is distinct from s.branch_id or a.agent_id is distinct from s.agent_id)) or
      exists(select 1 from leads l where l.converted_student_id=s.id and
        (l.branch_id is distinct from s.branch_id or l.agent_id is distinct from s.agent_id)) or
      exists(select 1 from documents d where d.student_id=s.id and d.application_id is not null and not exists(
        select 1 from applications a where a.id=d.application_id and a.student_id=s.id and a.branch_id=s.branch_id))
    )`);
  if (mismatch.rows.length) return fail("MERGE_OWNERSHIP_CONFLICT");
  const result: Links = [];
  let count = 0;
  for (const relation of Object.keys(relations) as Relation[]) {
    const { table, column, type } = relationSql(relation);
    const ids = only?.find(it => it.relation === relation)?.rows.map(row => row.id);
    if (only && !ids?.length) continue;
    const condition = ids?.length ? sql`AND r.id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})` : sql.empty();
    const { rows } = await tx.execute<{ id: number; fingerprint: string }>(sql`
      SELECT r.id,encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') AS fingerprint
      FROM ${table} r WHERE r.${column}=${ownerId} ${type} ${condition}
      ORDER BY r.id LIMIT ${linkLimit + 1} ${lock ? sql`FOR UPDATE` : sql.empty()}`);
    count += rows.length;
    if (count > linkLimit) fail("MERGE_LINK_LIMIT");
    if (rows.length) result.push({ relation, rows });
  }
  return result;
}

async function readPlan(tx: Tx, sourceId: number, targetId: number, lock: boolean): Promise<Plan> {
  const { source, target, fingerprints } = await loadPeople(tx, sourceId, targetId, lock);
  if (source.deleted_at || target.deleted_at) fail("MERGE_PROFILE_CHANGED");
  await assertSupportedReferences(tx, sourceId);
  return { sourceId, targetId, fingerprints, links: await readLinks(tx, sourceId, lock) };
}

export async function previewStudentMergeReview(tx: Tx, sourceId: number, targetId: number) {
  if (!studentMergeReviewEnabled()) return undefined;
  try {
    const plan = await readPlan(tx, sourceId, targetId, false);
    return { planHash: hash(plan), moves: plan.links.map(item => ({ relation: item.relation, count: item.rows.length })) };
  } catch (error) {
    if (error instanceof MergePreflightError) return { blocker: error.code };
    throw error;
  }
}

export async function startStudentMergeReview(tx: Tx, actorId: number, input: { sourceId: number; targetId: number; planHash: string }) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('staff-inbox-student-merge-v1'))`);
  if (!studentMergeReviewEnabled()) return fail("MERGE_PREVIEW_NOT_AVAILABLE",404);
  const plan = await readPlan(tx, input.sourceId, input.targetId, false);
  if (hash(plan) !== input.planHash) fail("MERGE_PREVIEW_STALE");
  const { rows: [existing] } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM student_merge_reviews WHERE source_id=${plan.sourceId} AND target_id=${plan.targetId}
    AND plan_hash=${input.planHash} AND requested_by=${actorId} AND state='pending' AND expires_at>now() LIMIT 1`);
  if (existing) return existing;
  const id = randomUUID();
  await tx.execute(sql`INSERT INTO student_merge_reviews(id,source_id,target_id,requested_by,plan_hash,plan,expires_at)
    VALUES (${id},${plan.sourceId},${plan.targetId},${actorId},${input.planHash},${JSON.stringify(plan)}::jsonb,now()+interval '30 minutes')`);
  await mergeAudit(tx, actorId, plan.sourceId, plan.targetId, id, "student_merge_requested");
  return { id };
}

async function moveLinks(tx: Tx, links: Links, fromId: number, toId: number) {
  for (const { relation, rows } of links) {
    const { table, column, type } = relationSql(relation);
    const result = await tx.execute(sql`UPDATE ${table} r SET ${column}=${toId}
      WHERE r.${column}=${fromId} ${type} AND r.id IN (${sql.join(rows.map(row => sql`${row.id}`), sql`, `)})`);
    if (result.rowCount !== rows.length) fail("MERGE_PREVIEW_STALE");
  }
}

async function mergeAudit(tx: Tx, actorId: number, sourceId: number, targetId: number, reviewId: string, action: string) {
  await tx.insert(auditLogsTable).values({ userId: actorId, action, resource: "student", resourceId: sourceId,
    changes: JSON.stringify({ targetId, reviewId }) });
}

export async function decideStudentMergeReview(tx: Tx, actorId: number, id: string, expectedHash: string, action: "approve" | "revert") {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('staff-inbox-student-merge-v1'))`);
  if (!studentMergeReviewEnabled()) return fail("MERGE_PREVIEW_NOT_AVAILABLE",404);
  const { rows: [review] } = await tx.execute<Review>(sql`SELECT * FROM student_merge_reviews WHERE id=${id} FOR UPDATE`);
  if (!review || review.plan_hash !== expectedHash) return fail("MERGE_REQUEST_NOT_FOUND", 404);
  if (action === "approve") {
    if (review.requested_by === actorId) fail("MERGE_DIFFERENT_REVIEWER_REQUIRED", 403);
    if (review.state === "applied") return { state: review.state };
    if (review.state !== "pending" || Date.parse(review.expires_at) <= Date.now()) fail("MERGE_REQUEST_EXPIRED");
    const maker = await tx.execute(sql`select id from users where id=${review.requested_by}
      and role='super_admin' and is_active and deleted_at is null
      and (permission_overrides is null or jsonb_typeof(permission_overrides)='object')
      and coalesce(permission_overrides->'students.view','true'::jsonb)='true'::jsonb
      and coalesce(permission_overrides->'students.edit','true'::jsonb)='true'::jsonb
      and coalesce(permission_overrides->'students.delete','true'::jsonb)='true'::jsonb
      for share`);
    if (maker.rows.length!==1) return fail("MERGE_REQUESTER_CHANGED",403);
    const plan = await readPlan(tx, review.source_id, review.target_id, true);
    if (hash(plan) !== review.plan_hash) fail("MERGE_PREVIEW_STALE");
    await moveLinks(tx, plan.links, plan.sourceId, plan.targetId);
    await tx.execute(sql`UPDATE students SET deleted_at=now(),updated_at=now() WHERE id=${plan.sourceId} AND deleted_at IS NULL`);
    const { fingerprints } = await loadPeople(tx, plan.sourceId, plan.targetId, true);
    const applied = { ...plan, fingerprints, links: await readLinks(tx, plan.targetId, true, plan.links) };
    await tx.execute(sql`UPDATE student_merge_reviews SET state='applied',approved_by=${actorId},applied_at=now(),applied_links=${JSON.stringify(applied)}::jsonb WHERE id=${id}`);
    await mergeAudit(tx, actorId, plan.sourceId, plan.targetId, id, "student_merge_applied");
    return { state: "applied" };
  }
  if (review.state === "reverted") return { state: review.state };
  const applied = review.applied_links;
  if (review.state !== "applied" || !applied) return fail("MERGE_RESTORE_UNAVAILABLE");
  const { source, target, fingerprints } = await loadPeople(tx, review.source_id, review.target_id, true);
  const links = await readLinks(tx, review.target_id, true, applied.links);
  if (!source.deleted_at || target.deleted_at || hash({ ...applied, fingerprints, links }) !== hash(applied)
    || (await readLinks(tx, review.source_id, true)).length > 0) fail("MERGE_RESTORE_CHANGED");
  await moveLinks(tx, applied.links, review.target_id, review.source_id);
  await tx.execute(sql`UPDATE students SET deleted_at=NULL,updated_at=now() WHERE id=${review.source_id}`);
  await tx.execute(sql`UPDATE student_merge_reviews SET state='reverted',reverted_by=${actorId},reverted_at=now() WHERE id=${id}`);
  await mergeAudit(tx, actorId, review.source_id, review.target_id, id, "student_merge_reverted");
  return { state: "reverted" };
}

export async function listStudentMergeReviews(tx: Tx) {
  const { rows } = await tx.execute<Review>(sql`
    SELECT id,source_id,target_id,requested_by,approved_by,state,plan_hash,plan,expires_at,created_at
    FROM student_merge_reviews
    WHERE state<>'pending' OR expires_at>now() ORDER BY created_at DESC LIMIT 24`);
  return rows.map(row => ({ id: row.id, sourceId: row.source_id, targetId: row.target_id, requestedBy: row.requested_by,
    approvedBy: row.approved_by, state: row.state, planHash: row.plan_hash, expiresAt: row.expires_at,
    moves: row.plan.links.map(item => ({ relation: item.relation, count: item.rows.length })) }));
}
