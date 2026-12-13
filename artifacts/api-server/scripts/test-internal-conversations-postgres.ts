import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { once } from "node:events";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
for (const [key, value] of Object.entries({ ALLOW_LIVE_INTEGRATIONS: "false", EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false" })) {
  assert.equal(process.env[key], value);
}

const { db, pool, usersTable, studentsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() AS db, current_user AS role, inet_server_port() AS port")).rows[0], {
  db: "fasos_apply_local", role: "fas_migrator", port: 5433,
});
const { default: routes } = await import("../src/routes/messages");

const [staff, student, agent, stranger] = await db.insert(usersTable)
  .values(["staff", "student", "agent", "staff"].map(role => ({
    role, firstName: "Internal", lastName: "Synthetic", email: randomUUID() + "@example.invalid",
    isActive: true, emailVerified: true,
  }))).returning();
await db.insert(studentsTable).values({ firstName: "Synthetic", lastName: "Example", userId: student.id, season: "2026" });

let caller = staff;
const app = express();
app.use((req, _res, next) => { Object.assign(req, { user: caller }); next(); });
app.use("/api", routes);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const origin = "http://127.0.0.1:" + address.port;

// Instrument actual DB calls in the isolated route process, excluding session lookup.
const original = pool.query;
let calls = 0;
pool.query = (function (this: typeof pool, ...args: unknown[]) {
  calls++;
  return Reflect.apply(original, this, args);
}) as typeof original;

async function get(actor: typeof staff, path: string, status = 200) {
  caller = actor;
  calls = 0;
  const res = await fetch(origin + "/api/" + path);
  assert.equal(res.status, status, path);
  if (status === 200) assert.equal(res.headers.get("cache-control"), "private, no-store");
  return res.json();
}
const people = [staff.id, student.id, agent.id];
const title = "Synthetic " + randomUUID();
const ids: number[] = [];
try {
  for (const size of [1, 10, 50, 60, 1000]) {
    const added = await pool.query(`INSERT INTO conversations (title, assigned_to_id, last_message_at)
      SELECT $1::text || n, CASE WHEN n % 2 = 1 THEN $2::int END, now() + n * interval '1 second'
      FROM generate_series($3::int,$4::int) n RETURNING id`, [title, staff.id, ids.length + 1, size]);
    const batch = added.rows.map(row => row.id);
    ids.push(...batch);
    await pool.query(`INSERT INTO conversation_participants (conversation_id, user_id)
      SELECT cid, uid FROM unnest($1::int[]) cid CROSS JOIN unnest($2::int[]) uid`, [batch, people]);
    await pool.query(`INSERT INTO messages (conversation_id, content, created_at)
      SELECT cid, 'Synthetic message', '2026-12-13T10:00:00Z' FROM unnest($1::int[]) cid`, [batch]);

    const queries = [];
    for (const [person, prefix] of [[staff, ""], [student, "student/"], [agent, "agent/"]] as const) {
      const path = prefix + "conversations";
      const result = await get(person, path);
      assert.ok(calls >= 1 && calls <= 6, `${path}: ${calls} queries`);
      queries.push(calls);
      assert.equal(result.data.length, prefix ? size : Math.min(size, 50));
      for (const row of result.data) {
        assert.equal(row.unreadCount, 1);
        assert.equal(row.participants.length, 3);
        if (prefix) assert.equal(row.lastMessage.conversationId, row.id);
      }
      const counts = await get(person, path + "?summary=unread");
      assert.equal(calls, 1);
      assert.deepEqual(counts, { total: size, mine: prefix ? 0 : Math.ceil(size / 2) });
    }
    console.log("PASS", size, "threads. Staff/student/agent list queries", queries.join("/"), "badge 1");
  }
  const summary = "conversations?summary=unread";
  assert.deepEqual(await get(stranger, summary), { total: 0, mine: 0 });
  assert.deepEqual(await get(stranger, "conversations"), { data: [] });
  await get(student, summary, 403);
  await get(staff, "student/" + summary, 403);
  await get(student, "agent/" + summary, 403);
  await pool.query("DELETE FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2", [ids[0], staff.id]);
  await pool.query("UPDATE conversations SET is_archived=true WHERE id=$1", [ids[1]]);
  await pool.query("UPDATE conversations SET channel='whatsapp' WHERE id=$1", [ids[2]]);
  await pool.query("UPDATE conversations SET title='Playwright Inbox synthetic' WHERE id=$1", [ids[3]]);
  await pool.query("UPDATE conversation_participants SET last_read_at='2030-01-01' WHERE conversation_id=$1 AND user_id=$2", [ids[4], staff.id]);
  await pool.query(`INSERT INTO messages (conversation_id, sender_id, content, created_at)
    VALUES ($1,NULL,'exact boundary','2030-01-01'), ($1,$2,'own','2030-01-02')`, [ids[4], staff.id]);
  assert.equal((await get(staff, summary)).total, 995);
  assert.equal((await get(staff, summary + "&archived=true")).total, 1);
  assert.equal((await get(staff, summary + "&showTests=true")).total, 996);
  assert.equal((await get(staff, summary + "&readState=unread")).total, 995);
  assert.equal((await get(staff, "conversations?readState=read")).data[0].id, ids[4]);
  assert.equal((await get(staff, "conversations?readState=unread")).data.length, 50);
  assert.equal((await get(staff, summary + "&audience=student")).total, 995);
  assert.equal((await get(staff, summary + "&search=absent")).total, 0);
  // Portal views have always included archived threads. External conversations stay out.
  for (const [person, prefix] of [[student, "student/"], [agent, "agent/"]] as const) {
    assert.equal((await get(person, prefix + summary)).total, 1001);
    const result = await get(person, prefix + "conversations");
    assert.equal(result.data.length, 999);
    assert.equal(result.data.find((row: {id: number}) => row.id === ids[4]).lastMessage.content, "own");
  }
  console.log("PASS membership, archive, role, filters, self, sender-less messages and exact read boundary");
} finally {
  pool.query = original;
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
}
