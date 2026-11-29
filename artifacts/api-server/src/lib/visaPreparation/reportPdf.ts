import { existsSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { visaWorkflowLabels, type VisaCaseReport } from "@workspace/api-zod";
import { renderContractHtmlToPdf } from "../contractPdf";
import { tryWithRenderLock } from "../renderLock";
import { VisaPreparationError } from "./catalog";
import { visaHash } from "./workflow";

const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
export function visaReportHtml(report: VisaCaseReport, locale: string): string {
  const labels = visaWorkflowLabels[locale];
  if (!labels) throw new VisaPreparationError(400, "unsupported_language");
  const { snapshotHash, ...snapshot } = report;
  if (visaHash(snapshot) !== snapshotHash)
    throw new VisaPreparationError(409, "report_integrity");
  const rtl = ["ar", "fa", "ur"].includes(locale),
    label = (key: string) => escape(labels[key] ?? labels.unknown);
  const stateLabel = (state: string) =>
    label(
      state === "not_applicable"
        ? "notApplicable"
        : state === "unresolved" || state === "unverified"
          ? "unknown"
          : state,
    );
  const title = label(
    report.kind === "completed" ? "completed" : "preliminary",
  );
  const rows = report.assessment.checks
    .map(
      (check) =>
        `<tr><td><strong>${escape(check.name)}</strong><br><small>${escape(check.code)}</small></td><td>${stateLabel(check.state)}${check.critical && check.state !== "verified" ? `<br><small>${label("document")}</small>` : ""}</td><td>${escape(check.sourceCode)}</td></tr>`,
    )
    .join("");
  const statusUrl =
    "https://staging.findandstudy.com/api/visa-preparation/workflow/reports/" +
    encodeURIComponent(report.applicationCode) +
    "/" +
    report.id +
    "/status";
  // Strict allowlist of report fields. No raw document, banking, passport,
  // contact, model prompt, signing evidence or session token is interpolated.
  return `<!doctype html><html lang="${escape(locale)}" dir="${rtl ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>${title}</title><style>
  @page{size:A4;margin:17mm 15mm 19mm}*{box-sizing:border-box}body{font-family:Arial,"Noto Sans","Noto Sans Arabic",sans-serif;color:#14233b;margin:0;font-size:11px;line-height:1.5}h1{font-size:24px;line-height:1.25;margin:8px 0}h2{font-size:16px;margin:16px 0 7px;break-after:avoid}p{margin:5px 0}.brand{font-size:18px;font-weight:800;letter-spacing:.2px}.hero{padding:16px;background:#153c78;color:#fff;border-radius:12px}.hero p{color:#e7efff}.notice{border:1px solid #ccd8e7;background:#f5f8fc;padding:10px;border-radius:9px;margin:12px 0}.score{font-size:24px;font-weight:800;color:#153c78}.identity{padding:10px 0;border-bottom:1px solid #dce3eb}.meta{font-size:10px;color:#52647d;word-break:break-word}table{width:100%;border-collapse:collapse;table-layout:fixed}thead{display:table-header-group}th,td{text-align:start;border-bottom:1px solid #dae2ed;padding:7px;vertical-align:top;word-break:break-word}th{background:#edf3fb;color:#153c78}tr{break-inside:avoid}th:first-child{width:49%}small{font-size:9px;color:#63748c}a{color:#154d9a;word-break:break-all}.source{break-inside:avoid;margin:7px 0}.footer{margin-top:12px;font-size:8px;color:#627089;max-width:85%}</style></head><body>
  <header class="hero"><div class="brand">Find And Study</div><h1>${title}</h1><p>${escape(report.reference)} · v${report.version} · ${escape(report.createdAt.slice(0, 10))}</p></header>
  <div class="notice">${label("notice")}</div>
  <section class="identity"><strong>${label("name")}: ${escape(report.name)}</strong><p>${escape(report.institution)} · ${escape(report.program)}</p></section>
  <h2>${label("score")}</h2><p class="score">${report.assessment.total}/100</p><p>${label("policy")}</p>
  <table><tbody>${Object.entries(report.assessment.areas)
    .map(
      ([key, score]) => `<tr><td>${label(key)}</td><td>${score}/100</td></tr>`,
    )
    .join("")}</tbody></table>
  <p class="meta">${escape(report.assessment.policy)} · ${label("routeLabel")} v${report.assessment.routeVersion} · ${label("instructionsLabel")} v${report.assessment.instructionVersion}</p>
  <h2>${label("status")}</h2><table><thead><tr><th>${label("documentName")}</th><th>${label("status")}</th><th>${label("source")}</th></tr></thead><tbody>${rows}</tbody></table>
  <h2>${label("steps")}</h2><ol>${report.steps.map((step) => `<li><strong>${escape(step.name)}</strong><p>${escape(step.description)}</p><small>${escape(step.sourceCode)}</small></li>`).join("")}</ol>
  <h2>${label("source")}</h2>${report.sources.map((source) => `<div class="source"><strong>${escape(source.institution)}</strong> · ${escape(source.code)} · v${source.version} · ${escape(source.checkedOn)}<br><a href="${escape(source.url)}">${escape(source.url)}</a></div>`).join("")}
  <p class="meta">${label("language")}: ${escape(report.sourceLanguage)} → ${escape(locale)}</p>
  <p><a href="${statusUrl}">${label("current")}</a></p><footer class="footer">${escape(report.reference)} · ${escape(report.createdAt.slice(0, 10))} · TEST</footer>
  </body></html>`;
}

export function renderVisaReportPdf(
  report: VisaCaseReport,
  locale: string,
): Promise<Uint8Array> {
  const html = visaReportHtml(report, locale);
  if (Buffer.byteLength(html) > 200000)
    throw new VisaPreparationError(422, "report_limit");
  const job = tryWithRenderLock(async () => {
    const { chromium } = await import("playwright-core");
    const executablePath =
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
      (process.platform === "win32"
        ? "C:/Program Files/Google/Chrome/Application/chrome.exe"
        : "/usr/bin/chromium");
    if (!existsSync(executablePath))
      throw new VisaPreparationError(503, "pdf_renderer_unavailable");
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      timeout: 15000,
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-background-networking",
        "--disable-extensions",
        "--disable-gpu",
      ],
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const context = await browser.newContext({
        javaScriptEnabled: false,
        serviceWorkers: "block",
      });
      const bytes = await Promise.race([
        renderContractHtmlToPdf(context, html),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new VisaPreparationError(503, "pdf_render_timeout")),
            20000,
          );
        }),
      ]);
      const pdf = await PDFDocument.load(bytes);
      if (pdf.getPageCount() > 20)
        throw new VisaPreparationError(422, "report_limit");
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      pdf.getPages().forEach((page, index) => {
        page.drawText(`${index + 1} / ${pdf.getPageCount()}`, {
          x: page.getWidth() - 65,
          y: 12,
          size: 8,
          font,
          color: rgb(0.35, 0.4, 0.48),
        });
      });
      pdf.setTitle(report.reference);
      pdf.setSubject("TEST visa preparation - no visa outcome prediction");
      const result = await pdf.save();
      if (result.length > 2097152)
        throw new VisaPreparationError(422, "report_limit");
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      await browser.close().catch(() => {});
    }
  });
  if (!job) throw new VisaPreparationError(503, "pdf_render_busy");
  return job;
}
