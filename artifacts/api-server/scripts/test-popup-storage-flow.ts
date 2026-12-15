import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";

const localDb = "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local";
const fixture = process.env.POPUP_QA_DIRECTORY;
assert.ok(fixture && process.env.DATABASE_URL === localDb && process.env.STORAGE_DRIVER === "local"
  && process.env.ALLOW_LIVE_INTEGRATIONS === "false", "A disposable loopback database and storage fixture are required");
assert.equal(resolve(process.env.STORAGE_LOCAL_DIR ?? ""), resolve(fixture, "storage"));

const { db, pool, agentsTable, usersTable, branchesTable, agentBranchesTable } = await import("@workspace/db");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("Application routes let the admin upload a popup image and the targeted agent read it", async () => {
  let shutdownFeed: (() => Promise<void>) | undefined;
  try {
    assert.equal(process.env.POPUP_DISPOSABLE_CONTAINER, "1");
    const identity = await pool.query("SELECT current_database() AS name, current_user AS role, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser");
    assert.deepEqual(identity.rows[0], {name:"fasos_apply_local",role:"fas_migrator",superuser:false});
    const { default: app } = await import("../src/app");
    const { feedBus } = await import("../src/lib/feedBus");
    shutdownFeed = () => feedBus.shutdown();
    const { createSession } = await import("../src/lib/replitAuth");
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const csrf = randomUUID();

      const [local, away] = await db.insert(branchesTable).values([
        { name: "Popup " + randomUUID() }, { name: "Popup " + randomUUID() },
      ]).returning();
      async function session(role: "admin" | "agent", branchId = local.id) {
        const [row] = await db.insert(usersTable).values({
          email: `${randomUUID()}@popup-qa.test`, role, firstName: "Popup", lastName: "QA",
          isActive: true, emailVerified: true, branchId,
        }).returning();
        let agencyId: number | undefined;
        if (role === "agent") {
          const [agency] = await db.insert(agentsTable).values({ userId: row.id, firstName: "Popup", lastName: "QA", status: "active", country: "Türkiye" }).returning();
          agencyId = agency.id;
          await db.insert(agentBranchesTable).values({agentId: agency.id, branchId});
        }
        const sid = await createSession({
          access_token: "popup-qa",
          user: {
            id: row.id, replitId: `local-${row.id}`, email: row.email, language: row.language || "en",
            firstName: row.firstName, lastName: row.lastName, role: row.role, avatarUrl: row.avatarUrl,
            isActive: row.isActive, emailVerified: row.emailVerified, branchId: row.branchId,
          },
        }, row.id);
        return { id: row.id, agencyId, cookie: `sid=${sid}; csrf_token=${csrf}` };
      }

      const admin = await session("admin");
      const agent = await session("agent");
      const otherAgent = await session("agent");
      const remote = await session("agent", away.id);
      const remoteAdmin = await session("admin", away.id);
      const reservePath = "/api/storage/uploads/request-url";
      const reserveBody = { prefix: "branding/popups", name: "test.png", size: png.length, contentType: "image/png" };
      const post = (url: string, cookie: string, body: unknown, withCsrf = true) => fetch(origin + url, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", ...(withCsrf ? { "x-csrf-token": csrf } : {}) },
        body: JSON.stringify(body),
      });

      assert.equal((await post(reservePath, admin.cookie, reserveBody, false)).status, 403);
      assert.equal((await post(reservePath, agent.cookie, reserveBody)).status, 403);
      assert.equal((await post(reservePath, admin.cookie, { ...reserveBody, size: 5 * 1024 * 1024 + 1 })).status, 413);
      const reserve = await post(reservePath, admin.cookie, reserveBody);
      assert.equal(reserve.status, 200, await reserve.clone().text());
      const { uploadURL, objectPath } = await reserve.json() as { uploadURL: string; objectPath: string };
      const put = (cookie: string, body: Uint8Array<ArrayBuffer>, withCsrf = true) => fetch(origin + uploadURL, {
        method: "PUT",
        headers: { cookie, "content-type": "image/png", ...(withCsrf ? { "x-csrf-token": csrf } : {}) },
        body,
      });
      assert.equal((await put(admin.cookie, Uint8Array.from(png), false)).status, 403);
      assert.equal((await put(agent.cookie, Uint8Array.from(png))).status, 403);
      assert.equal((await put(admin.cookie, new Uint8Array(png.length))).status, 415);
      const upload = await put(admin.cookie, Uint8Array.from(png));
      assert.equal(upload.status, 200, await upload.clone().text());
      assert.deepEqual(await upload.json(), { ok: true, replayed: false });
      const finalized = await post("/api/storage/uploads/finalize", admin.cookie, { objectPath });
      assert.equal(finalized.status, 200, await finalized.clone().text());

      const imageUrl = `/api/storage/objects${objectPath.slice("/objects".length)}`;
      const base = {title:"Notice", content:"Fixture", targetAudience:"specific_agents"};
      assert.equal((await post("/api/popups", admin.cookie, { ...base, targetAudience:"all_agents" })).status,403);
      assert.equal((await post("/api/popups", admin.cookie, { ...base, targetAgentIds:[agent.id, remote.id] })).status,403);
      const create = await post("/api/popups", admin.cookie, {
        title: "TEST — popup image", content: "Synthetic data", imageUrl,
        targetAudience: "specific_agents", targetAgentIds: [agent.id],
      });
      assert.equal(create.status, 201, await create.clone().text());
      const created = await create.json() as { id: number };
      const list = await fetch(origin + "/api/popups/active", { headers: { cookie: agent.cookie } });
      assert.equal(list.status, 200);
      const { data: agentPopups } = await list.json() as { data: { id: number; imageUrl: string }[] };
      assert.equal(agentPopups.find((p) => p.id === created.id)?.imageUrl, imageUrl);
      const otherList = await fetch(origin + "/api/popups/active", { headers: { cookie: otherAgent.cookie } });
      assert.equal(otherList.status, 200);
      const { data: otherPopups } = await otherList.json() as { data: { id: number }[] };
      assert.ok(otherPopups.every((p) => p.id !== created.id));
      const image = await fetch(origin + imageUrl, { headers: { cookie: agent.cookie } });
      assert.equal(image.status, 200);
      assert.equal(image.headers.get("content-type"), "image/png");
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
      assert.equal((await fetch(origin + imageUrl)).status, 401);
      const read = (path: string, cookie: string) => fetch(origin + path, { headers: { cookie } });
      assert.equal((await read(imageUrl, otherAgent.cookie)).status, 403);
      assert.equal((await read(imageUrl, remoteAdmin.cookie)).status, 403);
      assert.equal((await read("/api/popups/" + created.id, remoteAdmin.cookie)).status, 404);
      assert.equal((await read("/api/popups/" + created.id, admin.cookie)).status, 200);
      assert.ok(!("targetAgentIds" in agentPopups.find(p => p.id === created.id)!));
      const dismiss = "/api/popups/" + created.id + "/dismiss";
      assert.equal((await post(dismiss, otherAgent.cookie, {})).status, 404);
      assert.equal((await post(dismiss, agent.cookie, {})).status, 200);
      await pool.query("UPDATE agent_branches SET branch_id=$1 WHERE agent_id=$2", [away.id, agent.agencyId]);
      assert.equal((await read(imageUrl, agent.cookie)).status, 403);
      assert.equal((await post(dismiss, agent.cookie, {})).status, 404);
      assert.equal((await read("/api/popups/" + created.id, admin.cookie)).status, 404);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  } finally {
    await shutdownFeed?.();
    // The full app also holds the inbox LISTEN connection. Run this fixture
    // with node --test --test-force-exit so only the isolated test process owns it.
    if (!shutdownFeed) await pool.end();
  }
});
