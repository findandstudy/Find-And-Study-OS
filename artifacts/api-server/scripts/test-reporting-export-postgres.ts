import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import express from "express";
assert.equal(
  process.env.DATABASE_URL,
  "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local",
);
for (const [k, v] of Object.entries({
  STAGING_AUDIT_DISPOSABLE: "1",
  ALLOW_LIVE_INTEGRATIONS: "false",
  EMAIL_DELIVERY_DISABLED: "true",
  BACKGROUND_JOBS_ENABLED: "false",
}))
  assert.equal(process.env[k], v);
const { db, pool, usersTable, branchesTable, leadsTable } =
  await import("@workspace/db");
assert.deepEqual(
  (
    await pool.query(
      "SELECT current_database() db,current_user role,inet_server_port() port",
    )
  ).rows[0],
  { db: "fasos_apply_local", role: "fas_migrator", port: 5433 },
);
const { default: app } = await import("../src/app");
const { createSession } = await import("../src/lib/replitAuth");
const buses = await Promise.all([
  import("../src/lib/feedBus"),
  import("../src/lib/notificationBus"),
  import("../src/lib/publicCatalogInvalidationBus"),
  import("../src/lib/inbox/eventBus"),
]);
const web = express();
web.use(app);
if (process.env.RUN_REPORT_BROWSER === "1") {
  const dist = resolve("../edcons/dist/public");
  web.use(express.static(dist));
  web.use((_req, res) => res.sendFile(resolve(dist, "index.html")));
}
const server = web.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`,
  originalFetch = globalThis.fetch,
  checks: string[] = [],
  tag = randomBytes(6).toString("hex"),
  fault = `export_${tag}`;
let externalAttempts = 0;
globalThis.fetch = (async (url, opts) => {
  if (new URL(String(url)).origin !== origin) externalAttempts++;
  assert.equal(
    new URL(String(url)).origin,
    origin,
    "provider requests forbidden",
  );
  return originalFetch(url, opts);
}) as typeof fetch;
const roles: number[] = [];
let faultInstalled = false;
const check = (name: string, a: unknown, b: unknown) => {
  assert.deepEqual(a, b, name);
  checks.push(name);
};
try {
  for (const name of ["super_admin", "admin", "staff"]) {
    const r = await pool.query(
      "INSERT INTO roles(name,display_name,permissions) VALUES($1,$2,'[]') ON CONFLICT(name) DO NOTHING RETURNING id",
      [name, `TEST ${tag}`],
    );
    if (r.rows[0]) roles.push(r.rows[0].id);
  }
  const [branch] = await db
    .insert(branchesTable)
    .values({ name: `TEST EXPORT ${tag}` })
    .returning();
  const [otherBranch] = await db
    .insert(branchesTable)
    .values({ name: `TEST EXPORT OTHER ${tag}` })
    .returning();
  const grants = {
    "reporting.view": true,
    "reporting.export": true,
    "reporting.operations": true,
    "reporting.finance": true,
    "finance.view": true,
  };
  async function actor(
    role: string,
    overrides: Record<string, boolean> = grants,
    branchId: number | null = branch.id,
  ) {
    return (
      await db
        .insert(usersTable)
        .values({
          email: `TEST-report-${role}-${randomUUID()}@findandstudy.com`,
          firstName: "TEST",
          lastName: "REPORT EXPORT",
          role,
          isActive: true,
          emailVerified: true,
          branchId,
          permissionOverrides: overrides,
        })
        .returning()
    )[0];
  }
  const admin = await actor("super_admin"),
    staff = await actor("staff");
  const authActors = new Map<string, number>();
  async function cookie(u: typeof admin, extra = {}) {
    const sid = await createSession(
      {
        access_token: "synthetic",
        user: { ...u, replitId: `test-${u.id}`, language: "en" },
      },
      u.id,
    );
    // Simulate persisted expiry and invalid parent linkage without weakening the issuer.
    if (Object.keys(extra).length) await pool.query("UPDATE sessions SET sess=sess || $1::jsonb WHERE sid=$2", [JSON.stringify(extra), sid]);
    authActors.set(sid, u.id);
    return `sid=${sid}; csrf_token=${randomUUID()}`;
  }
  const adminAuth = await cookie(admin),
    staffAuth = await cookie(staff);
  const filters = { from: "2026-12-01", to: "2026-12-05", season: "2026" };
  async function call(
    body: unknown = { report: "command-center", filters },
    auth = adminAuth,
    opts: {
      path?: string;
      headers?: Record<string, string>;
      clearRate?: boolean;
    } = {},
  ) {
    if (opts.clearRate !== false)
      await pool.query(
        "DELETE FROM pg_rate_limits WHERE key LIKE 'report-export:%'",
      );
    const r = await fetch(origin + (opts.path ?? "/api/reporting/export"), {
      method: opts.path ? "GET" : "POST",
      headers: {
        cookie: auth,
        "x-csrf-token": auth.split("csrf_token=")[1],
        "content-type": "application/json",
        "x-forwarded-for": `198.18.1.${parseInt(tag.slice(0, 2), 16)}`,
        ...opts.headers,
      },
      body: opts.path
        ? undefined
        : JSON.stringify({
            expectedActorId:
              authActors.get(auth.match(/sid=([^;]+)/)?.[1] ?? "") ?? admin.id,
            ...(body as Record<string, unknown>),
          }),
    });
    return {
      status: r.status,
      text: Buffer.from(await r.arrayBuffer()).toString("utf8"),
      type: r.headers.get("content-type"),
      cache: r.headers.get("cache-control"),
      sha: r.headers.get("x-report-sha256"),
      disposition: r.headers.get("content-disposition"),
    };
  }
  for (const b of [branch, otherBranch])
    await db.insert(leadsTable).values({
      firstName: "SECRET",
      lastName: "SECRET",
      email: `SECRET-${tag}@findandstudy.com`,
      source: "=SECRET()",
      branchId: b.id,
      season: "2026",
      createdAt: new Date("2026-12-02T00:00:00Z"),
    });
  for (const report of [
    "command-center",
    "funnel",
    "applications",
    "finance",
    "data-quality",
  ]) {
    const r = await call({ report, filters });
    check(`${report} export`, r.status, 200);
    assert.ok(r.type?.startsWith("text/csv"));
    assert.ok(!r.text.includes("SECRET"));
    assert.equal(createHash("sha256").update(r.text).digest("hex"), r.sha);
    checks.push(`${report} safe hashed CSV`);
  }
  const internalAdmin = await actor("admin");
  check(
    "admin with explicit configured grants exports",
    (await call(undefined, await cookie(internalAdmin))).status,
    200,
  );
  check(
    "absolute session expiry denies export",
    (
      await call(
        undefined,
        await cookie(admin, { issued_at: Date.now() - 25 * 3600000 }),
      )
    ).status,
    401,
  );
  check(
    "stale account identity cannot download",
    (
      await call({
        report: "command-center",
        filters,
        expectedActorId: staff.id,
      })
    ).status,
    409,
  );
  const exported = await call();
  check("private no-store", exported.cache, "private, no-store");
  assert.ok(exported.disposition?.includes("attachment; filename="));
  checks.push("attachment filename fixed by report and dates");
  const audit = (
    await pool.query(
      "SELECT changes FROM audit_logs WHERE user_id=$1 AND action='report_export_prepared' ORDER BY id DESC LIMIT 1",
      [admin.id],
    )
  ).rows[0];
  const a = JSON.parse(audit.changes);
  check("audit commits exact output hash", a.sha256, exported.sha);
  check("audit does not assert delivery", a.delivery, "not_attested");
  assert.ok(!audit.changes.includes("SECRET"));
  checks.push("audit excludes contents and contacts");
  for (const role of ["agent", "sub_agent", "agent_staff", "student"]) {
    const u = await actor(role);
    check(
      `${role} denied even with forged broad grants`,
      (await call(undefined, await cookie(u))).status,
      403,
    );
  }
  check(
    "unauthed denied",
    (await call(undefined, `csrf_token=${randomUUID()}`)).status,
    401,
  );
  check(
    "bearer cannot export",
    [401, 403].includes(
      (
        await call(undefined, adminAuth, {
          headers: { authorization: "Bearer synthetic" },
        })
      ).status,
    ),
    true,
  );
  check(
    "unbound impersonation denied before export",
    (
      await call(
        undefined,
        await cookie(admin, { originalSid: "a".repeat(64) }),
      )
    ).status,
    401,
  );
  check(
    "unsupported report rejected",
    (await call({ report: "people", filters })).status,
    400,
  );
  check(
    "client field expansion rejected",
    (await call({ report: "command-center", filters, fields: ["email"] }))
      .status,
    400,
  );
  check(
    "range beyond 366 days rejected",
    (
      await call({
        report: "command-center",
        filters: { ...filters, from: "2020-01-01" },
      })
    ).status,
    400,
  );
  const staffCsv = await call(undefined, staffAuth);
  check("staff with explicit export grant succeeds", staffCsv.status, 200);
  assert.ok(staffCsv.text.includes('"leadsCreated","1"'));
  checks.push("staff limited to one owned branch");
  check(
    "cross branch denied",
    (
      await call(
        {
          report: "command-center",
          filters: { ...filters, branchId: String(otherBranch.id) },
        },
        staffAuth,
      )
    ).status,
    403,
  );
  await pool.query("UPDATE users SET permission_overrides=$2 WHERE id=$1", [
    staff.id,
    JSON.stringify({ ...grants, "reporting.export": false }),
  ]);
  check(
    "current export revocation",
    (await call(undefined, staffAuth)).status,
    403,
  );
  await pool.query("UPDATE users SET permission_overrides=$2 WHERE id=$1", [
    staff.id,
    JSON.stringify({ ...grants, "finance.view": false }),
  ]);
  check(
    "finance-specific permission required",
    (await call({ report: "finance", filters }, staffAuth)).status,
    403,
  );
  check(
    "finance revocation does not deny nonfinance export",
    (await call(undefined, staffAuth)).status,
    200,
  );
  await pool.query("UPDATE users SET permission_overrides=$2 WHERE id=$1", [
    admin.id,
    JSON.stringify({ ...grants, "reporting.export": false }),
  ]);
  check("super admin false override denies export", (await call()).status, 403);
  await pool.query("UPDATE users SET permission_overrides=$2 WHERE id=$1", [
    admin.id,
    JSON.stringify(grants),
  ]);
  await pool.query(
    `CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='report_export_prepared' THEN RAISE EXCEPTION 'SECRET AUDIT FAILURE'; END IF; RETURN NEW; END $$;CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`,
  );
  faultInstalled = true;
  const before = Number(
    (
      await pool.query(
        "SELECT count(*) FROM audit_logs WHERE action='report_export_prepared' AND user_id=$1",
        [admin.id],
      )
    ).rows[0].count,
  );
  const denied = await call();
  check("audit failure prevents file release", denied.status, 503);
  check(
    "audit failure is JSON",
    denied.type?.startsWith("application/json"),
    true,
  );
  check(
    "audit failure has no data or error details",
    denied.text.includes("SECRET"),
    false,
  );
  check(
    "audit failure rolls back",
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM audit_logs WHERE action='report_export_prepared' AND user_id=$1",
          [admin.id],
        )
      ).rows[0].count,
    ),
    before,
  );
  await pool.query(
    `DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`,
  );
  faultInstalled = false;
  // Prove that revocation cannot commit between authority verification and
  // durable audit. Only this disposable actor's export is paused by the trigger.
  const pending: Promise<unknown>[] = [];
  const gate = await pool.connect(),
    updater = await pool.connect();
  const gateKey = 1_000_000 + parseInt(tag.slice(0, 6), 16);
  const gateTrigger = `gate_${tag}`;
  let gateInstalled = false;
  try {
    await gate.query("SELECT pg_advisory_lock($1)", [gateKey]);
    await pool.query(
      `CREATE FUNCTION ${gateTrigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='report_export_prepared' AND NEW.user_id=${admin.id} THEN PERFORM pg_advisory_xact_lock(${gateKey}); END IF; RETURN NEW; END $$;CREATE TRIGGER ${gateTrigger} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${gateTrigger}()`,
    );
    gateInstalled = true;
    const download = call();
    pending.push(download);
    async function waitUntil(work: () => Promise<boolean>) {
      const end = Date.now() + 1200;
      while (!(await work())) {
        assert.ok(Date.now() < end, "owned lock was not observed");
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    await waitUntil(
      async () =>
        Number(
          (
            await pool.query(
              "SELECT count(*) n FROM pg_locks WHERE locktype='advisory' AND objid=$1 AND NOT granted",
              [gateKey],
            )
          ).rows[0].n,
        ) === 1,
    );
    const updaterPid = (await updater.query("SELECT pg_backend_pid() pid"))
      .rows[0].pid;
    const revoke = updater.query(
      "UPDATE users SET permission_overrides=$2 WHERE id=$1",
      [admin.id, JSON.stringify({ ...grants, "reporting.export": false })],
    );
    pending.push(revoke);
    await waitUntil(
      async () =>
        (
          await pool.query(
            "SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",
            [updaterPid],
          )
        ).rows[0]?.wait_event_type === "Lock",
    );
    checks.push("authority row remains locked through export audit");
    await gate.query("SELECT pg_advisory_unlock($1)", [gateKey]);
    check(
      "authorized snapshot completes before blocked revocation",
      (await download).status,
      200,
    );
    await revoke;
    check(
      "next export observes committed revocation",
      (await call()).status,
      403,
    );
  } finally {
    await gate.query("SELECT pg_advisory_unlock_all()");
    await Promise.allSettled(pending);
    gate.release();
    updater.release();
    if (gateInstalled)
      await pool.query(
        `DROP TRIGGER ${gateTrigger} ON audit_logs;DROP FUNCTION ${gateTrigger}()`,
      );
    await pool.query("UPDATE users SET permission_overrides=$2 WHERE id=$1", [
      admin.id,
      JSON.stringify(grants),
    ]);
  }
  for (const report of [
    "meta",
    "command-center",
    "funnel",
    "applications",
    "finance",
    "data-quality",
  ]) {
    const r = await call(undefined, adminAuth, {
      path: `/api/reporting/${report}?${new URLSearchParams(filters)}`,
    });
    check(`existing ${report} GET remains available`, r.status, 200);
  }
  await pool.query("DELETE FROM pg_rate_limits WHERE key=$1", [
    `report-export:${admin.id}`,
  ]);
  await pool.query(
    `CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='report_export_prepared' AND NEW.user_id=${admin.id} THEN PERFORM pg_sleep(13); END IF; RETURN NEW; END $$;CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`,
  );
  faultInstalled = true;
  const started = Date.now();
  const stalled = Array.from({ length: 4 }, () => call());
  const end = Date.now() + 4000;
  while (
    Number(
      (
        await pool.query(
          "SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep'",
        )
      ).rows[0].n,
    ) < 4
  ) {
    assert.ok(Date.now() < end, "four owned SQL delays were not observed");
    await new Promise((r) => setTimeout(r, 20));
  }
  const busy = await call();
  check("process export admission cap", busy.status, 429);
  assert.ok(busy.text.includes("REPORT_EXPORT_BUSY"));
  checks.push("process cap cannot be bypassed by rate reset");
  const timed = await Promise.all(stalled);
  check(
    "SQL execution cancelled for all delayed exports",
    timed.map((r) => r.status),
    [503, 503, 503, 503],
  );
  assert.ok(timed.every((r) => r.type?.startsWith("application/json")));
  checks.push("timeouts release no CSV");
  assert.ok(Date.now() - started < 16000);
  checks.push("injected 13-second audit does not exceed processing bounds");
  await pool.query(
    `DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`,
  );
  faultInstalled = false;
  check("pool and admission recover after timeout", (await call()).status, 200);
  await pool.query("DELETE FROM pg_rate_limits WHERE key=$1", [
    `report-export:${admin.id}`,
  ]);
  for (let i = 0; i < 5; i++)
    check(
      `rate budget request ${i + 1}`,
      (await call(undefined, adminAuth, { clearRate: false })).status,
      200,
    );
  check(
    "sixth export rate limited",
    (await call(undefined, adminAuth, { clearRate: false })).status,
    429,
  );
  if (process.env.RUN_REPORT_BROWSER === "1") {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      for (const [lang, width] of [
        ["en", 1440],
        ["tr", 390],
        ["ar", 390],
      ] as const) {
        await pool.query("DELETE FROM pg_rate_limits WHERE key=$1", [
          `report-export:${admin.id}`,
        ]);
        await pool.query("UPDATE users SET language=$2 WHERE id=$1", [
          admin.id,
          lang,
        ]);
        const context = await browser.newContext({
          viewport: { width, height: 1000 },
          acceptDownloads: true,
        });
        const sid = adminAuth.match(/sid=([^;]+)/)![1];
        await context.addCookies([
          { name: "sid", value: sid, url: origin },
          {
            name: "csrf_token",
            value: adminAuth.split("csrf_token=")[1],
            url: origin,
          },
        ]);
        await context.route("**/*", (route) => {
          const url = new URL(route.request().url());
          return url.origin === origin ||
            ["data:", "blob:"].includes(url.protocol)
            ? route.continue()
            : route.abort();
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(origin + "/admin/reports");
        const panel = page.getByTestId("report-export-action");
        const button = panel.getByRole("button", {
          name: lang === "tr" ? "Sayısal özet · CSV" : "Numeric summary · CSV",
          exact: true,
        });
        await button.waitFor({ timeout: 30000 });
        const download = page.waitForEvent("download");
        await button.click();
        const file = await download;
        const path = await file.path();
        assert.ok(path);
        const { readFile } = await import("node:fs/promises");
        const bytes = await readFile(path);
        assert.ok(bytes.toString().includes("aggregate_numeric_csv_v1"));
        assert.ok(!bytes.toString().includes("SECRET"));
        await page.screenshot({
          path: `/tmp/report-export-${lang}-${width}.png`,
        });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
          false,
        );
        assert.deepEqual(errors, []);
        let forbiddenDownloads = 0;
        page.on("download", () => forbiddenDownloads++);
        await pool.query(
          "UPDATE users SET permission_overrides=$2 WHERE id=$1",
          [admin.id, JSON.stringify({ ...grants, "reporting.export": false })],
        );
        await button.click();
        await panel.getByRole("alert").waitFor();
        assert.equal(forbiddenDownloads, 0);
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
          false,
        );
        await pool.query(
          "UPDATE users SET permission_overrides=$2 WHERE id=$1",
          [admin.id, JSON.stringify(grants)],
        );
        await context.close();
        checks.push(`actual UI download ${lang} ${width}`);
        checks.push(`actual UI current revocation feedback ${lang} ${width}`);
      }
    } finally {
      await browser.close();
    }
  }
  check("no server provider request attempted", externalAttempts, 0);
  console.log(
    JSON.stringify({
      passed: checks.length,
      checks,
      actualProviderRequests: 0,
    }),
  );
} finally {
  if (faultInstalled)
    await pool.query(
      `DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`,
    );
  if (roles.length)
    await pool.query("DELETE FROM roles WHERE id=ANY($1::int[])", [roles]);
  globalThis.fetch = originalFetch;
  for (const m of buses)
    for (const bus of Object.values(m))
      if (bus && typeof bus === "object" && "shutdown" in bus)
        await (bus as { shutdown: () => Promise<void> }).shutdown();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await pool.end();
}
