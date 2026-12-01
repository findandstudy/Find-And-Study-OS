import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db, pool } from "@workspace/db";
import {
  scopedNotificationRecipients,
  visibleNotifications,
} from "../src/lib/notifications/notificationScope";
import { recordApplicationNotice } from "../src/lib/notifications/applicationNotice";
import {
  notificationPreferenceAllows,
  notificationActionUrl,
  validNotificationRuleFields,
} from "@workspace/api-zod";
import { dispatchNotification } from "../src/lib/notificationDispatcher";
import router from "../src/routes/notifications";
import express from "express";
import type { Server } from "node:http";
import { notificationBus } from "../src/lib/notificationBus";
import { sql } from "drizzle-orm";

// Disposable synthetic database only. This test creates its fixture, never
// connects to staging and never obtains real credentials or student data.
const target = new URL(process.env.DATABASE_URL!);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.port, "5441");
assert.equal(target.pathname, "/fasos_notification_test");
assert.equal(target.username, "notification_test_owner");
let server: Server, origin: string;
before(async () => {
  const identity = (
    await pool.query(
      "SELECT current_database() AS db,current_user AS owner,inet_server_port() AS port",
    )
  ).rows[0];
  assert.equal(identity.db, "fasos_notification_test");
  assert.equal(identity.owner, "notification_test_owner");
  assert.equal(
    identity.port,
    process.env.CI === "true" && process.env.NOTIFICATION_TEST_CONTAINER === "1"
      ? 5432
      : 5441,
  );
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  await pool.query(`CREATE TABLE users(id integer PRIMARY KEY,role text,branch_id integer,managing_agent_id integer,notification_preferences jsonb DEFAULT '{}',is_active boolean DEFAULT true,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
 CREATE TABLE students(id integer PRIMARY KEY,user_id integer,branch_id integer,assigned_to_id integer,agent_id integer,deleted_at timestamptz);
 CREATE TABLE applications(id integer PRIMARY KEY,student_id integer,branch_id integer,assigned_to_id integer,agent_id integer,deleted_at timestamptz);
 CREATE TABLE leads(id integer PRIMARY KEY,branch_id integer,assigned_to_id integer,agent_id integer,deleted_at timestamptz);
 CREATE TABLE agents(id integer PRIMARY KEY,parent_agent_id integer,user_id integer,status text DEFAULT 'active',deleted_at timestamptz);
 CREATE TABLE notification_rules(id serial PRIMARY KEY,event text UNIQUE,name text,description text,category text DEFAULT 'general',channels jsonb DEFAULT '["in_app"]',recipient_type text DEFAULT 'specific',recipient_roles jsonb DEFAULT '[]',is_active boolean DEFAULT true,template jsonb DEFAULT '{}',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
 CREATE TABLE notifications(id serial PRIMARY KEY,user_id integer,type text,title text,body text,icon text,action_url text,data jsonb DEFAULT '{}',is_read boolean DEFAULT false,read_at timestamptz,channel text DEFAULT 'in_app',created_at timestamptz DEFAULT now());
 CREATE TABLE audit_logs(id serial PRIMARY KEY,user_id integer,action text,resource text,resource_id integer,changes text,ip_address text,created_at timestamptz DEFAULT now());
 CREATE TABLE conversations(id integer PRIMARY KEY,channel text);CREATE TABLE conversation_participants(conversation_id integer,user_id integer);
 CREATE TABLE sessions(sid varchar PRIMARY KEY,sess jsonb NOT NULL,expire timestamp NOT NULL,user_id integer);
 INSERT INTO users(id,role,branch_id,managing_agent_id) VALUES(1,'super_admin',null,null),(2,'admin',10,null),(3,'admin',20,null),(4,'student',10,null),(5,'student',20,null),(6,'agent',10,null),(7,'agent',20,null),(8,'agent_staff',10,100),(9,'student',10,null);
 UPDATE users SET is_active=false WHERE id=9;
 INSERT INTO agents(id,user_id) VALUES(100,6),(200,7);
 INSERT INTO students VALUES(10,4,10,2,100,null),(20,5,20,3,200,null);
 INSERT INTO applications VALUES(10,10,10,2,100,null),(20,20,20,3,200,null);
 INSERT INTO notification_rules(event,name,recipient_type,recipient_roles) VALUES('document.requested','TEST','specific','[]'),('visa.report_ready','TEST','specific','[]'),('system.broadcast','TEST','all','[]');
 INSERT INTO conversations VALUES(1,'internal');INSERT INTO conversation_participants VALUES(1,4);`);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 4, role: "student", isActive: true } as any;
    req.cookies = { sid: req.headers["x-test-session"] };
    next();
  });
  app.use("/api", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  origin = "http://127.0.0.1:" + (server.address() as any).port;
});
after(async () => {
  await notificationBus.shutdown();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await pool.end();
});

