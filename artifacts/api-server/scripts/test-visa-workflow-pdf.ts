import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { visaWorkflowLabels, VISA_TEST_NOTICE } from "@workspace/api-zod";
import { workflowFixture } from "./visa-workflow-fixture";
import {
  activateVisaCase,
  attachVisaTestDocument,
  consentVisaCase,
  createVisaReport,
  submitVisaCase,
  visaHash,
} from "../src/lib/visaPreparation/workflow";
import {
  visaReportHtml,
  renderVisaReportPdf,
} from "../src/lib/visaPreparation/reportPdf";
import { renderContractHtmlToPdf } from "../src/lib/contractPdf";
import sharp from "sharp";
import {
  snapshotVisaLogo,
  resolveVisaReportBranding,
} from "../src/lib/visaPreparation/reportBranding";
import type { PoolClient } from "pg";

const admin = { id: 980001, role: "admin", synthetic: false },
  student = { id: 980101, role: "student", synthetic: true },
  now = "2026-11-29T12:00:00.000Z";
function reportFixture(long = false) {
  const { state, catalog, application } = workflowFixture();
  if (long)
    for (let i = 0; i < 90; i++)
      catalog.routes["TEST-EDUCATION"]!.versions[0]!.data.requirements.push({
        code: "TEST-LONG-" + i,
        name:
          "TEST long requirement " +
          i +
          " " +
          "Document preparation context with a clear source and a distinct next action. ".repeat(
            2,
          ),
        requirement: "required",
        condition: "",
        sourceCode: "TEST-SOURCE",
      });
  const item = activateVisaCase(state, catalog, application, admin, now);
  attachVisaTestDocument(
    catalog,
    item,
    student,
    "TEST-IDENTITY",
    "verified",
    "existing",
    now,
  );
  consentVisaCase(catalog, item, student, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, student, now);
  return createVisaReport(
    catalog,
    item,
    student,
    long ? "preliminary" : "completed",
    now,
  );
}
test("all supported report locales share the same frozen assessment and expose no sensitive or executable fields", () => {
  const report = reportFixture(),
    hash = visaHash(report.assessment);
  assert.equal(Object.keys(visaWorkflowLabels).length, 23);
  for (const locale of Object.keys(visaWorkflowLabels)) {
    const html = visaReportHtml(report, locale);
    assert.ok(html.includes(visaWorkflowLabels[locale]!.policy!));
    assert.match(html, /<strong>100<small>\/100<\/small>/);
    assert.match(html, /class="overall-number">95<small>/);
    assert.equal((html.match(/class="legend-row"/g) || []).length, 4);
    assert.equal((html.match(/class="area-ring"/g) || []).length, 4);
    assert.match(html, /TEST-VISA-/);
    assert.match(html, /\/status/);
    assert.match(html, /https:\/\/staging.findandstudy.com\/api\//);
    assert.equal(visaHash(report.assessment), hash);
    assert.equal(
      html.includes('dir="rtl"'),
      ["ar", "fa", "ur"].includes(locale),
    );
    assert.doesNotMatch(
      html,
      /<img|<script|passportNumber|bankAccount|signedUrl|access_token/,
    );
  }
  const tampered = structuredClone(report);
  tampered.name = "TEST modified";
  assert.throws(() => visaReportHtml(tampered, "en"), /report_integrity/);
  assert.throws(() => visaReportHtml(report, "xx"), /unsupported_language/);
});
test("nested rings preserve distinct area values, zero stays empty and overall follows the breakdown", () => {
  const report = reportFixture();
  report.assessment.areas = {
    completeness: 80,
    currency: 55,
    consistency: 30,
    requirements: 0,
  };
  report.assessment.total = 41;
  const { snapshotHash, ...snapshot } = report;
  report.snapshotHash = visaHash(snapshot);
  const html = visaReportHtml(report, "en");
  const rings = [
    ...html.matchAll(
      /class="area-ring" data-area="([^"]+)"[\s\S]*?r="([0-9]+)"[\s\S]*?stroke-dasharray="([0-9.]+) /g,
    ),
  ];
  assert.deepEqual(
    rings.map((row) => row[1]),
    ["completeness", "currency", "consistency"],
  );
  rings.forEach((row, index) =>
    assert.ok(
      Math.abs(
        Number(row[3]) / (2 * Math.PI * Number(row[2])) -
          [0.8, 0.55, 0.3][index],
      ) < 0.00001,
    ),
  );
  assert.match(html, /<strong>0<small>\/100/);
  assert.match(html, /class="overall-number">41<small>/);
  assert.ok(
    html.indexOf('class="nested-breakdown"') <
      html.indexOf('class="overall-result"'),
  );
});

