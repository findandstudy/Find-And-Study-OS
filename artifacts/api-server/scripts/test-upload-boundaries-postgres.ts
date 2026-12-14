import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { fixtureSession } from "./privileged-write-fixture";

test("upload route binds issuer, session, size, immutable storage and retry to one grant", async () => {
  const actor = await fixtureSession();
  const other = await fixtureSession();
  const { pool } = await import("@workspace/db");
  const dir = await mkdtemp(join(tmpdir(), "staging-upload-"));
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = dir;
  const { default: storage } = await import("../src/routes/storage");
  const app = express();
  let current = actor;
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = current.user as typeof req.user;
    req.cookies = { ...current.cookies };
    next();
  });
  app.use("/api", storage);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const contentType = "application/pdf";
  const body = "%PDF-1.4\nsynthetic document\n%%EOF\n";
  async function issue() {
    const result = await fetch(origin + "/api/storage/uploads/request-url", {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
      body: JSON.stringify({ name: "file.pdf", size: body.length, contentType }),
    });
    assert.equal(result.status, 200, "grant issued");
    assert.equal(result.headers.get("cache-control"), "private, no-store");
    const { uploadURL, objectPath } = await result.json() as { uploadURL: string; objectPath: string };
    assert.match(uploadURL, /^\/api\/storage\/local-upload\/[a-zA-Z0-9_-]+$/);
    const key = Buffer.from(uploadURL.split("/").at(-1)!, "base64url").toString();
    assert.match(key, /^uploads\/[a-f0-9-]{36}$/);
    const path = join(dir, key);
    const put = async (data = body) => (await fetch(origin + uploadURL, {
      method: "PUT", headers: { "content-type": contentType }, body: data, redirect: "error",
    })).status;
    const state = async () => (await pool.query("SELECT status FROM object_upload_grants WHERE object_key=$1", [key])).rows[0]?.status;
    return { put, path, key, state, objectPath };
  }
  try {
    const first = await issue();
    current = other;
    assert.equal(await first.put(), 403, "different owner");
    current = actor;
    assert.equal(await first.put(body + "\n"), 409, "size mismatch");
    await assert.rejects(access(first.path), { code: "ENOENT" });
    assert.equal(await first.state(), "ISSUED");
    assert.equal(await first.put(), 200);
    assert.equal(await first.put(), 200, "identical replay");
    assert.equal(await first.put(body.replace("document", "DOCUMENT")), 409);
    assert.equal(await readFile(first.path, "utf8"), body);
    assert.equal(await first.state(), "FINALIZED");
    const again = await fetch(origin + "/api/storage/uploads/finalize", {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
      body: JSON.stringify({ objectPath: first.objectPath }),
    });
    assert.equal(again.status, 200, "explicit finalize after local PUT");
    const expired = await issue();
    await pool.query("UPDATE object_upload_grants SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE object_key=$1", [expired.key]);
    assert.equal(await expired.put(), 410);
    await assert.rejects(access(expired.path), { code: "ENOENT" });
    const conflict = await issue();
    await writeFile(conflict.path, "existing", { flag: "wx" });
    assert.equal(await conflict.put(), 409, "publication fails");
    assert.equal(await conflict.state(), "ISSUED", "claim rolled back");
    assert.equal(await readFile(conflict.path, "utf8"), "existing");
    const revoked = await issue();
    await pool.query("DELETE FROM sessions WHERE sid=$1", [actor.cookies.sid]);
    assert.equal(await revoked.put(), 403, "session revoked after request started");
    await assert.rejects(access(revoked.path), { code: "ENOENT" });
    assert.equal(await revoked.state(), "ISSUED");
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
    await pool.query("DELETE FROM object_upload_grants WHERE uploaded_by=$1", [actor.user.id]);
    await pool.query("DELETE FROM object_owners WHERE uploaded_by=$1", [actor.user.id]);
    await other.close();
    await actor.close();
    await pool.end();
  }
});
