import assert from "node:assert/strict";
import { once } from "node:events";
import { pool } from "@workspace/db";

// Bind a real, in-process API to an ephemeral port. No external target override,
// startup jobs, delivery or long-lived database is permitted for these tests.
export async function disposableHttpApi() {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  assert.deepEqual((await pool.query("SELECT current_user AS role, current_database() AS name, inet_server_port() AS port")).rows[0],
    { name: "fasos_apply_local", role: "fas_migrator", port: 5433 });
  const { default: app } = await import("../src/app");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object" && address.address === "127.0.0.1");
  return "http://127.0.0.1:" + address.port;
}
