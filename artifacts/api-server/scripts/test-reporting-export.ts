import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateReportCsv,
  acquireReportConnection,
  boundedReportQuery,
  reportingExportInput,
  exportPermissions,
  ReportExportError,
} from "../src/lib/reportingExport";
const meta = {
  metricVersion: "2026-09-03.v1",
  asOf: "2026-12-05T00:00:00Z",
  filters: {
    from: "2026-12-01",
    to: "2026-12-05",
    season: "2026",
    branchId: null,
    timezone: "UTC",
  },
};
const cards = {
  leadsCreated: 0,
  leadsChangePercent: null,
  leadConversionRate: null,
  studentsCreated: 0,
  studentsChangePercent: null,
  applicationsCreated: 0,
  applicationsChangePercent: null,
  applicationWinRate: null,
  activeApplications: 0,
  staleApplications: 0,
};
test("numeric allowlist omits identity, arbitrary labels and injected extra fields", () => {
  const text = aggregateReportCsv("command-center", {
    meta,
    data: {
      cards: { ...cards, email: "SECRET", passport: "SECRET" },
      trend: [
        {
          bucket: "2026-12-01",
          leads: 1,
          students: 2,
          applications: 0,
          name: "SECRET",
          id: 12345,
        },
      ],
    },
  }).bytes.toString();
  assert.ok(!text.includes("SECRET") && !text.includes("12345"));
  assert.ok(text.includes('"leadsCreated","0"'));
  assert.ok(text.includes('"leadConversionRate",""'));
  assert.ok(text.includes("2026-12-01"));
});
test("strict export input accepts the bound actor and approved report", () => {
  assert.equal(
    reportingExportInput.safeParse({
      expectedActorId: 1,
      report: "finance",
      filters: { from: "2026-12-01", to: "2026-12-05" },
    }).success,
    true,
  );
});
test("client cannot request custom fields, arbitrary SQL or a larger interval shape", () => {
  assert.equal(
    reportingExportInput.safeParse({
      expectedActorId: 1,
      report: "finance",
      filters: { from: "2026-12-01", to: "2026-12-05" },
      fields: ["email"],
    }).success,
    false,
  );
  assert.equal(
    reportingExportInput.safeParse({
      expectedActorId: 1,
      report: "finance",
      filters: { from: "2026-12-01", to: "2026-12-05", where: "TRUE" },
    }).success,
    false,
  );
  assert.equal(
    reportingExportInput.safeParse({
      expectedActorId: 1,
      report: "people",
      filters: { from: "2026-12-01", to: "2026-12-05" },
    }).success,
    false,
  );
});
test("finite numeric schema is required, never stringify unexpected data", () => {
  for (const n of [undefined, NaN, Infinity, "=HYPERLINK(SECRET)", {}, []])
    assert.throws(
      () =>
        aggregateReportCsv("command-center", {
          meta,
          data: { cards: { ...cards, leadsCreated: n }, trend: [] },
        }),
      ReportExportError,
    );
});
test("formula-like metadata is escaped; CSV quote and newline integrity remains", () => {
  const output = aggregateReportCsv("command-center", {
    meta: { ...meta, filters: { ...meta.filters, season: "=SUM(1,2)" } },
    data: { cards, trend: [] },
  }).bytes.toString();
  assert.ok(output.includes("'=SUM(1,2)"));
  assert.throws(
    () =>
      aggregateReportCsv("command-center", {
        meta: { ...meta, asOf: "\u0000" },
        data: { cards, trend: [] },
      }),
    ReportExportError,
  );
});
test("finance permissions are conjunctive; no cross currency total is exported", () => {
  assert.deepEqual(exportPermissions("finance"), [
    "reporting.view",
    "reporting.export",
    "reporting.finance",
    "finance.view",
  ]);
  const row = {
    records: 1,
    grossCommission: 100,
    agentLiability: 0,
    netCommission: 100,
    collected: 50,
    outstanding: 50,
  };
  const text = aggregateReportCsv("finance", {
    meta,
    data: {
      commissions: [
        { ...row, currency: "USD" },
        { ...row, currency: "EUR" },
      ],
      serviceFees: [],
      transactions: [],
    },
  }).bytes.toString();
  assert.ok(text.includes('"USD"') && text.includes('"EUR"'));
  assert.ok(!text.includes('"200"'));
});
test("group, row and byte budgets fail instead of silently truncating", () => {
  assert.throws(
    () =>
      aggregateReportCsv("command-center", {
        meta,
        data: {
          cards,
          trend: Array.from({ length: 2001 }, () => ({
            leads: 0,
            students: 0,
            applications: 0,
          })),
        },
      }),
    ReportExportError,
  );
  const row = {
    currency: "USD",
    records: 1e308,
    grossCommission: 1e308,
    agentLiability: 1e308,
    netCommission: 1e308,
    collected: 1e308,
    outstanding: 1e308,
  };
  assert.throws(
    () =>
      aggregateReportCsv("finance", {
        meta,
        data: {
          commissions: Array(2000).fill(row),
          serviceFees: [],
          transactions: [],
        },
      }),
    ReportExportError,
  );
  const huge = {
    currency: "USD",
    records: Number.MAX_VALUE,
    grossCommission: Number.MAX_VALUE,
    agentLiability: Number.MAX_VALUE,
    netCommission: Number.MAX_VALUE,
    collected: Number.MAX_VALUE,
    outstanding: Number.MAX_VALUE,
  };
  assert.throws(
    () =>
      aggregateReportCsv("finance", {
        meta,
        data: {
          commissions: Array(1600).fill(huge),
          serviceFees: [],
          transactions: [],
        },
      }),
    (e: unknown) =>
      e instanceof ReportExportError && e.code === "REPORT_EXPORT_BYTE_BUDGET",
  );
  const output = aggregateReportCsv("command-center", {
    meta,
    data: { cards, trend: [] },
  });
  assert.match(output.sha256, /^[a-f0-9]{64}$/);
  assert.ok(output.bytes.length <= 512 * 1024);
});

