import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");

Object.assign(process.env, {
  CRM_CAMPAIGN_UAT_ENABLED: "true",
  APP_BASE_URL: "https://staging.findandstudy.com",
  RELEASE_ID: "staging-20261208T000000Z-000000000000",
  INBOX_STAFF_WORKFLOW_UAT_ENABLED: "true",
  INBOX_STAFF_URGENCY_ENABLED: "true",
  INBOX_STAFF_URGENCY_SINCE: new Date(Date.now() - 86_400_000).toISOString(),
  INBOX_STAFF_DIGEST_ENABLED: "true",
  INBOX_STAFF_DIGEST_DELIVERY_ENABLED: "false",
  INBOX_STAFF_SOURCE_ICONS_ENABLED: "true",
  STUDENT_MERGE_REVIEW_ENABLED: "true",
});

const { pool, db, rolesTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() AS db,current_user AS role")).rows[0],
  { db: "fasos_apply_local", role: "fas_migrator" });
const { dueStaffDigestDay, readStaffInboxDigest, runStaffInboxDigestTick } = await import("../src/lib/inbox/staffInboxDigest");
const { readStaffUrgencyResult } = await import("../src/lib/inbox/staffInboxAssist");
const { dismissStaffInboxUrgency, runStaffInboxUrgencyTick } = await import("../src/lib/inbox/staffInboxUrgency");
const { readStaffInboxSourceBadges } = await import("../src/lib/inbox/staffInboxSource");

test("last shift, off-day fallback, overnight shift and send window", () => {
  const schedules = [
    { weekday: 2, start_minutes: 540, end_minutes: 780 },
    { weekday: 2, start_minutes: 840, end_minutes: 1080 },
    { weekday: 3, start_minutes: 1320, end_minutes: 330 },
  ];
  const due = (stamp: string) => dueStaffDigestDay(new Date(stamp), "Europe/Istanbul", schedules);
  assert.equal(due("2026-12-08T10:15:00Z"), null);
  assert.equal(due("2026-12-08T15:15:00Z"), "2026-12-08");
  assert.equal(due("2026-12-08T16:30:00Z"), null);
  assert.equal(due("2026-12-10T02:40:00Z"), "2026-12-09");
  const weekday = [{ weekday: 2, start_minutes: 540, end_minutes: 1080 }];
  assert.equal(dueStaffDigestDay(new Date("2026-12-12T15:05:00Z"), "Europe/Istanbul", weekday), "2026-12-12");
});

test("urgency records one classification, keeps normal quiet and dismisses only the current inbound", async () => {
  assert.deepEqual(readStaffUrgencyResult('{"category":"complaint","level":"attention"}'), { category: "complaint", priority: 1 });
  assert.deepEqual(readStaffUrgencyResult('{"category":"normal","level":"urgent"}'), { category: null, priority: 0 });
  assert.throws(() => readStaffUrgencyResult('{"category":"payment","level":"urgent","unapproved":"extra"}'));
  const { rows: [staff] } = await pool.query("INSERT INTO users(email,first_name,last_name,role) VALUES('inbox-workflow-reviewer@example.invalid','TEST','Inbox Reviewer','admin') RETURNING id");
  const { rows: [contact] } = await pool.query("INSERT INTO external_contacts(channel,external_id,email) VALUES('web_chat','staff-inbox-uat-urgency-test','staff-inbox-uat@example.invalid') RETURNING id");
  const { rows: [conversation] } = await pool.query("INSERT INTO conversations(channel,external_contact_id) VALUES('web_chat',$1) RETURNING id", [contact.id]);
  const { rows: [message] } = await pool.query(`INSERT INTO messages(channel,conversation_id,direction,content,external_message_id)
    VALUES ('web_chat',$1,'inbound','Synthetic visa deadline','staff-inbox-uat-urgency-visa') RETURNING id`, [conversation.id]);
  await Promise.all([runStaffInboxUrgencyTick(),runStaffInboxUrgencyTick()]);
  assert.deepEqual((await pool.query("SELECT outcome,category,priority FROM inbox_staff_urgency_reviews WHERE message_id=$1", [message.id])).rows,
    [{ outcome: "classified", category: "visa_deadline", priority: 2 }]);
  assert.ok(await dismissStaffInboxUrgency(conversation.id,message.id,staff.id));
  await runStaffInboxUrgencyTick();
  assert.equal((await pool.query("SELECT dismissed_by FROM inbox_staff_urgency_reviews WHERE message_id=$1",[message.id])).rows[0].dismissed_by, staff.id);
  const { rows: [newer] } = await pool.query(`INSERT INTO messages(channel,conversation_id,direction,content,created_at)
    VALUES ('web_chat',$1,'inbound','Synthetic neutral acknowledgement',now()+interval '1 second') RETURNING id`, [conversation.id]);
  assert.equal(await dismissStaffInboxUrgency(conversation.id,message.id,staff.id),false);
  await runStaffInboxUrgencyTick();
  assert.deepEqual((await pool.query("SELECT category,priority FROM inbox_staff_urgency_reviews WHERE message_id=$1",[newer.id])).rows,
    [{ category: null, priority: 0 }]);
});

