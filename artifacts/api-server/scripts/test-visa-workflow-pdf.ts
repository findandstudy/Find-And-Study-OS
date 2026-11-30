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
import {
  guidanceCopy,
  guidanceKeys,
} from "../src/lib/visaPreparation/reportGuidanceCopy";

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
  const report = createVisaReport(
    catalog,
    item,
    student,
    long ? "preliminary" : "completed",
    now,
  );
  // Keep coverage for immutable v8 rendering; v9 is exercised separately.
  report.presentationVersion = 8;
  report.assessment.policy = "TEST-SCORE-3-AREAS95-MEAN";
  delete report.assessment.topics;
  report.assessment.checks.forEach(check => { delete check.topic; delete check.controls; });
  report.assessment.total = Object.values(report.assessment.areas).reduce((sum, score) => sum + score, 0) / 4;
  const { snapshotHash, ...snapshot } = report;
  report.snapshotHash = visaHash(snapshot);
  return report;
}
test("all supported report locales share the same frozen assessment and expose no sensitive or executable fields", () => {
  const report = reportFixture(),
    hash = visaHash(report.assessment);
  assert.equal(Object.keys(visaWorkflowLabels).length, 23);
  for (const locale of Object.keys(visaWorkflowLabels)) {
    const html = visaReportHtml(report, locale);
    assert.ok(html.includes(visaWorkflowLabels[locale]!.policy!));
    assert.ok(html.includes(`<strong>${new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(95)}<small>/100</small>`));
    assert.ok(html.includes(`class="overall-number">${new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(95)}<small>`));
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
test("new checklist uses frozen findings, escapes document content and leaves historic presentation unchanged", () => {
  const report=reportFixture();
  assert.equal(report.presentationVersion,8);
  report.assessment.checks[0]!.name='TEST <script>alert(1)</script>';
  const {snapshotHash,...snapshot}=report;report.snapshotHash=visaHash(snapshot);
  for(const locale of Object.keys(visaWorkflowLabels)){
    const html=visaReportHtml(report,locale);
    assert.match(html,/class="document-checklist"/);
    assert.ok(html.includes(visaWorkflowLabels[locale]!.checklist!));
    assert.match(html,/TEST &lt;script&gt;/);
    assert.doesNotMatch(html,/<script>/);
  }
  const historic={...report,presentationVersion:6 as const};
  const {snapshotHash:oldHash,...oldSnapshot}=historic;historic.snapshotHash=visaHash(oldSnapshot);
  assert.doesNotMatch(visaReportHtml(historic,'en'),/class="document-checklist"/);
});

test("nested rings preserve distinct area values, zero stays empty and overall follows the breakdown", () => {
  const report = reportFixture();
  report.assessment.areas = {
    completeness: 80,
    currency: 55,
    consistency: 30,
    requirements: 0,
  };
  report.assessment.total = 41.25;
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
  assert.match(html, /class="overall-number">41\.25<small>/);
  assert.ok(
    html.indexOf('class="nested-breakdown"') <
      html.indexOf('class="overall-result"'),
  );
});

test("warm guidance has all locales, gives source-bound actions and never completes an unknown condition", () => {
  assert.deepEqual(
    Object.keys(guidanceCopy).sort(),
    Object.keys(visaWorkflowLabels).sort(),
  );
  for (const copy of Object.values(guidanceCopy)) {
    assert.equal(copy.length, guidanceKeys.length);
    copy.forEach((text, index) =>
      assert.deepEqual(
        [...text.matchAll(/\{[a-z]+\}/g)].map((row) => row[0]).sort(),
        [...guidanceCopy.en[index].matchAll(/\{[a-z]+\}/g)]
          .map((row) => row[0])
          .sort(),
      ),
    );
  }
  const report = reportFixture();
  report.name = "TEST <script>$& student";
  report.assessment.checks.push({
    code: "TEST-CONDITION",
    name: "TEST parental permission",
    requirement: "conditional",
    sourceCode: "TEST-SOURCE",
    state: "unresolved",
    critical: true,
  });
  report.guidance!.requirements.push({
    code: "TEST-CONDITION",
    condition: "TEST applicant is under 18",
    conditionDecision: "unknown",
  });
  const { snapshotHash, ...snapshot } = report;
  report.snapshotHash = visaHash(snapshot);
  const html = visaReportHtml(report, "en");
  assert.match(html, /Hello TEST &lt;script&gt;\$&amp; student/);
  assert.match(
    html,
    /First confirm whether this condition applies: TEST applicant is under 18/,
  );
  assert.match(html, /do not need to upload it again/);
  assert.match(html, /1 verified, with 1 still needing attention/);
  assert.equal((html.match(/class="identity"/g) || []).length, 1);
  assert.doesNotMatch(
    html,
    /<script>|visa success|guaranteed approval|\{(?:name|ready|open|document|condition)\}/i,
  );
});

test("new reports freeze only current source-bound provider explanations, not stale or simulated help", () => {
  const { catalog, state, application } = workflowFixture();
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
  item.helpAttempts = [
    {
      id: "TEST-HELP",
      requirementCode: "TEST-IDENTITY",
      locale: "en",
      inputHash: item.submission!.inputHash,
      createdAt: now,
      status: "completed",
      mode: "simulation",
      text: "TEST simulated raw source",
      quote: "TEST source fixture.",
      sourceCode: "TEST-SOURCE",
    },
  ];
  const first = createVisaReport(catalog, item, student, "completed", now);
  assert.equal(first.guidance!.requirements[0].explanation, undefined);
  item.helpAttempts[0].mode = "synthetic_provider";
  item.helpAttempts[0].text =
    "TEST keep the verified identity document in your file.";
  const next = createVisaReport(catalog, item, student, "completed", now);
  assert.equal(item.reports.length, 2);
  assert.match(
    visaReportHtml(next, "en"),
    /TEST keep the verified identity document/,
  );
  assert.equal(first.guidance!.requirements[0].explanation, undefined);
  assert.equal(
    createVisaReport(catalog, item, student, "completed", now).id,
    next.id,
  );
  item.helpAttempts[0].inputHash = "stale";
  assert.equal(
    createVisaReport(catalog, item, student, "completed", now).id,
    first.id,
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
  const long = reportFixture(true);
  await writeFile(`${dir}/TEST-preliminary-long-en.html`, visaReportHtml(long, "en"));
  const bytes = await renderVisaReportPdf(long, "en");
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() > 2);
  assert.ok(pdf.getPageCount() <= 20);
  await writeFile(`${dir}/TEST-preliminary-long-en.pdf`, bytes);
  await writeFile(
    `${dir}/TEST-preliminary-long-en.html`,
    visaReportHtml(long, "en"),
  );
});
