import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { AddressInfo } from "node:net";
import express from "express";
import cookieParser from "cookie-parser";
import {
  VISA_TEST_NOTICE,
  type VisaWorkflowResponse,
} from "@workspace/api-zod";
import { workflowFixture } from "./visa-workflow-fixture";

test("separate disposable PostgreSQL and HTTP workflow with synthetic principals only", async (t) => {
  const url = new URL(process.env.DATABASE_URL ?? "invalid:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "5437");
  assert.equal(url.pathname, "/fasos_visa_workflow_test");
  assert.equal(url.username, "fas_app");
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.VISA_TEST_FIXTURE, "disposable_workflow");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");
  const { pool } = await import("@workspace/db");
  t.after(() => pool.end());
  const tenant = randomUUID();
  process.env.WORK_PIPELINES_TENANT_ID = tenant;
  const { visaTransaction, writeVisaCatalog } =
    await import("../src/lib/visaPreparation/store");
  const { readVisaWorkflow, writeVisaWorkflow } =
    await import("../src/lib/visaPreparation/workflowStore");
  const { createSession, getSession, getSessionId } =
    await import("../src/lib/replitAuth");
  const { csrfProtection } = await import("../src/middlewares/csrf");
  const { default: router } = await import("../src/routes/visaWorkflow");
  const fixture = workflowFixture();
  // Keep route validity fixed to the test date; actual runtime date is explicit.
  const today = new Date().toISOString().slice(0, 10);
  fixture.catalog.routes["TEST-EDUCATION"]!.versions[0]!.data.reviewOn = today;
  fixture.catalog.sources["TEST-SOURCE"]!.versions[0]!.data.checkedOn = today;
  fixture.catalog.sources["TEST-SOURCE"]!.versions[0]!.data.validThrough =
    today;
  await visaTransaction((client, scope) =>
    writeVisaCatalog(client, scope, 0, fixture.catalog),
  );
  const app = express();
  app.use(cookieParser(), express.json());
  app.use(async (req, _res, next) => {
    const sid = getSessionId(req);
    if (sid) req.user = (await getSession(sid))?.user;
    next();
  });
  app.use(csrfProtection);
  app.use("/api", router);
  let server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  let origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const issuedAt = Date.now();
  await pool.query(`INSERT INTO users(id, role, email, is_active, email_verified) VALUES
    (980001, 'admin', 'test-980001@example.invalid', true, true),
    (980002, 'super_admin', 'test-980002@example.invalid', true, true),
    (980101, 'student', 'test-980101@example.invalid', true, true),
    (980102, 'student', 'test-980102@example.invalid', true, true),
    (980201, 'agent', 'test-980201@example.invalid', true, true)
    ON CONFLICT (id) DO NOTHING`);
  const session = (
    id: number,
    role: string,
    email = `test-${id}@example.invalid`,
    originalSid?: string,
  ) =>
    createSession({
      access_token: "TEST-disabled",
      originalSid,
      issued_at: issuedAt,
      user: {
        id,
        role,
        replitId: "TEST-" + id,
        email,
        firstName: "TEST",
        lastName: "Visa",
        avatarUrl: null,
        language: "en",
        isActive: true,
        emailVerified: true,
      },
    }, originalSid ? undefined : id);
  const owner = await session(980001, "admin");
  const student = await session(980101, "student");
  const stranger = await session(980102, "student");
  const agent = await session(980201, "agent");
  const real = await session(980101, "student", "not-test@example.com");
  const reviewer = await session(980002, "super_admin");
  const impersonated = await session(980001, "admin", undefined, reviewer);
  const csrf = "986f5e9df20e69fcf350193d5c55b40d";
  async function req(
    status: number,
    path: string,
    sid?: string,
    method = "GET",
    body?: unknown,
  ) {
    const r = await fetch(origin + "/api/visa-preparation/workflow" + path, {
      method,
      headers: sid
        ? {
            cookie: `sid=${sid}; csrf_token=${csrf}`,
            "x-csrf-token": csrf,
            "content-type": "application/json",
          }
        : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(
      r.status,
      status,
      method +
        " " +
        path +
        " " +
        (await (r.status === status ? Promise.resolve("") : r.clone().text())),
    );
    return r;
  }
  const read = async (sid = owner) =>
    (await (await req(200, "", sid)).json()) as VisaWorkflowResponse;
  const command = async (
    status: number,
    action: string,
    sid = student,
    extra: Record<string, unknown> = {},
  ) => {
    const current = await read(owner);
    return req(status, "/command", sid, "POST", {
      revision: current.revision,
      caseCode: "TEST-APP-1",
      action,
      ...extra,
    });
  };
  await t.test(
    "auth, impersonation and no real-contact portal access",
    async () => {
      await req(401, "");
      await req(403, "", impersonated);
      assert.equal((await read(student)).realDelivery, false);
      const noCsrf = await fetch(
        origin + "/api/visa-preparation/workflow/activate-test",
        {
          method: "POST",
          headers: {
            cookie: "sid=" + owner,
            "content-type": "application/json",
          },
          body: "{}",
        },
      );
      assert.equal(noCsrf.status, 403);
      process.env.EMAIL_DELIVERY_DISABLED = "false";
      try {
        await req(404, "", owner);
      } finally {
        process.env.EMAIL_DELIVERY_DISABLED = "true";
      }
    },
  );
  await t.test(
    "multiple stage rules use existing central options and activation is idempotent",
    async () => {
      await req(200, "/rules", owner, "PUT", {
        revision: 0,
        rules: fixture.state.rules,
      });
      await req(200, "/activate-test", owner, "POST", {
        revision: 1,
        index: 1,
        stageKey: "final_acceptance",
      });
      let current = await read();
      assert.equal(current.revision, 2);
      assert.equal(Object.values(current.state.invitations).length, 2);
      await req(200, "/activate-test", owner, "POST", {
        revision: 2,
        index: 1,
        stageKey: "final_acceptance",
      });
      current = await read();
      assert.equal(current.revision, 2);
      assert.equal(Object.values(current.state.cases).length, 1);
      await req(403, "/rules", student, "PUT", { revision: 2, rules: [] });
      await req(422, "/rules", owner, "PUT", {
        revision: 2,
        rules: [{ ...fixture.state.rules[0], stageKey: "unknown" }],
      });
      const invalid = structuredClone(fixture.state.rules);
      invalid[0]!.channels[0]!.senderId = 999;
      await req(422, "/rules", owner, "PUT", { revision: 2, rules: invalid });
    },
  );
  await t.test(
    "only the bound synthetic student can consent and submit; preliminary is distinct",
    async () => {
      const beforeHelp = await read();
      await req(422, "/help-test", student, "POST", {
        revision: beforeHelp.revision,
        caseCode: "TEST-APP-1",
        requirementCode: "TEST-IDENTITY",
        locale: "en",
        idempotencyKey: randomUUID(),
      });
      await command(403, "consent", owner, { notice: VISA_TEST_NOTICE });
      await command(403, "consent", agent, { notice: VISA_TEST_NOTICE });
      await command(403, "consent", stranger, { notice: VISA_TEST_NOTICE });
      await command(403, "consent", real, { notice: VISA_TEST_NOTICE });
      await command(422, "submit");
      await command(200, "consent", student, { notice: VISA_TEST_NOTICE });
      await command(200, "submit");
      await command(200, "preliminary");
      await command(422, "completed");
      const current = await read(student),
        reports = current.state.cases["TEST-APP-1"]!.reports;
      assert.equal(reports[0]!.kind, "preliminary");
      assert.equal(reports[0]!.assessment.complete, false);
      assert.equal(Object.keys(current.state.invitations).length, 0);
      assert.equal(Object.keys((await read(stranger)).state.cases).length, 0);
    },
  );
  await t.test(
    "scoped source help is consent-gated, idempotent and cannot alter the assessment",
    async () => {
      const current = await read(),
        idempotencyKey = randomUUID(),
        body = {
          revision: current.revision,
          caseCode: "TEST-APP-1",
          requirementCode: "TEST-IDENTITY",
          locale: "en",
          idempotencyKey,
        };
      const response = await (
        await req(200, "/help-test", student, "POST", body)
      ).json();
      assert.equal(response.attempt.mode, "simulation");
      assert.equal(response.attempt.status, "completed");
      const after = await read();
      assert.deepEqual(
        after.state.cases["TEST-APP-1"]!.reports.map((row) => row.snapshotHash),
        current.state.cases["TEST-APP-1"]!.reports.map(
          (row) => row.snapshotHash,
        ),
      );
      await req(200, "/help-test", student, "POST", body);
      assert.equal((await read()).revision, after.revision);
      await req(409, "/help-test", student, "POST", { ...body, locale: "tr" });
      await req(403, "/help-test", stranger, "POST", {
        ...body,
        idempotencyKey: randomUUID(),
      });
    },
  );
  await t.test(
    "test carrier uses central verified selections and never repeats a delivered invitation",
    async () => {
      let current = await read();
      await req(403, "/mock-delivery", student, "POST", {
        revision: current.revision,
      });
      await req(200, "/mock-delivery", owner, "POST", {
        revision: current.revision,
      });
      current = await read();
      assert.equal(
        Object.values(current.state.invitations).filter(
          (row) => row.status === "delivered_mock",
        ).length,
        2,
      );
      assert.ok(
        Object.values(current.state.invitations).every(
          (row) => row.portalPath === "/student/visa-preparation",
        ),
      );
      const revision = current.revision;
      await req(200, "/mock-delivery", owner, "POST", { revision });
      assert.equal((await read()).revision, revision);
    },
  );
  await t.test(
    "existing evidence reuse, frozen reports and compare-and-swap concurrency",
    async () => {
      await command(200, "document", student, {
        requirementCode: "TEST-IDENTITY",
        status: "verified",
        origin: "existing",
      });
      const before = await read();
      await command(200, "document", student, {
        requirementCode: "TEST-IDENTITY",
        status: "verified",
        origin: "existing",
      });
      assert.equal((await read()).revision, before.revision);
      await command(200, "submit");
      await command(200, "completed");
      const first = await read();
      const item = first.state.cases["TEST-APP-1"]!;
      assert.equal(item.reports.length, 2);
      assert.equal(item.reports[1]!.assessment.total, 95);
      const finalId = item.reports[1]!.id,
        path = "/reports/TEST-APP-1/" + finalId + ".pdf?locale=en";
      await req(401, path);
      await req(403, path, stranger);
      await req(403, path, agent);
      await req(400, path.replace("locale=en", "locale=xx"), student);
      const pdfResponse = await req(200, path, student);
      assert.match(
        pdfResponse.headers.get("content-type") ?? "",
        /application\/pdf/,
      );
      assert.match(
        pdfResponse.headers.get("cache-control") ?? "",
        /private, no-store/,
      );
      const bytes = new Uint8Array(await pdfResponse.arrayBuffer());
      assert.ok((await PDFDocument.load(bytes)).getPageCount() > 0);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const repeat = new Uint8Array(
        await (await req(200, path, student)).arrayBuffer(),
      );
      assert.equal(createHash("sha256").update(repeat).digest("hex"), hash);
      // Process restart: durable artifact bytes survive a fresh HTTP listener.
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      const afterRestart = new Uint8Array(
        await (await req(200, path, student)).arrayBuffer(),
      );
      assert.equal(
        createHash("sha256").update(afterRestart).digest("hex"),
        hash,
      );
      assert.equal((await read()).revision, first.revision);
      assert.equal((await read()).state.cases["TEST-APP-1"]!.reports.length, 2);
      const translated = await req(
        200,
        path.replace("locale=en", "locale=tr"),
        student,
      );
      assert.ok((await translated.arrayBuffer()).byteLength > 1000);
      const status = await (
        await req(200, "/reports/TEST-APP-1/" + finalId + "/status", student)
      ).json();
      assert.equal(status.current, true);
      const stored = await visaTransaction(
        async (client, scope) =>
          (
            await client.query(
              "SELECT count(*)::int AS n FROM visa_preparation.report_artifacts WHERE tenant_id=$1",
              [scope],
            )
          ).rows[0].n,
      );
      assert.equal(stored, 2);
      await assert.rejects(() =>
        visaTransaction(async (client, scope) =>
          client.query(
            "UPDATE visa_preparation.report_artifacts SET sha256=$2 WHERE tenant_id=$1",
            [scope, "0".repeat(64)],
          ),
        ),
      );
      const parallel = await Promise.all(
        ["expired", "conflicting"].map((status) =>
          fetch(origin + "/api/visa-preparation/workflow/command", {
            method: "POST",
            headers: {
              cookie: `sid=${student}; csrf_token=${csrf}`,
              "x-csrf-token": csrf,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              revision: first.revision,
              caseCode: "TEST-APP-1",
              action: "document",
              requirementCode: "TEST-IDENTITY",
              status,
              origin: "new",
            }),
          }),
        ),
      );
      assert.deepEqual(parallel.map((r) => r.status).sort(), [200, 409]);
      await command(422, "completed");
      const after = await read();
      assert.equal(after.state.cases["TEST-APP-1"]!.documents.length, 2);
      assert.deepEqual(
        after.state.cases["TEST-APP-1"]!.reports.map((row) => row.snapshotHash),
        item.reports.map((row) => row.snapshotHash),
      );
    },
  );
  await t.test(
    "tenant RLS, audit atomicity and revocation hold across real HTTP transactions",
    async () => {
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS total FROM visa_preparation.workflow_states",
          )
        ).rows[0].total,
        0,
      );
      process.env.WORK_PIPELINES_TENANT_ID = randomUUID();
      try {
        const isolated = await read();
        assert.equal(isolated.revision, 0);
        assert.equal(Object.keys(isolated.state.cases).length, 0);
      } finally {
        process.env.WORK_PIPELINES_TENANT_ID = tenant;
      }
      const before = await read();
      await assert.rejects(() =>
        visaTransaction(async (client, scope) => {
          const { document } = await readVisaWorkflow(client, scope);
          document.configRevision++;
          await writeVisaWorkflow(
            client,
            scope,
            before.revision,
            document,
            980001,
            "invalid_operation",
          );
        }),
      );
      assert.equal((await read()).revision, before.revision);
      const finalId = before.state.cases["TEST-APP-1"]!.reports.at(-1)!.id;
      await command(200, "revoke", owner);
      assert.equal(Object.keys((await read(student)).state.cases).length, 0);
      await command(403, "submit");
      await req(
        403,
        "/reports/TEST-APP-1/" + finalId + ".pdf?locale=en",
        student,
      );
      const receiptCount = await visaTransaction(
        async (client, scope) =>
          (
            await client.query(
              "SELECT count(*)::int AS n FROM visa_preparation.workflow_receipts WHERE tenant_id=$1",
              [scope],
            )
          ).rows[0].n,
      );
      assert.ok(receiptCount > 0);
    },
  );
  await t.test(
    "all pipeline stage switches persist with board/tenant scope, several stages and disable isolation",
    async () => {
      const boardA = randomUUID(),
        boardB = randomUUID(),
        stageId = randomUUID(),
        foreign = randomUUID();
      await visaTransaction(async (client, scope) => {
        await client.query(
          "SELECT set_config('app.work_pipeline_tenant',$1,true)",
          [scope],
        );
        for (const id of [boardA, boardB])
          await client.query(
            "INSERT INTO local_work_pipelines.boards(tenant_id,id,document) VALUES($1,$2,$3)",
            [
              scope,
              id,
              JSON.stringify({
                name: "TEST visa board",
                archived: false,
                stages: [{ id: stageId, name: "TEST shared" }],
              }),
            ],
          );
      });
      await visaTransaction(async (client) => {
        const other = randomUUID();
        await client.query(
          "SELECT set_config('app.work_pipeline_tenant',$1,true)",
          [other],
        );
        await client.query(
          "INSERT INTO local_work_pipelines.boards(tenant_id,id,document) VALUES($1,$2,$3)",
          [
            other,
            foreign,
            JSON.stringify({
              name: "TEST other tenant",
              archived: false,
              stages: [{ id: stageId }],
            }),
          ],
        );
      });
      const base = {
        routeCode: "TEST-EDUCATION",
        enabled: true,
        audience: "both",
        channels: [],
      };
      let current = await read();
      const rules = [
        ...current.state.rules,
        ...["lead", "student", "application"].map((entityType) => ({
          ...base,
          entityType,
          stageKey: "TEST-shared",
        })),
        ...[boardA, boardB].map((boardId) => ({
          ...base,
          entityType: "work",
          boardId,
          stageKey: stageId,
        })),
      ];
      await req(200, "/rules", owner, "PUT", {
        revision: current.revision,
        rules,
      });
      current = await read();
      assert.equal(current.state.rules.length, rules.length);
      await req(200, "/rules", owner, "PUT", {
        revision: current.revision,
        rules: rules.map((r) =>
          r.entityType === "lead"
            ? {
                ...r,
                enabled: false,
                channels: [
                  { channel: "email", senderId: 999999, templateId: 999999 },
                ],
              }
            : r,
        ),
      });
      current = await read();
      await req(200, "/rules", owner, "PUT", {
        revision: current.revision,
        rules,
      });
      current = await read();
      await req(200, "/activate-test", owner, "POST", {
        revision: current.revision,
        index: 2,
        stageKey: "TEST-shared",
        entityType: "lead",
      });
      current = await read();
      assert.equal(
        current.state.cases["TEST-APP-2"]?.application.trigger?.entityType,
        "lead",
      );
      await req(200, "/rules", owner, "PUT", {
        revision: current.revision,
        rules: rules.map((r) =>
          r.entityType === "lead" ? { ...r, enabled: false } : r,
        ),
      });
      current = await read();
      await req(422, "/activate-test", owner, "POST", {
        revision: current.revision,
        index: 2,
        stageKey: "TEST-shared",
        entityType: "lead",
      });
      await req(200, "/activate-test", owner, "POST", {
        revision: current.revision,
        index: 2,
        stageKey: "TEST-shared",
        entityType: "student",
      });
      current = await read();
      await req(200, "/activate-test", owner, "POST", {
        revision: current.revision,
        index: 2,
        stageKey: stageId,
        entityType: "work",
        boardId: boardA,
      });
      current = await read();
      await req(200, "/activate-test", owner, "POST", {
        revision: current.revision,
        index: 2,
        stageKey: stageId,
        entityType: "work",
        boardId: boardB,
      });
      current = await read();
      assert.equal(
        current.state.cases["TEST-APP-2"]?.application.trigger?.boardId,
        boardB,
      );
      await req(422, "/rules", owner, "PUT", {
        revision: current.revision,
        rules: [
          ...rules,
          { ...base, entityType: "work", boardId: foreign, stageKey: stageId },
        ],
      });
      await visaTransaction(async (client, scope) => {
        await client.query(
          "SELECT set_config('app.work_pipeline_tenant',$1,true)",
          [scope],
        );
        await client.query(
          "UPDATE local_work_pipelines.boards SET document=jsonb_set(document,'{archived}','true') WHERE tenant_id=$1 AND id=$2",
          [scope, boardB],
        );
      });
      await req(422, "/activate-test", owner, "POST", {
        revision: current.revision,
        index: 2,
        stageKey: stageId,
        entityType: "work",
        boardId: boardB,
      });
    },
  );
  await t.test(
    "stage grants access before a matching route is approved; evaluation waits and binds automatically after approval",
    async () => {
      const scope = randomUUID();
      process.env.WORK_PIPELINES_TENANT_ID = scope;
      try {
        const pending = structuredClone(fixture.catalog),
          route = pending.routes["TEST-EDUCATION"]!.versions[0]!.data;
        pending.routes["TEST-EDUCATION"] = {
          activeVersion: null,
          versions: [],
          draft: {
            data: route,
            editors: [980001],
            savedAt: new Date().toISOString(),
          },
        };
        await visaTransaction((client, t) =>
          writeVisaCatalog(client, t, 0, pending),
        );
        await req(200, "/rules", owner, "PUT", {
          revision: 0,
          rules: [
            {
              stageKey: "final_acceptance",
              enabled: true,
              audience: "both",
              channels: [],
            },
          ],
        });
        await req(200, "/activate-test", owner, "POST", {
          revision: 1,
          index: 3,
          stageKey: "final_acceptance",
        });
        let current = await read(),
          item = current.state.cases["TEST-APP-3"]!;
        const id = item.id;
        assert.equal(item.active, true);
        assert.equal(item.routeCode, "");
        assert.equal(item.sourceBlocked, true);
        assert.equal(item.reports.length, 0);
        await req(422, "/simulate-student", owner, "POST", {
          revision: current.revision,
          caseCode: "TEST-APP-3",
          action: "consent",
          notice: VISA_TEST_NOTICE,
        });
        await visaTransaction((client, t) =>
          writeVisaCatalog(client, t, 1, fixture.catalog),
        );
        current = await read();
        assert.equal(
          current.state.cases["TEST-APP-3"]?.routeCode,
          "TEST-EDUCATION",
        );
        assert.equal(current.state.cases["TEST-APP-3"]?.sourceBlocked, false);
        await req(200, "/simulate-student", owner, "POST", {
          revision: current.revision,
          caseCode: "TEST-APP-3",
          action: "consent",
          notice: VISA_TEST_NOTICE,
        });
        current = await read();
        item = current.state.cases["TEST-APP-3"]!;
        assert.equal(item.id, id);
        assert.ok(item.consent);
        assert.ok(item.receipts.some((r) => r.event === "route_resolved"));
        assert.equal(item.reports.length, 0);
      } finally {
        process.env.WORK_PIPELINES_TENANT_ID = tenant;
      }
    },
  );
});
