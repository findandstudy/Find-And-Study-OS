import test, { mock, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
process.env.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/fasos_apply_local";
process.env.NODE_ENV = "test"; process.env.ALLOW_LIVE_INTEGRATIONS = "false"; process.env.EMAIL_DELIVERY_DISABLED = "true";
mock.method(net.Socket.prototype, "connect", () => { throw Error("NETWORK_FORBIDDEN"); });
const { db, pool, notificationRulesTable } = await import("@workspace/db");
mock.method(pool, "query", () => { throw Error("DATABASE_FORBIDDEN"); });
mock.method(pool, "connect", () => { throw Error("DATABASE_FORBIDDEN"); });
let active = true, channels = ["email"];
mock.method(db, "select", () => ({ from: (table: unknown) => ({ where: async () => table === notificationRulesTable && active
  ? [{ id: 1, event: "contract.verification_code", isActive: true, channels, recipientType: "specific", recipientRoles: [] }] : [] }) }) as any);
const { dispatchNotification } = await import("../src/lib/notificationDispatcher");
const context = { event: "contract.verification_code", title: "TEST", body: "TEST", recipientUserIds: [], externalEmail: "test@example.invalid",
  externalEmailFallback: async () => ({ subject: "TEST", html: "TEST", text: "TEST" }) };
after(async () => { mock.restoreAll(); await pool.end(); });
test("inactive rules and disabled email channel do not claim external acceptance", async () => {
  let calls = 0;
  active = false;
  assert.equal(await dispatchNotification(context, { sendExternal: async () => { calls++; return true; } }), undefined);
  active = true; channels = ["in_app"];
  assert.equal(await dispatchNotification(context, { sendExternal: async () => { calls++; return true; } }), undefined);
  assert.equal(calls, 0); channels = ["email"];
});
test("transactional caller waits for SMTP outcome instead of a fire-and-forget success", async () => {
  let settle!: (value: boolean) => void, completed = false;
  const pending = dispatchNotification(context, { sendExternal: () => new Promise(resolve => { settle = resolve; }) }).then(result => { completed = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(completed, false);settle(false);
  assert.deepEqual(await pending, { externalEmailAccepted: false });
  assert.deepEqual(await dispatchNotification(context, { sendExternal: async () => true }), { externalEmailAccepted: true });
});
test("transport errors cannot become external acceptance", async () => {
  assert.deepEqual(await dispatchNotification(context, { sendExternal: async () => { throw Error("SYNTHETIC_FAILURE"); } }), { externalEmailAccepted: false });
});