test("an open SSE stream closes after its session is revoked", async () => {
  const sid = "synthetic-notification-stream";
  await pool.query(
    "INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour',4)",
    [sid, JSON.stringify({ user: { id: 4 }, issued_at: Date.now() })],
  );
  const response = await fetch(origin + "/api/notifications/events", {
    headers: { "x-test-session": sid },
    signal: AbortSignal.timeout(4000),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  await reader.read();
  await pool.query("SELECT pg_sleep(0.1)");
  await pool.query("DELETE FROM sessions WHERE sid=$1", [sid]);
  await pool.query("SELECT pg_notify('notification_events',$1)", [
    JSON.stringify({
      userId: 4,
      notificationId: 1,
      type: "document.requested",
      title: "TEST",
    }),
  ]);
  let ended = false;
  for (let n = 0; n < 4; n++) {
    const value = await reader.read();
    if (value.done) {
      ended = true;
      break;
    }
  }
  assert.equal(ended, true);
});
test("current record ownership, branches, agency and inactive recipients", async () => {
  const row = { event: "document.requested", data: { applicationId: 10 } };
  assert.deepEqual(
    (await scopedNotificationRecipients(row, [1, 2, 3, 4, 5, 6, 7, 8, 9])).map(
      (u) => u.id,
    ),
    [1, 2, 4, 6, 8],
  );
  await pool.query("UPDATE students SET user_id=5 WHERE id=10");
  assert.equal((await visibleNotifications(4, [row])).length, 0);
  await pool.query("UPDATE students SET user_id=4 WHERE id=10");
  await pool.query("UPDATE agents SET status='inactive' WHERE id=100");
  assert.equal((await visibleNotifications(6, [row])).length, 0);
  await pool.query("UPDATE agents SET status='active' WHERE id=100");
});

test("detached agency loses existing notice visibility and new workflow notices without removing student receipts", async () => {
  const row={event:"visa.report_ready",data:{applicationId:10}};
  const initial=await scopedNotificationRecipients(row,[4,6]);
  assert.deepEqual(initial.map(x=>x.id),[4,6]);
  await pool.query("UPDATE students SET agent_id=NULL WHERE id=10");
  try {
    assert.deepEqual((await scopedNotificationRecipients(row,[4,6])).map(x=>x.id),[4]);
    const rollback = new Error("TEST isolated notice rollback");
    await assert.rejects(db.transaction(async tx=>{
      await recordApplicationNotice(tx,{
        applicationId:10,actorId:1,event:"visa.report_ready",key:"TEST-detached-agency",title:"TEST",body:"TEST",
      });
      const {rows}=await tx.execute(sql`SELECT user_id FROM notifications WHERE data->>'eventKey'='TEST-detached-agency' ORDER BY user_id`);
      assert.ok(rows.some(x=>x.user_id===4));
      assert.ok(rows.every(x=>x.user_id!==6));
      throw rollback;
    }), error=>error===rollback);
  } finally { await pool.query("UPDATE students SET agent_id=100 WHERE id=10"); }
});
test("empty explicit recipients never expand into all users", async () => {
  await dispatchNotification({
    event: "system.broadcast",
    title: "TEST",
    body: "TEST",
    recipientUserIds: [],
  });
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM notifications WHERE type='system.broadcast'",
      )
    ).rows[0].n,
    0,
  );
});
test("transaction rollback suppresses notices and audit receipts", async () => {
  await assert.rejects(
    db.transaction(async (tx) => {
      await recordApplicationNotice(tx, {
        applicationId: 10,
        actorId: 2,
        event: "document.requested",
        key: "rollback",
        title: "TEST",
        body: "TEST",
      });
      throw Error("rollback");
    }),
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM notifications")).rows[0]
      .n,
    0,
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM audit_logs")).rows[0].n,
    0,
  );
});
test("same-key concurrent notices are idempotent and role-correct", async () => {
  const input = {
    applicationId: 10,
    actorId: 2,
    event: "document.requested",
    key: "committed",
    title: "TEST",
    body: "TEST",
  };
  await Promise.all([
    db.transaction((tx) => recordApplicationNotice(tx, input)),
    db.transaction((tx) => recordApplicationNotice(tx, input)),
  ]);
  const rows = (
    await pool.query(
      "SELECT user_id,action_url FROM notifications ORDER BY user_id",
    )
  ).rows;
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((r) => r.user_id),
    [4, 6],
  );
  assert.equal(rows[0].action_url, "/student/applications?applicationId=10");
  assert.equal(rows[1].action_url, "/agent/applications/10");
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM audit_logs")).rows[0].n,
    2,
  );
});
test("document preference and channel suppression do not create records", async () => {
  await pool.query(
    `UPDATE users SET notification_preferences='{"documentAlerts":false}' WHERE id=4`,
  );
  await db.transaction((tx) =>
    recordApplicationNotice(tx, {
      applicationId: 10,
      actorId: 2,
      event: "document.requested",
      key: "pref",
      title: "TEST",
      body: "TEST",
    }),
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM notifications WHERE user_id=4",
      )
    ).rows[0].n,
    1,
  );
  await pool.query(`UPDATE users SET notification_preferences='{}' WHERE id=4`);
});
test("partial preferences preserve absent external consent; reject unknown fields", async () => {
  const call = (preferences: unknown) =>
    fetch(origin + "/api/notification-preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferences }),
    });
  assert.equal((await call({ popup: false })).status, 200);
  const p = (
    await pool.query("SELECT notification_preferences FROM users WHERE id=4")
  ).rows[0].notification_preferences;
  assert.deepEqual(p, { popup: false });
  assert.equal((await call({ evil: true })).status, 400);
});
test("pagination, current-ownership hiding and read endpoint confidentiality", async () => {
  await pool.query(
    "INSERT INTO notifications(user_id,type,title,data) SELECT 4,'document.requested','TEST',jsonb_build_object('applicationId',10) FROM generate_series(1,23)",
  );
  const first = (await (
    await fetch(origin + "/api/notifications?limit=20")
  ).json()) as any;
  assert.equal(first.data.length, 20);
  assert.ok(first.nextCursor);
  const second = (await (
    await fetch(
      origin + "/api/notifications?limit=20&cursor=" + first.nextCursor,
    )
  ).json()) as any;
  assert.equal(second.data.length, 4);
  assert.equal(
    new Set([...first.data, ...second.data].map((r) => r.id)).size,
    24,
  );
  const id = first.data[0].id;
  await pool.query("UPDATE students SET user_id=5 WHERE id=10");
  assert.equal(
    (
      await fetch(origin + "/api/notifications/" + id + "/read", {
        method: "PATCH",
      })
    ).status,
    404,
  );
  assert.equal(
    ((await (await fetch(origin + "/api/notifications")).json()) as any).data
      .length,
    0,
  );
  await pool.query("UPDATE students SET user_id=4 WHERE id=10");
});
test("removed conversation participants cannot read prior message notices", async () => {
  const row = { type: "message.new", data: { conversationId: 1 } };
  assert.equal((await visibleNotifications(4, [row])).length, 1);
  await pool.query("DELETE FROM conversation_participants WHERE user_id=4");
  assert.equal((await visibleNotifications(4, [row])).length, 0);
});
test("delivery history resolves readable titles only from the recipient's own records",async()=>{
 const history=await (await fetch(origin+"/api/notifications/delivery-history")).json() as any;
 assert.ok(history.data.length);assert.ok(history.data.every((row:any)=>row.title==="TEST"));
 assert.ok(history.data.every((row:any)=>row.channel==="in_app"&&row.status==="recorded"));
});
test("unsafe links and unsupported rule channels fail closed", () => {
  for (const url of ["https://evil.test", "//evil.test", "/\\evil.test"])
    assert.equal(notificationActionUrl(url, "student"), null);
  assert.equal(
    validNotificationRuleFields({ channels: ["sms"] }, "lead.created"),
    false,
  );
  assert.equal(
    validNotificationRuleFields({ channels: ["email"] }, "visa.report_ready"),
    false,
  );
  assert.equal(
    notificationPreferenceAllows("student.document_uploaded", {
      documentAlerts: false,
      applicationUpdates: true,
    }),
    false,
  );
});