test("schedule creates one synthetic digest, with scoped counts and no email queue row", async () => {
  const { rows: [staff] } = await pool.query(`INSERT INTO users(email,first_name,last_name,role,timezone,email_verified,is_active)
    VALUES('staff-inbox-digest-uat@example.invalid','TEST','Digest Staff','staff','Europe/Istanbul',true,true) RETURNING id`);
  await pool.query("INSERT INTO staff_work_schedules(user_id,weekday,start_minutes,end_minutes) VALUES($1,2,540,1080)", [staff.id]);
  await pool.query("INSERT INTO follow_ups(title,scheduled_at,assigned_to_id) VALUES('TEST Follow-up','2026-12-08 12:30:00+03',$1)", [staff.id]);
  const start = new Date("2026-12-08T15:05:00Z");
  await Promise.all([runStaffInboxDigestTick(start),runStaffInboxDigestTick(start)]);
  const digest = await readStaffInboxDigest(staff.id);
  assert.equal(digest?.people.length, 1);
  assert.equal(digest?.shiftEndMinutes, 1080);
  assert.deepEqual(digest?.lastRun, { local_day: "2026-12-08", status: "simulated" });
  const { rows } = await pool.query<{ status: string; summary: { totals: { tasks: number } } }>(
    "SELECT status,summary FROM inbox_staff_digest_runs WHERE user_id=$1",[staff.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].summary.totals.tasks, 1);
  assert.equal((await pool.query("SELECT 1 FROM email_queue WHERE to_email='staff-inbox-digest-uat@example.invalid'")).rowCount,0);
});

test("source icon uses known first-party artwork or a generic local icon", async () => {
  const { rows } = await pool.query(`INSERT INTO leads(first_name,last_name,source_page_url)
    VALUES('TEST','First-party','https://staging.findandstudy.com/admissions?secret=query'),
      ('TEST','External source','https://external.example.invalid/landing?secret=query') RETURNING id`);
  const icons = await readStaffInboxSourceBadges(rows.map(row => row.id));
  assert.deepEqual(icons.get(rows[0].id)?.badge,{ domain:"staging.findandstudy.com",form:null,branded:true });
  assert.deepEqual(icons.get(rows[1].id)?.badge,{ domain:"external.example.invalid",form:null,branded:false });
});

