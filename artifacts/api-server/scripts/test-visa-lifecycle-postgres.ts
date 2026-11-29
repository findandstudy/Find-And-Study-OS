import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import cookieParser from "cookie-parser";
import { workflowFixture } from "./visa-workflow-fixture";
import { VISA_TEST_NOTICE } from "@workspace/api-zod";

test("normal synthetic sessions and committed stage reconciliation on isolated PostgreSQL", async (t) => {
  const target = new URL(process.env.DATABASE_URL ?? "invalid:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "5437");
  assert.equal(target.pathname, "/fasos_visa_workflow_test");
  assert.equal(target.username, "fas_app");
  assert.equal(process.env.VISA_TEST_FIXTURE, "disposable_workflow");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  const { pool } = await import("@workspace/db");
  t.after(() => pool.end());
  const { visaTransaction, writeVisaCatalog } =
    await import("../src/lib/visaPreparation/store");
  const { writeVisaWorkflow, readVisaWorkflow } =
    await import("../src/lib/visaPreparation/workflowStore");
  const { reconcileVisaApplication } =
    await import("../src/lib/visaPreparation/lifecycle");
  const { getSession, getSessionId, createSession } =
    await import("../src/lib/replitAuth");
  const { csrfProtection } = await import("../src/middlewares/csrf");
  const { default: router } = await import("../src/routes/visaWorkflow");
  const tenant = randomUUID();
  process.env.WORK_PIPELINES_TENANT_ID = tenant;
  const f = workflowFixture(),
    today = new Date().toISOString().slice(0, 10);
  f.catalog.sources["TEST-SOURCE"]!.versions[0]!.data.checkedOn = today;
  await visaTransaction(async (c, scope) => {
    await c.query(
      "TRUNCATE users,agents,students,applications,application_stage_documents,documents,settings",
    );
    await writeVisaCatalog(c, scope, 0, f.catalog);
    await writeVisaWorkflow(c, scope, 0, f.state, 1, "rules");
    await c.query(`INSERT INTO users(id,role,email,is_active,email_verified) VALUES
      (42,'student','test-student@example.invalid',true,true),(43,'student','test-stranger@example.invalid',true,true)`);
    await c.query(
      `INSERT INTO students VALUES(11,42,null,'TEST','Student','test-student@example.invalid',null)`,
    );
    await c.query(
      `INSERT INTO applications VALUES(6,11,'offer','Turkey','TEST Catalog University','TEST Catalog Program',null,'TEST only',null)`,
    );
    await c.query(
      `INSERT INTO application_stage_documents VALUES(3,6,'final_acceptance','TEST final.pdf',$1,'application/pdf',null,false)`,
      [Buffer.from("%PDF-1.7 TEST final fixture").toString("base64")],
    );
    await c.query(
      `INSERT INTO documents VALUES(7,11,6,'TEST identity.pdf','passport',$1,null,null,'application/pdf',null),
      (8,11,6,'TEST replacement.pdf','passport',$2,null,null,'application/pdf',null)`,
      [
        Buffer.from("%PDF-1.7 TEST identity fixture").toString("base64"),
        Buffer.from("%PDF-1.7 TEST changed fixture").toString("base64"),
      ],
    );
  });
  const serverApp = express();
  serverApp.use(cookieParser(), express.json());
  serverApp.use(async (req, _res, next) => {
    const sid = getSessionId(req);
    if (sid) req.user = (await getSession(sid))?.user;
    next();
  });
  serverApp.use(csrfProtection);
  serverApp.use("/api", router);
  let server = serverApp.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  let origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  async function login(id: number, role: string) {
    return createSession({
      access_token: "TEST-disabled",
      user: {
        id,
        role,
        replitId: "TEST-" + id,
        email: `test-${id}@example.invalid`,
        firstName: "TEST",
        lastName: "Visa",
        avatarUrl: null,
        language: "en",
        isActive: true,
        emailVerified: true,
      },
    });
  }
  const admin = await login(1, "admin"),
    student = await login(42, "student"),
    stranger = await login(43, "student");
  const csrf = "abcd0123456789abcd0123456789abcd";
  async function request(
    status: number,
    path: string,
    sid = admin,
    body?: unknown,
  ) {
    const response = await fetch(
      origin + "/api/visa-preparation/workflow" + path,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          cookie: `sid=${sid}; csrf_token=${csrf}`,
          "x-csrf-token": csrf,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    assert.equal(
      response.status,
      status,
      path +
        " " +
        (response.status === status ? "" : await response.clone().text()),
    );
    return response.json();
  }
  async function read(sid = admin) {
    return request(200, "", sid);
  }
  await t.test(
    "registration is durable before stage; exact committed stage opens once under concurrency",
    async () => {
      const current = await read();
      const waiting = await request(200, "/applications/6/activate", admin, {
        revision: current.revision,
        routeCode: "TEST-EDUCATION",
        finalDocumentId: 3,
        confirmed: true,
        waitForStage: true,
      });
      assert.equal(waiting.status, "waiting_stage");
      assert.equal(Object.keys((await read()).state.cases).length, 0);
      assert.deepEqual((await read(student)).state.registrations, {});
      await visaTransaction((c) =>
        c.query("UPDATE applications SET stage='final_acceptance' WHERE id=6"),
      );
      const activate = () =>
        visaTransaction((c, scope) =>
          reconcileVisaApplication(
            c,
            scope,
            6,
            { id: 8, role: "visa_lifecycle", synthetic: false },
            new Date().toISOString(),
          ),
        );
      await Promise.all([activate(), activate()]);
      const active = await read();
      assert.equal(Object.keys(active.state.cases).length, 1);
      assert.equal(
        active.state.cases["TEST-APPLICATION-6"].receipts.filter(
          (r: any) => r.event === "stage_activation",
        ).length,
        1,
      );
    },
  );
  await t.test(
    "normal owner sees portal; stranger and client actor spoof cannot access",
    async () => {
      assert.equal((await request(200, "/access", student)).enabled, true);
      assert.equal((await request(200, "/access", stranger)).enabled, false);
      assert.equal(Object.keys((await read(stranger)).state.cases).length, 0);
      await request(403, "/applications/6", stranger);
      await request(403, "/command", stranger, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-6",
        action: "consent",
        notice: VISA_TEST_NOTICE,
        actorId: 42,
      });
      const own = await request(200, "/applications/6", student);
      assert.deepEqual(own.routes, []);
      assert.equal(own.existingDocuments.length, 2);
    },
  );
  await t.test(
    "upload binding is not self-verification; owner consent/submission retains actual actor",
    async () => {
      const common = { caseCode: "TEST-APPLICATION-6" };
      await request(403, "/applications/6/reuse-document", student, {
        revision: (await read()).revision,
        requirementCode: "TEST-IDENTITY",
        documentId: 7,
        verified: true,
      });
      await request(200, "/applications/6/reuse-document", student, {
        revision: (await read()).revision,
        requirementCode: "TEST-IDENTITY",
        documentId: 7,
      });
      let item = (await read()).state.cases[common.caseCode];
      assert.equal(item.documents.at(-1).status, "unverified");
      await request(200, "/command", student, {
        revision: (await read()).revision,
        ...common,
        action: "consent",
        notice: VISA_TEST_NOTICE,
      });
      await request(200, "/command", student, {
        revision: (await read()).revision,
        ...common,
        action: "submit",
      });
      item = (await read()).state.cases[common.caseCode];
      assert.equal(item.consent.actorId, 42);
      assert.equal(item.submission.actorId, 42);
      assert.equal(item.reports.at(-1).kind, "preliminary");
      assert.equal(item.reports.at(-1).assessment.total, 0);
      await request(422, "/command", student, {
        revision: (await read()).revision,
        ...common,
        action: "completed",
      });
    },
  );
  await t.test(
    "changed/deleted evidence blocks assessment and can be safely replaced without losing history",
    async () => {
      await visaTransaction((c) =>
        c.query("UPDATE documents SET deleted_at=now() WHERE id=7"),
      );
      let current = await read();
      assert.equal(
        current.state.cases["TEST-APPLICATION-6"].assessmentBlocked,
        true,
      );
      await request(200, "/applications/6", student);
      await request(200, "/applications/6/reuse-document", student, {
        revision: current.revision,
        requirementCode: "TEST-IDENTITY",
        documentId: 8,
      });
      current = await read();
      const item = current.state.cases["TEST-APPLICATION-6"];
      assert.equal(item.documents[0].deleted, true);
      assert.equal(item.documents[1].version, 2);
      assert.equal(item.documents[1].sourceDocumentId, 8);
      assert.equal(item.documents[1].status, "unverified");
      assert.equal(item.assessmentBlocked, false);
      assert.equal(item.submission, undefined);
      assert.equal(item.reports.length, 1);
      assert.equal(item.reports[0].current, false);
    },
  );
  await t.test(
    "persisted known-answer job resumes after listener restart, completes one report and downloads authorized PDF",
    async () => {
      const { visaEvaluationContext, visaKnownAnswerPdf, beginVisaEvaluation } =
        await import("../src/lib/visaPreparation/evaluation");
      const current = await read(),
        item = current.state.cases["TEST-APPLICATION-6"];
      const bytes = await visaKnownAnswerPdf(
        visaEvaluationContext(f.catalog, item, today),
        "TEST-IDENTITY",
      );
      await visaTransaction((c) =>
        c.query(
          `INSERT INTO documents VALUES(9,11,6,'TEST known answer.pdf','passport',$1,null,null,'application/pdf',null)`,
          [bytes.toString("base64")],
        ),
      );
      await request(200, "/applications/6/reuse-document", student, {
        revision: current.revision,
        requirementCode: "TEST-IDENTITY",
        documentId: 9,
      });
      await request(200, "/command", student, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-6",
        action: "submit",
      });
      const jobId = await visaTransaction(async (c, scope) => {
        const current = await readVisaWorkflow(c, scope),
          item = current.document.cases["TEST-APPLICATION-6"]!;
        const job = beginVisaEvaluation(
          f.catalog,
          item,
          { id: 42, role: "student", synthetic: true },
          new Date().toISOString(),
        );
        await writeVisaWorkflow(
          c,
          scope,
          current.revision,
          current.document,
          42,
          "ai_help",
        );
        return job.id;
      });
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server = serverApp.listen(0, "127.0.0.1");
      await once(server, "listening");
      origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      const first = await request(200, "/evaluate-test", student, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-6",
      });
      assert.equal(first.mode, "known_answer");
      assert.equal(first.realProcessing, false);
      const state = await read(),
        evaluated = state.state.cases["TEST-APPLICATION-6"];
      assert.equal(evaluated.evaluations.at(-1).id, jobId);
      assert.equal(evaluated.reports.at(-1).kind, "completed");
      assert.equal(evaluated.reports.at(-1).assessment.total, 95);
      const second = await request(200, "/evaluate-test", student, {
        revision: state.revision,
        caseCode: "TEST-APPLICATION-6",
      });
      assert.equal(first.reportId, second.reportId);
      assert.equal(second.replayed, true);
      const response = await fetch(
        origin +
          "/api/visa-preparation/workflow/reports/TEST-APPLICATION-6/" +
          first.reportId +
          ".pdf?locale=en",
        { headers: { cookie: `sid=${student}` } },
      );
      assert.equal(response.status, 200);
      assert.match(
        response.headers.get("content-type") ?? "",
        /application\/pdf/,
      );
      assert.equal(
        Buffer.from(await response.arrayBuffer())
          .subarray(0, 5)
          .toString(),
        "%PDF-",
      );
    },
  );
  await t.test(
    "current ownership is rechecked after account relation revocation",
    async () => {
      await visaTransaction((c) =>
        c.query("UPDATE students SET user_id=NULL WHERE id=11"),
      );
      assert.equal((await request(200, "/access", student)).enabled, false);
      assert.equal(Object.keys((await read(student)).state.cases).length, 0);
      await request(403, "/applications/6", student);
    },
  );
});
