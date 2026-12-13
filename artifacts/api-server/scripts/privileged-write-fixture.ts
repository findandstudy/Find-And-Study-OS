import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

// Never give a fixture actor a session on a shared database.
export async function fixtureSession(actor?: { id: number; role: string } | "agent" | "staff" | "student") {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  const { db, pool, usersTable, sessionsTable } = await import("@workspace/db");
  assert.deepEqual((await pool.query("SELECT current_user AS role, current_database() AS name, inet_server_port() AS port")).rows[0],
    { name: "fasos_apply_local", role: "fas_migrator", port: 5433 });
  const existing = typeof actor === "object" ? actor : undefined;
  const owner = existing ?? (await db.insert(usersTable).values({
    email: `guard-${randomUUID()}@example.invalid`, role: typeof actor === "string" ? actor : "super_admin", isActive: true,
    ...(typeof actor === "string" ? { emailVerified: true } : {}),
  }).returning({ id: usersTable.id, role: usersTable.role }))[0];
  const user = { id: owner.id, role: owner.role, isActive: true };
  const sid = randomUUID();
  await db.insert(sessionsTable).values({
    sid, userId: user.id, expire: new Date(Date.now() + 300000), sess: { user, issued_at: Date.now() },
  });
  return {
    user, cookies: { sid },
    async close() {
      await db.delete(sessionsTable).where(eq(sessionsTable.sid, sid));
      if (!existing) await db.delete(usersTable).where(eq(usersTable.id, user.id));
    },
  };
}
