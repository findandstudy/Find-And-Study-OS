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
      "TRUNCATE notifications,audit_logs,users,agents,students,applications,application_stage_documents,documents,settings,leads",
    );
    await writeVisaCatalog(c, scope, 0, f.catalog);
    await writeVisaWorkflow(c, scope, 0, f.state, 1, "rules");
    await c.query(`INSERT INTO users(id,role,email,is_active,email_verified) VALUES
      (1,'admin','test-1@example.invalid',true,true),(9,'manager','test-9@example.invalid',true,true),
      (42,'student','test-student@example.invalid',true,true),(43,'student','test-stranger@example.invalid',true,true)`);
    await c.query(
      `INSERT INTO students(id,user_id,agent_id,first_name,last_name,email,deleted_at) VALUES(11,42,null,'TEST','Student','test-student@example.invalid',null)`,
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
    }, id);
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
    method?: string,
  ) {
    const response = await fetch(
      origin + "/api/visa-preparation/workflow" + path,
      {
        method: method ?? (body === undefined ? "GET" : "POST"),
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
      const notices = await pool.query("SELECT user_id FROM notifications WHERE type='visa.case_started'");
      assert.deepEqual(notices.rows, [{ user_id: 42 }]);
      const receipts = await pool.query("SELECT resource_id FROM audit_logs WHERE action='notification_delivery'");
      assert.deepEqual(receipts.rows, [{ resource_id: 42 }]);
      await request(403, "/applications/6/reconcile", student, {
        revision: (await read()).revision,
      });
      await request(409, "/applications/6/reconcile", admin, { revision: 0 });
      await request(200, "/applications/6/reconcile", admin, {
        revision: (await read()).revision,
      });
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
      await visaTransaction(c=>c.query(`INSERT INTO documents SELECT 99,student_id,null,name,type,file_data,file_key,file_url,mime_type,null FROM documents WHERE id=7`));
      const mirrored=await request(200,"/applications/6",student);
      assert.deepEqual(mirrored.existingDocuments.map((row:any)=>row.id).sort((a:number,b:number)=>a-b),[7,8]);
      assert.equal((await visaTransaction(c=>c.query("SELECT count(*)::int AS n FROM documents WHERE id IN (7,99)"))).rows[0].n,2);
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
      const assessment = item.reports.at(-1).assessment;
      // A provided but unverified document earns completeness only. It cannot
      // earn currency, consistency, requirements or completed-report status.
      assert.deepEqual(assessment.checks[0].controls, {
        completeness: true, currency: false, consistency: false, requirements: false,
      });
      assert.deepEqual(assessment.topics.map(topic=>topic.score), [24,24,24,24]);
      assert.equal(assessment.total, assessment.topics.reduce((sum,topic)=>sum+topic.score,0)/4);
      assert.equal(assessment.complete, false);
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
  await t.test("test notices recheck canonical final evidence before recording a delivery receipt", async () => {
    const key = randomUUID();
    const { visaProgressSnapshot } = await import("../src/lib/visaPreparation/progressNotices");
    await visaTransaction(async (c, scope) => {
      const current = await readVisaWorkflow(c, scope), item = current.document.cases["TEST-APPLICATION-6"]!;
      item.application.contacts.student.email = { verified: true, permission: true, suppressed: false };
      const { document: catalog } = await (await import("../src/lib/visaPreparation/store")).readVisaCatalog(c, scope);
      const snapshot = visaProgressSnapshot(catalog, item, "report_ready", today);
      assert.ok(snapshot);
      current.document.invitations[key] = { key, applicationCode: item.application.code, stageKey: "final_acceptance", channel: "email", senderId: 1, templateId: 2, recipient: "student", configRevision: current.document.configRevision, status: "recorded", recordedAt: new Date().toISOString(), kind: "report_ready", ...snapshot };
      await writeVisaWorkflow(c, scope, current.revision, current.document, 1, "rules");
    });
    const previous = await visaTransaction(c => c.query("SELECT file_data FROM application_stage_documents WHERE id=3"));
    try {
      await visaTransaction(c => c.query("UPDATE application_stage_documents SET file_data=$1 WHERE id=3", [Buffer.from("%PDF-1.7 TEST replacement final evidence").toString("base64")]));
      await request(200, "/mock-delivery", admin, { revision: (await read()).revision });
      const notice = (await read()).state.invitations[key];
      assert.equal(notice.status, "cancelled");assert.equal(notice.reason, "application_binding_changed");assert.equal(notice.deliveredAt, undefined);assert.equal(notice.portalPath, undefined);
    } finally {
      await visaTransaction(c => c.query("UPDATE application_stage_documents SET file_data=$1 WHERE id=3", [previous.rows[0].file_data]));
    }
  });
  await t.test(
    "Lead Student and explicitly linked work-card stages read committed state and stay isolated",
    async () => {
      const boardId = randomUUID(),
        cardId = randomUUID(),
        wait = randomUUID(),
        ready = randomUUID();
      await visaTransaction(async (c, scope) => {
        await c.query("SELECT set_config('app.work_pipeline_tenant',$1,true)", [
          scope,
        ]);
        await c.query(`INSERT INTO students(id,user_id,agent_id,first_name,last_name,email,deleted_at,status) VALUES
        (12,null,null,'TEST','Lead source','test-lead-source@example.invalid',null,'TEST-wait'),
        (13,null,null,'TEST','Student source','test-student-source@example.invalid',null,'TEST-wait'),
        (14,null,null,'TEST','Work source','test-work-source@example.invalid',null,'TEST-wait')`);
        await c.query(`INSERT INTO applications VALUES
        (7,12,'offer','Turkey','TEST Catalog University','TEST Catalog Program',null,'TEST source',null),
        (8,13,'offer','Turkey','TEST Catalog University','TEST Catalog Program',null,'TEST source',null),
        (9,14,'offer','Turkey','TEST Catalog University','TEST Catalog Program',null,'TEST source',null)`);
        await c.query(
          `INSERT INTO application_stage_documents SELECT n,n+3,'final_acceptance','TEST final source.pdf',$1,'application/pdf',null,false FROM generate_series(4,6) AS n`,
          [Buffer.from("%PDF-1.7 TEST source proof").toString("base64")],
        );
        await c.query(`INSERT INTO leads VALUES(31,12,'TEST-wait','TEST Lead','test-lead@example.invalid',null),
        (32,999,'TEST-wait','TEST Other','test-other@example.invalid',null)`);
        const board = {
          id: boardId,
          name: "TEST Visa activation",
          description: "TEST",
          createdBy: 1,
          memberIds: [1],
          archived: false,
          stages: [
            {
              id: wait,
              name: "TEST Waiting",
              color: "#000000",
              result: "open",
            },
            { id: ready, name: "TEST Ready", color: "#000000", result: "open" },
          ],
          sources: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          history: [],
        };
        await c.query(
          "INSERT INTO local_work_pipelines.boards VALUES($1,$2,$3)",
          [scope, boardId, board],
        );
        await c.query(
          "INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document) VALUES($1,$2,$3,$4)",
          [
            scope,
            boardId,
            cardId,
            {
              id: cardId,
              title: "TEST Visa source",
              stageId: wait,
              assigneeId: null,
              description: "TEST",
              tasks: [],
              priority: "normal",
              status: "active",
              contactName: "TEST",
              email: "test-source@example.invalid",
              phone: "",
              dueDate: null,
              history: [],
              notes: [],
            },
          ],
        );
      });
      const current = await read();
      await request(
        200,
        "/rules",
        admin,
        {
          revision: current.revision,
          rules: [
            ...current.state.rules,
            {
              entityType: "lead",
              stageKey: "TEST-shared",
              enabled: true,
              audience: "both",
              channels: [],
            },
            {
              entityType: "student",
              stageKey: "TEST-shared",
              enabled: true,
              audience: "both",
              channels: [],
            },
            {
              entityType: "work",
              boardId,
              stageKey: ready,
              enabled: true,
              audience: "both",
              channels: [],
            },
          ],
        },
        "PUT",
      );
      const input = (
        revision: number,
        finalDocumentId: number,
        activationBinding: object,
      ) => ({
        revision,
        routeCode: "TEST-EDUCATION",
        finalDocumentId,
        confirmed: true,
        waitForStage: true,
        activationBinding,
      });
      await request(
        422,
        "/applications/7/activate",
        admin,
        input((await read()).revision, 4, {
          entityType: "lead",
          recordId: "32",
        }),
      );
      await request(
        422,
        "/applications/7/activate",
        admin,
        input((await read()).revision, 4, {
          entityType: "student",
          recordId: "13",
        }),
      );
      const manager = await login(9, "manager");
      await request(
        422,
        "/applications/9/activate",
        manager,
        input((await read()).revision, 6, {
          entityType: "work",
          boardId,
          recordId: cardId,
        }),
      );
      const bindings = [
        { entityType: "lead", recordId: "31" },
        { entityType: "student", recordId: "13" },
        { entityType: "work", boardId, recordId: cardId },
      ];
      for (let index = 0; index < bindings.length; index++) {
        const response = await request(
          200,
          `/applications/${7 + index}/activate`,
          admin,
          input((await read()).revision, 4 + index, bindings[index]!),
        );
        assert.equal(response.status, "waiting_stage");
      }
      assert.equal(Object.keys((await read()).state.cases).length, 1);
      await visaTransaction(async (c, scope) => {
        await c.query("UPDATE leads SET status='TEST-shared' WHERE id=31");
        await c.query("UPDATE students SET status='TEST-shared' WHERE id=13");
        await c.query("SELECT set_config('app.work_pipeline_tenant',$1,true)", [
          scope,
        ]);
        await c.query(
          "UPDATE local_work_pipelines.cards SET document=jsonb_set(document,'{stageId}',to_jsonb($2::text)) WHERE tenant_id=$1 AND id=$3",
          [scope, ready, cardId],
        );
      });
      for (const id of [7, 8, 9])
        await visaTransaction((c, scope) =>
          reconcileVisaApplication(
            c,
            scope,
            id,
            { id: 1, role: "visa_lifecycle", synthetic: false },
            new Date().toISOString(),
          ),
        );
      const activated = await read();
      assert.equal(Object.keys(activated.state.cases).length, 4);
      assert.equal(
        activated.state.cases["TEST-APPLICATION-7"].application.trigger
          .entityType,
        "lead",
      );
      assert.equal(
        activated.state.cases["TEST-APPLICATION-8"].application.trigger
          .entityType,
        "student",
      );
      assert.equal(
        activated.state.cases["TEST-APPLICATION-9"].application.trigger.boardId,
        boardId,
      );
      const original = activated.state.cases["TEST-APPLICATION-7"].id;
      await visaTransaction((c) =>
        c.query("UPDATE leads SET status='TEST-next' WHERE id=31"),
      );
      await visaTransaction((c, scope) =>
        reconcileVisaApplication(
          c,
          scope,
          7,
          { id: 1, role: "visa_lifecycle", synthetic: false },
          new Date().toISOString(),
        ),
      );
      const latched = (await read()).state.cases["TEST-APPLICATION-7"];
      assert.equal(latched.id, original);
      assert.equal(latched.active, true);
      assert.equal(latched.application.stageKey, "TEST-next");
      await visaTransaction(async (c, scope) => {
        await c.query("SELECT set_config('app.work_pipeline_tenant',$1,true)", [
          scope,
        ]);
        await c.query(
          "UPDATE local_work_pipelines.cards SET document=document||jsonb_build_object('removedAt',now()::text) WHERE tenant_id=$1 AND id=$2",
          [scope, cardId],
        );
      });
      await visaTransaction((c, scope) =>
        reconcileVisaApplication(
          c,
          scope,
          9,
          { id: 1, role: "visa_lifecycle", synthetic: false },
          new Date().toISOString(),
        ),
      );
      assert.equal(
        (await read()).state.cases["TEST-APPLICATION-9"].active,
        true,
      );
      // Existing application 6 can now have progress notices. The three new
      // channel-less stage bindings must never inherit its channel enrollment.
      const notices = Object.values((await read()).state.invitations);
      assert.equal(notices.filter(row => ["TEST-APPLICATION-7", "TEST-APPLICATION-8", "TEST-APPLICATION-9"].includes(row.applicationCode)).length, 0);
      assert.ok(notices.every(row => row.applicationCode === "TEST-APPLICATION-6" && ["documents_missing", "report_ready"].includes(row.kind)));
    },
  );
  await t.test(
    "agency hierarchy and staff document grants are revalidated per request",
    async () => {
      await visaTransaction(async (c) => {
        await c.query(`INSERT INTO users(id,role,email,is_active,email_verified,managing_agent_id,agent_staff_permissions) VALUES
        (44,'sub_agent','test-child@example.invalid',true,true,null,null),
        (45,'agent','test-parent@example.invalid',true,true,null,null),
        (46,'agent_staff','test-staff@example.invalid',true,true,9,'["applications","documents"]'),
        (47,'agent','test-unrelated@example.invalid',true,true,null,null),
        (48,'student','test-agency-student@example.invalid',true,true,null,null)`);
        await c.query(`INSERT INTO agents(id,user_id,parent_agent_id,email,notes,status,company_name,primary_brand_color) VALUES
        (8,45,null,'test-parent@example.invalid','TEST only','active','TEST Parent','#123456'),
        (9,44,8,'test-child@example.invalid','TEST only','active','TEST Child','#654321'),
        (10,47,null,'test-unrelated@example.invalid','TEST only','active','TEST Unrelated','#345678')`);
        await c.query(
          `INSERT INTO students(id,user_id,agent_id,first_name,last_name,email) VALUES(15,48,9,'TEST','Agency Student','test-agency-student@example.invalid')`,
        );
        await c.query(
          `INSERT INTO applications VALUES(10,15,'final_acceptance','Turkey','TEST Catalog University','TEST Catalog Program',9,'TEST only',null)`,
        );
        await c.query(
          `INSERT INTO application_stage_documents VALUES(7,10,'final_acceptance','TEST agency final.pdf',$1,'application/pdf',null,false)`,
          [Buffer.from("%PDF-1.7 TEST final fixture").toString("base64")],
        );
        await c.query(
          `INSERT INTO documents VALUES(20,15,10,'TEST agency identity.pdf','passport',$1,null,null,'application/pdf',null)`,
          [Buffer.from("%PDF-1.7 TEST agency fixture").toString("base64")],
        );
      });
      const child = await login(44, "sub_agent"),
        parent = await login(45, "agent"),
        staff = await login(46, "agent_staff"),
        unrelated = await login(47, "agent"),
        owner = await login(48, "student");
      await request(200, "/applications/10/activate", admin, {
        revision: (await read()).revision,
        routeCode: "TEST-EDUCATION",
        finalDocumentId: 7,
        confirmed: true,
        waitForStage: true,
      });
      for (const sid of [child, parent, staff, owner]) {
        await request(200, "/applications/10", sid);
        assert.equal((await request(200, "/access", sid)).enabled, true);
      }
      await request(403, "/applications/10", unrelated);
      for (const sid of [child, parent, staff])
        await request(403, "/command", sid, {
          revision: (await read()).revision,
          caseCode: "TEST-APPLICATION-10",
          action: "consent",
          notice: VISA_TEST_NOTICE,
        });
      await request(200, "/applications/10/reuse-document", staff, {
        revision: (await read()).revision,
        requirementCode: "TEST-IDENTITY",
        documentId: 20,
      });
      await request(200, "/command", owner, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-10",
        action: "consent",
        notice: VISA_TEST_NOTICE,
      });
      await request(200, "/command", owner, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-10",
        action: "submit",
      });
      const item = (await read()).state.cases["TEST-APPLICATION-10"];
      assert.equal(item.consent.actorId, 48);
      assert.equal(item.application.recordBinding.agentId, 9);
      await visaTransaction((c) =>
        c.query(
          `UPDATE users SET agent_staff_permissions='["applications"]' WHERE id=46`,
        ),
      );
      assert.ok((await read(staff)).state.cases["TEST-APPLICATION-10"]);
      await request(403, "/applications/10", staff);
      await request(403, "/applications/10/reuse-document", staff, {
        revision: (await read()).revision,
        requirementCode: "TEST-IDENTITY",
        documentId: 20,
      });
      await visaTransaction((c) =>
        c.query("UPDATE users SET managing_agent_id=null WHERE id=46"),
      );
      await request(403, "/applications/10", staff);
      await visaTransaction((c) =>
        c.query("UPDATE agents SET parent_agent_id=10 WHERE id=9"),
      );
      await request(403, "/applications/10", parent);
      await request(200, "/applications/10", child);
    },
  );
  await t.test(
    "unlink, full detachment and transfer preserve self access and immutable reports, not former agency grants",
    async () => {
      const owner = await login(48, "student"), child = await login(44, "sub_agent"),
        replacement = await login(47, "agent");
      const before = (await read()).state.cases["TEST-APPLICATION-10"];
      const { resolveVisaReportBranding } = await import("../src/lib/visaPreparation/reportBranding");
      const reconcile = () => visaTransaction((c, scope) => reconcileVisaApplication(
        c, scope, 10, { id: 1, role: "visa_lifecycle", synthetic: false }, new Date().toISOString(),
      ));
      await visaTransaction(c => c.query("UPDATE students SET agent_id=null WHERE id=15"));
      await reconcile();
      assert.equal((await request(200,"/access",owner)).enabled,true);
      await request(200,"/applications/10",owner);
      await request(403,"/applications/10",child);
      assert.equal((await read(child)).state.cases["TEST-APPLICATION-10"],undefined);
      const detachedBrand = await visaTransaction(c=>resolveVisaReportBranding(c,before));
      assert.equal(detachedBrand.owner,"platform");
      await visaTransaction(c => c.query("UPDATE applications SET agent_id=null WHERE id=10"));
      assert.equal((await request(200,"/access",owner)).enabled,true);
      await request(200,"/applications/10",owner);
      await request(403,"/applications/10",child);
      await visaTransaction(async c=>{
        await c.query("UPDATE students SET agent_id=10 WHERE id=15");
        await c.query("UPDATE applications SET agent_id=10 WHERE id=10");
      });
      await reconcile();
      await request(200,"/applications/10",replacement);
      await request(403,"/applications/10",child);
      assert.equal((await request(200,"/access",owner)).enabled,true);
      await visaTransaction(c=>c.query("UPDATE agents SET status='inactive' WHERE id=10"));
      await request(403,"/applications/10",replacement);
      assert.equal((await request(200,"/access",owner)).enabled,true);
      await visaTransaction(async c=>{
        await c.query("UPDATE agents SET status='active' WHERE id=10");
        await c.query("UPDATE students SET user_id=43 WHERE id=15");
      });
      assert.equal((await request(200,"/access",owner)).enabled,false);
      await request(403,"/applications/10",owner);
      await visaTransaction(c=>c.query("UPDATE students SET user_id=48 WHERE id=15"));
      const after = (await read()).state.cases["TEST-APPLICATION-10"];
      assert.deepEqual(after.reports,before.reports);
      assert.deepEqual(after.documents,before.documents);
      assert.deepEqual(after.consent,before.consent);
      assert.deepEqual(after.submission,before.submission);
      assert.deepEqual(after.application,before.application);
    },
  );
  await t.test(
    "consent withdrawal remains available with stale sources and prevents further evaluation",
    async () => {
      await visaTransaction(async (c, scope) => {
        const { document } = await (
          await import("../src/lib/visaPreparation/store")
        ).readVisaCatalog(c, scope);
        document.sources["TEST-SOURCE"]!.versions[0]!.data.checkedOn =
          "2020-01-01";
        const { revision } = await (
          await import("../src/lib/visaPreparation/store")
        ).readVisaCatalog(c, scope);
        await writeVisaCatalog(c, scope, revision, document);
      });
      const before = (await read()).state.cases["TEST-APPLICATION-10"];
      const owner = await login(48, "student");
      await request(200, "/command", owner, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-10",
        action: "withdraw",
      });
      const after = (await read()).state.cases["TEST-APPLICATION-10"];
      assert.equal(after.consent, undefined);
      assert.equal(after.submission, undefined);
      assert.deepEqual(after.reports, before.reports);
      await request(422, "/evaluate-test", owner, {
        revision: (await read()).revision,
        caseCode: "TEST-APPLICATION-10",
      });
    },
  );
});