test("the reused HTML renderer denies all external resource requests", async () => {
  let closed = false;
  const decisions: string[] = [];
  const page = {
    route: async (_pattern: string, fn: (route: unknown) => unknown) => {
      for (const url of [
        "https://example.invalid/logo.png",
        "http://127.0.0.1/private",
        "file:///etc/passwd",
        "data:image/png;base64,TEST",
      ])
        await fn({
          request: () => ({ url: () => url }),
          continue: () => {
            decisions.push("continue");
          },
          abort: () => {
            decisions.push("abort");
          },
        });
    },
    setContent: async () => {},
    pdf: async () => new Uint8Array([1, 2]),
    close: async () => {
      closed = true;
    },
  };
  await renderContractHtmlToPdf({ newPage: async () => page }, "<p>TEST</p>");
  assert.deepEqual(decisions, ["abort", "abort", "abort", "continue"]);
  assert.equal(closed, true);
});

test("branding is frozen, owner-bound, normalized and cannot introduce remote/executable assets", async () => {
  const png = await sharp({
    create: { width: 1200, height: 120, channels: 4, background: "#184578" },
  })
    .png()
    .toBuffer();
  const logo = await snapshotVisaLogo(
    "data:image/png;base64," + png.toString("base64"),
  );
  assert.ok(logo);
  assert.ok(
    (await sharp(Buffer.from(logo.dataUrl.split(",")[1], "base64")).metadata())
      .width! <= 1024,
  );
  await assert.rejects(
    snapshotVisaLogo("http://127.0.0.1/private"),
    /branding_logo_local_required/,
  );
  await assert.rejects(
    snapshotVisaLogo("data:image/svg+xml;base64,PHN2Zy8+"),
    /branding_logo_invalid/,
  );
  const report = reportFixture();
  report.branding = {
    owner: "agency",
    ownerId: 78,
    name: "TEST Agency <script>",
    primaryColor: "#592B83",
    accentColor: "#A34D0D",
    logo,
  };
  const { snapshotHash: oldHash, ...body } = report;
  report.snapshotHash = visaHash(body);
  const html = visaReportHtml(report, "en");
  assert.match(html, /data:image\/png;base64/);
  assert.match(html, /--brand:#592B83/);
  assert.match(html, /TEST Agency &lt;script&gt;/);
  assert.doesNotMatch(html, /<script|src="https?:/);
  const changed = structuredClone(report);
  changed.branding!.logo!.sha256 = "0".repeat(64);
  const { snapshotHash: ignored, ...changedBody } = changed;
  changed.snapshotHash = visaHash(changedBody);
  assert.throws(() => visaReportHtml(changed, "en"), /report_integrity/);
  const historical = structuredClone(report);
  delete historical.presentationVersion;
  delete historical.branding;
  const { snapshotHash: ignored2, ...historicalBody } = historical;
  historical.snapshotHash = visaHash(historicalBody);
  assert.match(visaReportHtml(historical, "en"), /class="hero"/);
  assert.doesNotMatch(visaReportHtml(historical, "en"), /score-dashboard|<img/);
  const { state, catalog, application } = workflowFixture();
  const item = activateVisaCase(state, catalog, application, admin, now);
  item.application.agentActorId = 980201;
  const query = async (sql: string, args?: unknown[]) => {
    assert.match(sql, /FROM agents WHERE user_id=\$1/);
    assert.deepEqual(args, [980201]);
    return {
      rows: [
        {
          id: 78,
          name: "TEST Agency",
          logo: null,
          primary: "#592B83",
          accent: "#A34D0D",
        },
      ],
    };
  };
  const selected = await resolveVisaReportBranding(
    { query } as unknown as PoolClient,
    item,
  );
  assert.equal(selected.owner, "agency");
  assert.equal(selected.ownerId, 78);
  assert.equal(selected.primaryColor, "#592B83");
  await assert.rejects(
    resolveVisaReportBranding(
      { query: async () => ({ rows: [] }) } as unknown as PoolClient,
      item,
    ),
    /branding_owner_unavailable/,
  );
});
test("real network-isolated Chromium renders EN/TR/AR/ZH and long multipage reports", async () => {
  const dir = "output/pdf/visa-workflow";
  await mkdir(dir, { recursive: true });
  for (const locale of ["en", "tr", "ar", "zh"]) {
    const report = reportFixture();
    const bytes = await renderVisaReportPdf(report, locale);
    const pdf = await PDFDocument.load(bytes);
    assert.ok(pdf.getPageCount() >= 1 && pdf.getPageCount() <= 20);
    assert.ok(bytes.length < 2097152);
    await writeFile(`${dir}/TEST-completed-${locale}.pdf`, bytes);
    await writeFile(
      `${dir}/TEST-completed-${locale}.html`,
      visaReportHtml(report, locale),
    );
  }
  const long = reportFixture(true),
    bytes = await renderVisaReportPdf(long, "en");
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() > 2);
  assert.ok(pdf.getPageCount() <= 20);
  await writeFile(`${dir}/TEST-preliminary-long-en.pdf`, bytes);
  await writeFile(
    `${dir}/TEST-preliminary-long-en.html`,
    visaReportHtml(long, "en"),
  );
});
