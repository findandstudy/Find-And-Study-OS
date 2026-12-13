import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { PDFDocument } from "pdf-lib";
import * as XLSX from "xlsx";
import type {
  VisaCatalogResponse,
  VisaWorkbookPreview,
} from "@workspace/api-zod";

const base = "/api/visa-preparation";
const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

test("visa configuration with real HTTP sessions, scoped PostgreSQL and synthetic records", async (t) => {
  const url = new URL(process.env.DATABASE_URL ?? "invalid:");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  const workflowFixture =
    process.env.VISA_TEST_FIXTURE === "disposable_workflow";
  assert.equal(url.port, workflowFixture ? "5437" : "5433");
  assert.equal(
    url.pathname,
    workflowFixture ? "/fasos_visa_workflow_test" : "/fasos_apply_local",
  );
  assert.equal(url.username, "fas_app");
  assert.equal(url.search, "");
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.WORK_PIPELINES_ENV, undefined);
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.ok(
    ["disposable", "disposable_workflow"].includes(
      process.env.VISA_TEST_FIXTURE ?? "",
    ),
  );

  const { pool } = await import("@workspace/db");
  t.after(() => pool.end());
  assert.equal(
    (
      await pool.query(
        `SELECT current_database() = $1
    AND current_user = 'fas_app' AND inet_server_port() = $2
    AND to_regclass('public.visa_test_marker') IS NOT NULL AS fixture`,
        [
          workflowFixture ? "fasos_visa_workflow_test" : "fasos_apply_local",
          workflowFixture ? 5437 : 5433,
        ],
      )
    ).rows[0]?.fixture,
    true,
  );
  await t.test(
    "destinations reuse catalog aliases and exclude closed schools, inactive programs, full quotas and inactive countries",
    async () => {
      const { readVisaCatalogDestinations } =
        await import("../src/lib/visaPreparation/destinations");
      const client = await pool.connect();
      try {
        const rows = await readVisaCatalogDestinations(client);
        assert.deepEqual(rows.map((row) => row.country).sort(), ["CA", "TR"]);
        assert.equal(rows.find((row) => row.country === "TR")?.programs, 1);
        await client.query("BEGIN");
        await client.query("UPDATE programs SET is_active=false WHERE id=1");
        assert.equal(
          (await readVisaCatalogDestinations(client)).some(
            (row) => row.country === "TR",
          ),
          false,
        );
        await client.query("ROLLBACK");
        assert.equal(
          (await readVisaCatalogDestinations(client)).some(
            (row) => row.country === "TR",
          ),
          true,
        );
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    },
  );
  const tenant = randomUUID();
  const originalTenant = process.env.WORK_PIPELINES_TENANT_ID;
  process.env.WORK_PIPELINES_TENANT_ID = tenant;
  t.after(() => {
    if (originalTenant === undefined)
      delete process.env.WORK_PIPELINES_TENANT_ID;
    else process.env.WORK_PIPELINES_TENANT_ID = originalTenant;
  });

  const { createSession, getSession, getSessionId } =
    await import("../src/lib/replitAuth");
  const { csrfProtection } = await import("../src/middlewares/csrf");
  const { default: router } = await import("../src/routes/visaPreparation");
  const app = express();
  app.use(cookieParser(), express.json());
  app.use(async (req, _res, next) => {
    const sid = getSessionId(req);
    if (sid) req.user = (await getSession(sid))?.user;
    next();
  });
  app.use(csrfProtection);
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const issuedAt = Date.now();
  await pool.query(`INSERT INTO users(id, role, email, is_active, email_verified) VALUES
    (980001, 'admin', 'test-980001@example.invalid', true, true),
    (980002, 'super_admin', 'test-980002@example.invalid', true, true),
    (980003, 'manager', 'test-980003@example.invalid', true, true),
    (980004, 'agent', 'test-980004@example.invalid', true, true)
    ON CONFLICT (id) DO NOTHING`);
  const session = (id: number, role: string, originalSid?: string) =>
    createSession({
      access_token: "TEST-disabled",
      originalSid,
      issued_at: issuedAt,
      user: {
        id,
        role,
        replitId: "TEST-" + id,
        email: "test-" + id + "@example.invalid",
        firstName: "TEST",
        lastName: "Visa",
        avatarUrl: null,
        language: "en",
        isActive: true,
        emailVerified: true,
      },
    }, originalSid ? undefined : id);
  const owner = await session(980001, "admin");
  const reviewer = await session(980002, "super_admin");
  const manager = await session(980003, "manager");
  const agent = await session(980004, "agent");
  const impersonated = await session(980001, "admin", reviewer);
  const csrf = "986f5e9df20e69fcf350193d5c55b40d";
  async function request(
    expected: number,
    path: string,
    sid?: string,
    method = "GET",
    body?: object | Uint8Array,
    media = "application/json",
  ) {
    const response = await fetch(origin + base + path, {
      method,
      headers: sid
        ? {
            cookie: `sid=${sid}; csrf_token=${csrf}`,
            "x-csrf-token": csrf,
            "content-type": media,
          }
        : {},
      body:
        body instanceof Uint8Array
          ? Uint8Array.from(body)
          : body
            ? JSON.stringify(body)
            : undefined,
    });
    assert.equal(response.status, expected, method + " " + path);
    assert.match(
      response.headers.get("cache-control") ?? "",
      /private, no-store/,
    );
    return response;
  }
  const read = async () =>
    (await (await request(200, "", owner)).json()) as VisaCatalogResponse;
  const release = (
    expected: number,
    who: string,
    kind: string,
    code: string,
    revision: number,
    action = "publish",
  ) =>
    request(expected, "/release", who, "POST", {
      kind,
      code,
      revision,
      action,
    });
  const preview = (expected: number, scenario = "complete") =>
    request(expected, "/preview", owner, "POST", {
      code: "TEST-EDUCATION",
      scenario,
    });
  const workbookPreview = async (bytes: Uint8Array) =>
    (await (
      await request(200, "/workbook/preview", owner, "POST", bytes, xlsx)
    ).json()) as VisaWorkbookPreview;
  const workbookCommit = (expected: number, bytes: Uint8Array, hash: string) =>
    request(
      expected,
      "/workbook/commit?hash=" + hash,
      owner,
      "POST",
      bytes,
      xlsx,
    );

  await t.test("authorization, no live environment and CSRF", async () => {
    await request(401, "");
    await request(403, "", agent);
    await request(403, "", impersonated);
    await request(200, "", manager);
    const denied = await fetch(origin + base + "/draft/routes", {
      method: "PUT",
      headers: { cookie: "sid=" + owner },
    });
    assert.equal(denied.status, 403);
    process.env.EMAIL_DELIVERY_DISABLED = "false";
    try {
      await request(404, "", owner);
    } finally {
      process.env.EMAIL_DELIVERY_DISABLED = "true";
    }
  });
  const template = Buffer.from(
    await (await request(200, "/workbook/template", owner)).arrayBuffer(),
  );
  let data: VisaCatalogResponse;
  await t.test(
    "XLSX row errors and conflicts, atomic commit, retry, roundtrip",
    async () => {
      const sample = XLSX.read(template);
      const routes = sample.Sheets.Rotalar!;
      const [header, row] = XLSX.utils.sheet_to_json<string[]>(routes, {
        header: 1,
      });
      sample.Sheets.Rotalar = XLSX.utils.aoa_to_sheet([header!, row!, row!]);
      const broken = XLSX.write(sample, {
        type: "buffer",
        bookType: "xlsx",
        compression: true,
      });
      const rejected = await workbookPreview(broken);
      assert.equal(rejected.canImport, false);
      assert.deepEqual(
        rejected.rows.filter((x) => x.action === "conflict").map((x) => x.row),
        [2, 3],
      );
      await workbookCommit(422, broken, rejected.hash);
      assert.equal((await read()).revision, 0);

      const first = await workbookPreview(template);
      assert.equal(first.canImport, true);
      assert.ok(first.rows.every((item) => item.action === "new"));
      await workbookCommit(200, template, first.hash);
      await workbookCommit(409, template, first.hash);
      const repeat = await workbookPreview(template);
      assert.ok(repeat.rows.every((item) => item.action === "unchanged"));
      await workbookCommit(200, template, repeat.hash);
      data = await read();
      assert.equal(data.revision, 1);
      assert.equal(Object.keys(data.catalog.routes).length, 1);
      const exported = new Uint8Array(
        await (await request(200, "/workbook/export", owner)).arrayBuffer(),
      );
      assert.ok(
        (await workbookPreview(exported)).rows.every(
          (item) => item.action === "unchanged",
        ),
      );
    },
  );

  await t.test(
    "synthetic PDF, no self-approval, reviewed source and route release",
    async () => {
      await preview(422);
      await release(403, manager, "sources", "TEST-SOURCE", data.revision);
      await release(403, owner, "sources", "TEST-SOURCE", data.revision);
      await release(422, reviewer, "routes", "TEST-EDUCATION", data.revision);
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText("TEST synthetic visa source");
      const bytes = await pdf.save();
      await request(
        200,
        "/sources/TEST-SOURCE/pdf?revision=" + data.revision,
        owner,
        "PUT",
        bytes,
        "application/pdf",
      );
      data = await read();
      const file = data.catalog.sources["TEST-SOURCE"]?.draft?.data.pdf;
      assert.ok(file);
      await request(403, "/pdf/" + file.id, agent);
      const download = await request(200, "/pdf/" + file.id, owner);
      assert.match(
        download.headers.get("content-disposition") ?? "",
        /attachment/,
      );
      assert.equal(download.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
      await release(200, reviewer, "sources", "TEST-SOURCE", data.revision);
      data = await read();
      await release(200, reviewer, "routes", "TEST-EDUCATION", data.revision);
      data = await read();
      await preview(422);
      await request(200, "/draft/instructions", owner, "PUT", {
        revision: data.revision,
        data: {
          code: "TEST-INSTRUCTIONS",
          language: "en",
          tone: "TEST neutral",
          format: "checklist",
          directions: "TEST plain language",
        },
      });
      data = await read();
      await release(
        200,
        reviewer,
        "instructions",
        "TEST-INSTRUCTIONS",
        data.revision,
      );
      const complete = (await (await preview(200)).json()) as {
        complete: boolean;
        routeVersion: number;
      };
      const missing = (await (await preview(200, "missing")).json()) as {
        complete: boolean;
      };
      assert.equal(complete.complete, true);
      assert.equal(complete.routeVersion, 1);
      assert.equal(missing.complete, false);
      data = await read();
    },
  );

  await t.test(
    "concurrent writes preserve published version and tenant isolation",
    async () => {
      const route = data.catalog.routes["TEST-EDUCATION"]?.versions[0]?.data;
      assert.ok(route);
      const save = (name: string) =>
        fetch(origin + base + "/draft/routes", {
          method: "PUT",
          headers: {
            cookie: `sid=${owner}; csrf_token=${csrf}`,
            "x-csrf-token": csrf,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            revision: data.revision,
            data: { ...route, name },
          }),
        });
      const parallel = await Promise.all([
        save("TEST edit A"),
        save("TEST edit B"),
      ]);
      assert.deepEqual(
        parallel.map((response) => response.status).sort(),
        [200, 409],
      );
      data = await read();
      assert.equal(data.catalog.routes["TEST-EDUCATION"]?.activeVersion, 1);
      assert.ok(data.catalog.routes["TEST-EDUCATION"]?.draft);
      await preview(200);
      const pdfId =
        data.catalog.sources["TEST-SOURCE"]?.versions[0]?.data.pdf?.id;
      assert.ok(pdfId);
      process.env.WORK_PIPELINES_TENANT_ID = randomUUID();
      try {
        assert.equal((await read()).revision, 0);
        await request(404, "/pdf/" + pdfId, owner);
      } finally {
        process.env.WORK_PIPELINES_TENANT_ID = tenant;
      }
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS total FROM visa_preparation.catalogs",
          )
        ).rows[0]?.total,
        0,
      );
      const { visaTransaction } =
        await import("../src/lib/visaPreparation/store");
      const count = await visaTransaction(
        async (client) =>
          (
            await client.query(
              "SELECT count(*)::int AS total FROM visa_preparation.publication_receipts",
            )
          ).rows[0]?.total,
      );
      assert.equal(count, 3);
      await release(
        200,
        reviewer,
        "sources",
        "TEST-SOURCE",
        data.revision,
        "archive",
      );
      await preview(422);
    },
  );
  await t.test(
    "destination metadata uses existing authorization, CSRF, CAS, audit history and tenant boundaries",
    async () => {
      data = await read();
      const entry = {
        country: "CA",
        name: "TEST Canada",
        notes: "TEST only",
        paused: false,
      };
      await request(403, "/destinations", agent, "PUT", {
        revision: data.revision,
        data: entry,
      });
      const denied = await fetch(origin + base + "/destinations", {
        method: "PUT",
        headers: { cookie: "sid=" + owner, "content-type": "application/json" },
        body: JSON.stringify({ revision: data.revision, data: entry }),
      });
      assert.equal(denied.status, 403);
      await request(422, "/destinations", owner, "PUT", {
        revision: data.revision,
        data: { ...entry, country: "FR" },
      });
      assert.equal((await read()).revision, data.revision);
      const revision = data.revision;
      await request(200, "/destinations", owner, "PUT", {
        revision,
        data: entry,
      });
      data = await read();
      assert.equal(data.revision, revision + 1);
      assert.equal(data.catalog.destinations?.CA?.data.name, entry.name);
      await request(409, "/destinations", owner, "PUT", {
        revision,
        data: entry,
      });
      await request(200, "/destinations", owner, "PUT", {
        revision: data.revision,
        data: entry,
      });
      assert.equal((await read()).revision, data.revision);
      await request(200, "/destinations", owner, "PUT", {
        revision: data.revision,
        data: { ...entry, paused: true },
      });
      data = await read();
      assert.equal(data.catalog.destinations?.CA?.history.length, 1);
      process.env.WORK_PIPELINES_TENANT_ID = randomUUID();
      try {
        assert.deepEqual((await read()).catalog.destinations ?? {}, {});
      } finally {
        process.env.WORK_PIPELINES_TENANT_ID = tenant;
      }
    },
  );
});
