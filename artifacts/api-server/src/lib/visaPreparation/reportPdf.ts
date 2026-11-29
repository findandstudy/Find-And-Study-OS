import { existsSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { visaWorkflowLabels, type VisaCaseReport } from "@workspace/api-zod";
import { renderContractHtmlToPdf } from "../contractPdf";
import { tryWithRenderLock } from "../renderLock";
import { VisaPreparationError } from "./catalog";
import { visaHash } from "./workflow";
import { validateContractLogoSnapshot } from "../contractPdfAssets";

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
  const html = `<!doctype html><html lang="${escape(locale)}" dir="${rtl ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>${title}</title><style>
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
  if (![2, 3].includes(report.presentationVersion ?? 0)) return html;
  const brand = report.branding;
  const color = (value: string | undefined, fallback: string) =>
    value && /^#[a-f0-9]{6}$/i.test(value) ? value : fallback;
  const configuredPrimary = color(brand?.primaryColor, "#153c78");
  const linear = (byte: number) => {
    const n = byte / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * linear(parseInt(configuredPrimary.slice(1, 3), 16)) +
    0.7152 * linear(parseInt(configuredPrimary.slice(3, 5), 16)) +
    0.0722 * linear(parseInt(configuredPrimary.slice(5, 7), 16));
  // Keep headings and the score legible even for a very pale brand palette.
  const primary =
    1.05 / (luminance + 0.05) >= 4.5 ? configuredPrimary : "#17283e";
  const accent = color(brand?.accentColor, "#2563eb");
  const logo =
    brand?.logo &&
    validateContractLogoSnapshot(brand.logo, brand.logo.sourceUrl);
  if (brand?.logo && !logo)
    throw new VisaPreparationError(409, "report_integrity");
  const numeric = (n: number) => {
    if (!Number.isFinite(n) || n < 0 || n > 100)
      throw new VisaPreparationError(409, "report_integrity");
    return n;
  };
  const total = numeric(report.assessment.total);
  const summary = `<section class="score-dashboard">
    <div class="overall"><div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="51" fill="none" stroke="#e5ebf3" stroke-width="9"/><circle cx="60" cy="60" r="51" fill="none" stroke="${primary}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${total * 3.2044} 320.44" transform="rotate(-90 60 60)"/></svg><div class="ring-value">${total}<small>/100</small></div></div><div><h2>${label("score")}</h2><p class="meta">${label("policy")}</p></div></div>
    <div class="area-grid">${Object.entries(report.assessment.areas)
      .map(
        ([key, score], index) =>
          `<div class="area-card"><div class="area-heading"><span class="area-index">0${index + 1}</span><strong>${numeric(score)}<small>/100</small></strong></div><p>${label(key)}</p><div class="track"><div style="width:${numeric(score)}%;background:${index % 2 ? accent : primary}"></div></div></div>`,
      )
      .join("")}</div></section>`;
  const newHeader = `<header class="report-header"><div class="brand-lockup">${logo ? `<img class="report-logo" src="${escape(logo.dataUrl)}" alt="${escape(brand?.name || report.brand)}"/>` : `<div class="brand">${escape(brand?.name || report.brand)}</div>`}</div><div class="report-meta"><strong>${escape(report.createdAt.slice(0, 10))}</strong><br><span>v${report.version}</span></div></header><section class="report-title"><div class="title-mark"></div><div><h1>${title}</h1><p class="meta">${escape(report.reference)}</p></div></section>`;
  // Static CSS/SVG only: no JS, canvas, third-party fonts or render-time network.
  const styles = `<style>
    :root{--brand:${primary};--accent:${accent}}body{color:#17283e}h2{color:var(--brand)}
    .report-header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e0e7ef;padding-bottom:16px;gap:20px}.brand-lockup{max-width:72%}.report-logo{display:block;max-width:220px;max-height:65px;object-fit:contain}.brand{color:var(--brand)}.report-meta{text-align:end;color:#64748b;font-size:10px}.report-title{display:flex;gap:13px;align-items:center;padding:20px 0 8px}.title-mark{width:5px;height:49px;background:var(--accent);border-radius:8px}.report-title h1{color:var(--brand);margin:0 0 4px}.notice{font-size:9px;background:#f7f9fc}.identity{margin-bottom:15px}.score-dashboard{break-inside:avoid;border:1px solid #e0e7ef;border-radius:16px;padding:17px;background:#fafcfe;margin:16px 0}.overall{display:flex;align-items:center;gap:20px;padding-bottom:17px;border-bottom:1px solid #e0e7ef}.overall h2{font-size:16px;margin:0 0 7px}.overall .meta{max-width:300px}.ring{position:relative;flex:0 0 110px;width:110px;height:110px}.ring svg{width:110px;height:110px}.ring-value{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:800;color:var(--brand);direction:ltr}.ring-value small{font-size:11px;margin:9px 0 0 3px}.area-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding-top:14px}.area-card{background:white;border:1px solid #e6ebf2;border-radius:10px;padding:12px}.area-heading{display:flex;justify-content:space-between;align-items:center;direction:ltr}.area-index{font-size:10px;color:#72829a}.area-heading strong{font-size:20px;color:var(--brand)}.area-heading small{font-size:10px;font-weight:400}.area-card p{font-weight:600;font-size:11px;margin:4px 0 10px}.track{height:5px;background:#e9eef5;border-radius:6px;overflow:hidden}.track div{height:5px;border-radius:6px}th{background:#eef2f7;color:var(--brand)}a{color:var(--brand)}.source{padding:9px 12px;border:1px solid #e3e9f1;border-radius:8px}.footer{border-top:1px solid #e0e7ef;padding-top:10px}
  ${report.presentationVersion === 3 ? "li{break-inside:avoid;margin-bottom:8px}" : ""}
  </style>`;
  return html
    .replace("</head>", styles + "</head>")
    .replace(/<header class="hero">[\s\S]*?<\/header>/, newHeader)
    .replace(
      /<h2>[^<]*<\/h2><p class="score">[\s\S]*?<\/tbody><\/table>/,
      summary,
    );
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
