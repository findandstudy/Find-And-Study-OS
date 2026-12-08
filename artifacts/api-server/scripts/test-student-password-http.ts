import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import bcrypt from "bcryptjs";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");

test("admin password reset rejects weak input, updates a synthetic student and ends the old session", async () => {
  const { pool } = await import("@workspace/db");
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api";
  const priorPassword = "TestBefore1-" + randomUUID();
  const nextPassword = "TestAfter2-" + randomUUID();
  try {
    async function account(role: string) {
      const email = randomUUID() + "@example.invalid";
      const { rows: [user] } = await pool.query<{ id: number }>(
        "INSERT INTO users (email, role, first_name, last_name, is_active, email_verified, password_hash) VALUES ($1, $2, 'Test', 'Password', true, true, $3) RETURNING id",
        [email, role, await bcrypt.hash(priorPassword, 10)],
      );
      const csrf = randomUUID();
      const sid = await createSession({
        user: { id: user.id, role, email, firstName: "Test", lastName: "Password", replitId: "test-" + user.id, language: "en", phone: null, profileImageUrl: null },
        access_token: "local-synthetic",
      }, user.id);
      return { ...user, email, headers: { "content-type": "application/json", cookie: `sid=${sid}; csrf_token=${csrf}`, "x-csrf-token": csrf } };
    }
    const admin = await account("super_admin");
    const student = await account("student");
    const { rows: [record] } = await pool.query<{ id: number }>(
      "INSERT INTO students (first_name, last_name, email, user_id) VALUES ('Test', 'Password', $1, $2) RETURNING id", [student.email, student.id],
    );
    const session = () => fetch(root + "/auth/me", { headers: student.headers });
    const reset = (password: unknown, headers = admin.headers) => fetch(root + `/students/${record.id}/set-password`, {
      method: "POST", headers, body: JSON.stringify({ password }),
    });
    const auditCount = async () => (await pool.query<{ count: number }>(
      "SELECT count(*)::int FROM audit_logs WHERE user_id=$1 AND action='set_password' AND resource='student' AND resource_id=$2",
      [admin.id, record.id],
    )).rows[0].count;

    assert.equal((await session()).status, 200);
    assert.equal((await reset(nextPassword, student.headers)).status, 403);
    for (const invalid of ["Abc123", "abcd1234", "PasswordOnly", 12345678]) {
      assert.equal((await reset(invalid)).status, 400);
    }
    assert.equal((await session()).status, 200);
    assert.equal(await auditCount(), 0);
    assert.equal((await reset(nextPassword)).status, 200);
    assert.equal((await session()).status, 401);
    assert.equal(await auditCount(), 1);
    const { rows: [stored] } = await pool.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id=$1", [student.id]);
    assert.ok(await bcrypt.compare(nextPassword, stored.password_hash));
    assert.equal(await bcrypt.compare(priorPassword, stored.password_hash), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await pool.end();
  }
});
