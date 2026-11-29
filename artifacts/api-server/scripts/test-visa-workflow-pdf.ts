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
    assert.match(html, />100\/100</);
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