test("pool acquisition times out, late lease releases, and process admission stays bounded", async () => {
  type Client = import("pg").PoolClient;
  let releases = 0,
    lateResolve!: (client: Client) => void;
  const fake = () =>
    ({
      release() {
        releases++;
      },
    }) as Client;
  await assert.rejects(
    acquireReportConnection(
      Date.now() + 20,
      () =>
        new Promise<Client>((r) => {
          lateResolve = r;
        }),
    ),
    (e: unknown) =>
      e instanceof ReportExportError && e.code === "REPORT_EXPORT_TIME_BUDGET",
  );
  const held = await Promise.all(
    Array.from({ length: 3 }, () =>
      acquireReportConnection(Date.now() + 1000, async () => fake()),
    ),
  );
  await assert.rejects(
    acquireReportConnection(Date.now() + 1000, async () => fake()),
    (e: unknown) =>
      e instanceof ReportExportError && e.code === "REPORT_EXPORT_BUSY",
  );
  lateResolve(fake());
  await new Promise((r) => setImmediate(r));
  assert.equal(releases, 1);
  const recovered = await acquireReportConnection(Date.now() + 1000, async () =>
    fake(),
  );
  recovered.release();
  recovered.release();
  assert.equal(releases, 2);
  held.forEach((x) => x.release());
  assert.equal(releases, 5);
});
test("expired SQL budget cannot execute work", async () => {
  let calls = 0;
  const fake = {
    query: async () => {
      calls++;
      return { rows: [] };
    },
  } as unknown as import("pg").PoolClient;
  await assert.rejects(
    boundedReportQuery(fake, Date.now() - 1).query("SELECT 1"),
    ReportExportError,
  );
  assert.equal(calls, 0);
});