test("preview, independent approval, complete link preservation and undo through HTTP", async () => {
  await db.insert(rolesTable).values({ name: "super_admin", displayName: "TEST", permissions: ["students.view","students.edit","students.delete"] }).onConflictDoNothing();
  const owner = async (role: string) => (await pool.query(`INSERT INTO users(email,role,first_name,last_name,is_active)
    VALUES($1,$2,'TEST','Merge Reviewer',true) RETURNING *`, [randomUUID() + "@example.invalid",role])).rows[0];
  const maker=await owner("super_admin"), checker=await owner("super_admin"), staff=await owner("staff");
  async function pair(name: string) {
    const email = "inbox-merge-uat-" + name + "@example.invalid";
    return (await pool.query(`INSERT INTO students(first_name,last_name,email)
      VALUES('Staff Inbox Merge UAT',$1,$2),('Staff Inbox Merge UAT',$1,$2) RETURNING id`,[name,email])).rows;
  }
  const [source,target] = await pair("postgres");
  const [otherSource,otherTarget] = await pair("stale");
  await pool.query("INSERT INTO applications(student_id,stage,program_name) VALUES($1,'inquiry','TEST A'),($1,'inquiry','TEST B'),($2,'inquiry','TEST C')",[source.id,target.id]);
  await pool.query("INSERT INTO documents(student_id,name,type,status) VALUES($1,'TEST file','other','pending')",[source.id]);
  await pool.query("INSERT INTO external_contacts(channel,external_id,student_id) VALUES('web_chat','merge-workflow-test',$1)",[source.id]);
  await pool.query("INSERT INTO follow_ups(student_id,title,scheduled_at) VALUES($1,'TEST Follow-up',now())",[source.id]);
  await pool.query("INSERT INTO notes(resource_type,resource_id,content,author_id) VALUES('student',$1,'TEST Note',$2)",[source.id,maker.id]);

  const { default: express } = await import("express");
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const web=express();
  web.use(app);
  const server=web.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const root = "/api/admin/data-quality/student-merge";
  async function auth(user: { id:number; role:string; email:string }) {
    const csrf = randomUUID();
    const sid = await createSession({ access_token:"synthetic",user:{ id:user.id,role:user.role,email:user.email,
      firstName:"TEST",lastName:"Reviewer",replitId:"test-"+user.id,language:"en",phone:null,profileImageUrl:null } },user.id);
    return { id:user.id, headers:{ "content-type":"application/json", cookie:`sid=${sid}; csrf_token=${csrf}`,"x-csrf-token":csrf } };
  }
  try {
    const [a,b,c]=await Promise.all([auth(maker),auth(checker),auth(staff)]);
    const post = async (route: string, actor: typeof a, body: object) => {
      const res=await fetch(origin+root+route,{ method:"POST",headers:actor.headers,
        body:JSON.stringify({ ...body,expectedActorId:actor.id }) });
      return { status:res.status,body:await res.json() as any };
    };
    const preview = await post("/preview",a,{sourceId:source.id,targetId:target.id});
    assert.equal(preview.status,200,JSON.stringify(preview.body));
    const planHash=preview.body.review.planHash;
    assert.deepEqual(preview.body.review.moves.map((row:{relation:string;count:number})=>[row.relation,row.count]),
      [["applications",2],["documents",1],["external_contacts",1],["follow_ups",1],["notes",1]]);
    const request = await post("/reviews",a,{sourceId:source.id,targetId:target.id,planHash});
    assert.equal(request.status,200,JSON.stringify(request.body));
    const route = "/reviews/" + request.body.id;
    assert.equal((await post(route+"/approve",c,{planHash,confirm:true})).status,403);
    assert.equal((await post(route+"/approve",a,{planHash,confirm:true})).status,403);
    assert.equal((await post(route+"/approve",b,{planHash,confirm:true})).body.state,"applied");
    assert.equal((await pool.query("SELECT 1 FROM students WHERE id=$1 AND deleted_at IS NOT NULL",[source.id])).rowCount,1);
    assert.equal((await pool.query("SELECT 1 FROM applications WHERE student_id=$1",[target.id])).rowCount,3);
    assert.equal((await pool.query("SELECT 1 FROM notes WHERE resource_type='student' AND resource_id=$1",[target.id])).rowCount,1);
    assert.equal((await post(route+"/approve",b,{planHash,confirm:true})).body.state,"applied");
    assert.equal((await post(route+"/revert",b,{planHash,confirm:true})).body.state,"reverted");
    assert.equal((await pool.query("SELECT 1 FROM students WHERE id=$1 AND deleted_at IS NULL",[source.id])).rowCount,1);
    assert.equal((await pool.query("SELECT 1 FROM applications WHERE student_id=$1",[source.id])).rowCount,2);
    assert.equal((await pool.query("SELECT 1 FROM notes WHERE resource_type='student' AND resource_id=$1",[source.id])).rowCount,1);
    const fresh = (await post("/preview",a,{sourceId:otherSource.id,targetId:otherTarget.id})).body.review.planHash;
    const pending = (await post("/reviews",a,{sourceId:otherSource.id,targetId:otherTarget.id,planHash:fresh})).body.id;
    await pool.query("UPDATE students SET last_name='changed after review' WHERE id=$1",[otherSource.id]);
    assert.equal((await post("/reviews/"+pending+"/approve",b,{planHash:fresh,confirm:true})).status,409);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

after(async () => {
  for (const path of ["../src/lib/feedBus","../src/lib/notificationBus","../src/lib/publicCatalogInvalidationBus","../src/lib/inbox/eventBus"]) {
    const module = await import(path);
    for (const item of Object.values(module) as any[]) if (item && typeof item.shutdown === "function") await item.shutdown();
  }
  await pool.end();
});
