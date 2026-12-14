import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fixtureSession } from "./privileged-write-fixture";
import cookieParser from "cookie-parser";
import { authMiddleware } from "../src/middlewares/authMiddleware";
import { setTimeout as delay } from "node:timers/promises";

// This suite never accepts a hosted database or a provider-enabled runtime.
assert.equal(
  process.env.DATABASE_URL,
  "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local",
);
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.STORAGE_DRIVER, "local");
assert.ok(
  process.env.STORAGE_LOCAL_DIR && isAbsolute(process.env.STORAGE_LOCAL_DIR),
);
const storageRoot = resolve(process.env.STORAGE_LOCAL_DIR!);
assert.ok(
  storageRoot.startsWith(resolve(tmpdir()) + sep),
  "Disposable storage must be below the temporary directory",
);

test("document mutations authorize source AND target owner and preserve rejected records", async () => {
  const schema = await import("@workspace/db");
  const {
    db,
    pool,
    usersTable,
    studentsTable,
    applicationsTable,
    documentsTable,
    objectOwnersTable,
  } = schema;
  const ident = await pool.query(
    "SELECT current_database() name, current_user role",
  );
  assert.deepEqual(ident.rows[0], {
    name: "fasos_apply_local",
    role: "fas_migrator",
  });
  const { default: express } = await import("express");
  const { default: router } = await import("../src/routes/documents");
  const { feedBus } = await import("../src/lib/feedBus");
  const run = randomUUID();
  const [branch] = await db.insert(schema.branchesTable).values({ name: "TEST "+run }).returning();
  async function user(role: string) {
    const [row] = await db
      .insert(usersTable)
      .values({
        email: `TEST-doc-scope-${randomUUID()}@findandstudy.com`,
        role, branchId: role === "staff" ? branch.id : null,
        firstName: "TEST",
        lastName: "DOC SCOPE",
        isActive: true,
        emailVerified: true,
        permissionOverrides: { "records.view_others": false, "documents.upload": true, "documents.view": true },
      })
      .returning();
    return row;
  }
  const staff = await user("staff"),
    foreignStaff = await user("staff"),
    admin = await user("super_admin");
  const sessions = new Map<number, Awaited<ReturnType<typeof fixtureSession>>>();
  for (const actor of [staff, foreignStaff, admin]) sessions.set(actor.id, await fixtureSession(actor));
  // Intentionally invalid image: the old staff bypass reached rejected-upload
  // cleanup and deleted another uploader's bytes before the grant was checked.
  const foreignObjectKey = `student-documents/TEST-${run}-foreign.png`;
  const foreignFile = join(storageRoot, foreignObjectKey);
  await mkdir(join(storageRoot, "student-documents"), { recursive: true });
  await writeFile(
    foreignFile,
    Buffer.from("TEST invalid PNG owned by another uploader"),
    { flag: "wx" },
  );
  await db.insert(objectOwnersTable).values({
    objectKey: foreignObjectKey,
    uploadedBy: foreignStaff.id,
    sourcePriority: 0,
  });
  async function student(assignedToId: number) {
    const [row] = await db
      .insert(studentsTable)
      .values({
        firstName: "TEST",
        lastName: "DOC SCOPE " + run,
        email: `TEST-doc-student-${randomUUID()}@findandstudy.com`,
        assignedToId, branchId: branch.id,
      })
      .returning();
    return row;
  }
  const own = await student(staff.id),
    foreign = await student(foreignStaff.id),
    otherOwn = await student(staff.id);
  async function application(studentId: number) {
    const [row] = await db
      .insert(applicationsTable)
      .values({ branchId: branch.id, studentId, stage: "inquiry", notes: "TEST ONLY " + run })
      .returning();
    return row;
  }
  const ownApp = await application(own.id),
    foreignApp = await application(foreign.id),
    otherOwnApp = await application(otherOwn.id);
  async function document(studentId: number, type = "other") {
    const [row] = await db
      .insert(documentsTable)
      .values({
        studentId,
        type,
        name: "TEST ONLY " + run,
        status: "approved",
        fileUrl: "https://example.invalid/TEST-only.pdf",
      })
      .returning();
    return row;
  }
  const source = await document(own.id, "passport");
  const victim = await document(foreign.id);
  const oldOwn = await document(own.id);
  const app = express();
  app.use(express.json());
  app.use(cookieParser(), authMiddleware);
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;
  async function request(
    actorId: number,
    method: string,
    path: string,
    body: unknown,
  ) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        "content-type": "application/json",
        cookie: `sid=${sessions.get(actorId)!.cookies.sid}`,
      },
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    return { status: response.status, body: JSON.parse(raw) };
  }
  async function frozenDocs() {
    const result = await pool.query(
      "SELECT count(*)::text||':'||md5(COALESCE(string_agg(h,'' ORDER BY h),'')) frozen FROM (SELECT md5(row_to_json(d)::text) h FROM documents d) x",
    );
    return result.rows[0].frozen;
  }
  const checks: string[] = [];
  async function rejected(
    name: string,
    method: string,
    path: string,
    body: unknown,
    status: number,
    actorId = staff.id,
  ) {
    const before = await frozenDocs();
    const result = await request(actorId, method, path, body);
    assert.equal(
      result.status,
      status,
      `${name}: ${JSON.stringify(result.body)}`,
    );
    assert.equal(
      await frozenDocs(),
      before,
      `${name}: rejected request mutated documents`,
    );
    checks.push(name);
  }
  const upload = {
    type: "other",
    name: "TEST SCOPE DOCUMENT",
    fileUrl: "https://example.invalid/TEST-only.pdf",
  };
  try {
    await rejected(
      "staff-cannot-upload-to-foreign-student",
      "POST",
      "/api/documents",
      { ...upload, studentId: foreign.id },
      403,
    );
    await rejected(
      "staff-cannot-upload-via-foreign-application-only",
      "POST",
      "/api/documents",
      { ...upload, applicationId: foreignApp.id },
      403,
    );
    await rejected(
      "upload-student-application-pair-must-match",
      "POST",
      "/api/documents",
      { ...upload, studentId: own.id, applicationId: foreignApp.id },
      409,
    );
    await rejected(
      "upload-invalid-owner-rejected",
      "POST",
      "/api/documents",
      { ...upload, studentId: true },
      400,
    );
    const foreignBytesHash = createHash("sha256")
      .update(await readFile(foreignFile))
      .digest("hex");
    await rejected(
      "staff-cannot-validate-or-delete-a-foreign-upload",
      "POST",
      "/api/documents",
      {
        studentId: own.id,
        type: "passport",
        name: "TEST FOREIGN OBJECT",
        fileKey: `/objects/${foreignObjectKey}`,
        mimeType: "image/png",
        originalFileName: "TEST-only.png",
        sizeBytes: (await readFile(foreignFile)).length,
      },
      403,
    );
    assert.equal(
      createHash("sha256")
        .update(await readFile(foreignFile))
        .digest("hex"),
      foreignBytesHash,
    );
    await rejected(
      "staff-cannot-rebind-document-to-foreign-student",
      "PATCH",
      `/api/documents/${source.id}`,
      { studentId: foreign.id },
      403,
    );
    await rejected(
      "patch-application-must-match-effective-student",
      "PATCH",
      `/api/documents/${source.id}`,
      { applicationId: foreignApp.id },
      409,
    );
    await rejected(
      "staff-cannot-rebind-both-target-identifiers",
      "PATCH",
      `/api/documents/${source.id}`,
      { studentId: foreign.id, applicationId: foreignApp.id },
      403,
    );
    await rejected(
      "staff-cannot-remove-private-document-owner",
      "PATCH",
      `/api/documents/${source.id}`,
      { studentId: null },
      403,
    );
    await rejected(
      "patch-invalid-owner-rejected",
      "PATCH",
      `/api/documents/${source.id}`,
      { studentId: "not-an-id" },
      400,
    );
    const created = await request(staff.id, "POST", "/api/documents", {
      ...upload,
      studentId: own.id,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.studentId, own.id);
    const persisted = await pool.query(
      "SELECT student_id, deleted_at FROM documents WHERE id=$1",
      [created.body.id],
    );
    assert.equal(persisted.rows[0].student_id, own.id);
    assert.equal(persisted.rows[0].deleted_at, null);
    const prior = await pool.query(
      "SELECT deleted_at FROM documents WHERE id=$1",
      [oldOwn.id],
    );
    assert.ok(prior.rows[0].deleted_at);
    const preservedVictim = await pool.query(
      "SELECT deleted_at FROM documents WHERE id=$1",
      [victim.id],
    );
    assert.equal(preservedVictim.rows[0].deleted_at, null);
    checks.push(
      "authorized-staff-upload-persists-and-preserves-foreign-version",
    );
    const move = await request(
      staff.id,
      "PATCH",
      `/api/documents/${source.id}`,
      { studentId: otherOwn.id, applicationId: otherOwnApp.id },
    );
    assert.equal(move.status, 200, JSON.stringify(move.body));
    assert.equal(move.body.status, "pending", "approval does not transfer to a different student");
    const moved = await pool.query(
      "SELECT student_id, application_id FROM documents WHERE id=$1",
      [source.id],
    );
    assert.deepEqual(moved.rows[0], {
      student_id: otherOwn.id,
      application_id: otherOwnApp.id,
    });
    checks.push("staff-can-move-between-authorized-matching-targets");
    const adminMove = await request(
      admin.id,
      "PATCH",
      `/api/documents/${victim.id}`,
      { studentId: own.id, applicationId: ownApp.id },
    );
    assert.equal(adminMove.status, 200, JSON.stringify(adminMove.body));
    assert.equal(adminMove.body.status, "pending", "administrative rebind requires a fresh review");
    const adminPersisted = await pool.query(
      "SELECT student_id, application_id FROM documents WHERE id=$1",
      [victim.id],
    );
    assert.deepEqual(adminPersisted.rows[0], {
      student_id: own.id,
      application_id: ownApp.id,
    });
    checks.push("administrator-retains-valid-owner-move");
    await rejected(
      "administrator-must-keep-student-application-pair-consistent",
      "PATCH",
      `/api/documents/${source.id}`,
      { studentId: own.id },
      409,
      admin.id,
    );
    // Hold the source row while staff authorization completes, then change its
    // owner before allowing the actual UPDATE to proceed. PostgreSQL rechecks
    // the write predicate after the lock wait, so this catches the TOCTOU path
    // without mocking the route or database execution.
    const raceSource = await document(own.id, "TEST-RACE");
    const blocker = await pool.connect();
    let transactionOpen = false;
    let pending: ReturnType<typeof request> | undefined;
    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      await blocker.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [
        raceSource.id,
      ]);
      pending = request(staff.id, "PATCH", `/api/documents/${raceSource.id}`, {
        name: "TEST STALE STAFF UPDATE",
      });
      let blocked = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        const waiting = await pool.query(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE 'update \"documents\"%') waiting",
        );
        if (waiting.rows[0].waiting) {
          blocked = true;
          break;
        }
        await delay(50);
      }
      assert.ok(blocked, "Staff request must reach the locked source UPDATE");
      await blocker.query("UPDATE documents SET student_id=$1 WHERE id=$2", [
        foreign.id,
        raceSource.id,
      ]);
      await blocker.query("COMMIT");
      transactionOpen = false;
      const stale = await pending;
      assert.equal(stale.status, 409, JSON.stringify(stale.body));
      assert.equal(stale.body.code, "DOCUMENT_BINDING_CHANGED");
      const unchanged = await pool.query(
        "SELECT student_id, name FROM documents WHERE id=$1",
        [raceSource.id],
      );
      assert.deepEqual(unchanged.rows[0], {
        student_id: foreign.id,
        name: raceSource.name,
      });
      checks.push("concurrent-source-owner-change-rejects-stale-staff-update");
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      if (pending) await pending;
    }
    console.log(
      JSON.stringify({
        suite: "document-mutation-target-scope",
        checks,
        passed: checks.length,
      }),
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const session of sessions.values()) await session.close();
    await feedBus.shutdown();
    await pool.end();
  }
});
