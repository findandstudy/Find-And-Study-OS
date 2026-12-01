import { existsSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { visaWorkflowLabels, VISA_SCORE_COLORS, VISA_TOPIC_COLORS, VISA_REPORT_TOPICS, VISA_CONTROL_KEYS, buildVisaTopicScores, visaAssessmentSections, type VisaCaseReport } from "@workspace/api-zod";
import { renderContractHtmlToPdf } from "../contractPdf";
import { tryWithRenderLock } from "../renderLock";
import { VisaPreparationError } from "./catalog";
import { visaHash } from "./workflow";
import { validateContractLogoSnapshot } from "../contractPdfAssets";
import { visaReportGuidance } from "./reportGuidance";
import { visaBoardingReportHtml } from "./reportBoarding";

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
  const topical = [9, 10, 11].includes(report.presentationVersion ?? 0);
  const scaled = report.presentationVersion === 8 || topical;
  if (topical) {
    const expected = buildVisaTopicScores(report.assessment.checks);
    if (report.assessment.policy !== "TEST-SCORE-4-TOPICS95-MEAN" ||
      report.assessment.checks.some(check => !check.topic || !VISA_REPORT_TOPICS.includes(check.topic) || !check.controls || Object.values(check.controls).length !== 4 || VISA_CONTROL_KEYS.some(key => typeof check.controls![key] !== "boolean")) ||
      visaHash(expected) !== visaHash(report.assessment.topics))
      throw new VisaPreparationError(409, "report_integrity");
  }
  if (scaled) {
    const values=visaAssessmentSections(report.assessment).map(([,score])=>score);
    if(values.length!==4||values.some(n=>!Number.isInteger(n)||n<0||n>95)||report.assessment.total!==values.reduce((a,b)=>a+b,0)/4)
      throw new VisaPreparationError(409,"report_integrity");
  }
  if ([10, 11].includes(report.presentationVersion ?? 0)) return visaBoardingReportHtml(report, locale);
  const scoreText=(value:number)=>scaled?new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(value):String(value);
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
  const policyText=label("policy")+(scaled?" "+label(topical ? "topicMethod" : "scoreMethod"):"");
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
  <h2>${label("score")}</h2><p class="score">${scoreText(report.assessment.total)}/100</p><p>${policyText}</p>
  <table><tbody>${visaAssessmentSections(report.assessment)
    .map(
      ([key, score]) => `<tr><td>${label(key)}</td><td>${scoreText(score)}/100</td></tr>`,
    )
    .join("")}</tbody></table>
  <p class="meta">${escape(report.assessment.policy)} · ${label("routeLabel")} v${report.assessment.routeVersion} · ${label("instructionsLabel")} v${report.assessment.instructionVersion}</p>
  <h2>${label("status")}</h2><table><thead><tr><th>${label("documentName")}</th><th>${label("status")}</th><th>${label("source")}</th></tr></thead><tbody>${rows}</tbody></table>
  <h2>${label("steps")}</h2><ol>${report.steps.map((step) => `<li><strong>${escape(step.name)}</strong><p>${escape(step.description)}</p><small>${escape(step.sourceCode)}</small></li>`).join("")}</ol>
  <h2>${label("source")}</h2>${report.sources.map((source) => `<div class="source"><strong>${escape(source.institution)}</strong> · ${escape(source.code)} · v${source.version} · ${escape(source.checkedOn)}<br><a href="${escape(source.url)}">${escape(source.url)}</a></div>`).join("")}
  <p class="meta">${label("language")}: ${escape(report.sourceLanguage)} → ${escape(locale)}</p>
  <p><a href="${statusUrl}">${label("current")}</a></p><footer class="footer">${escape(report.reference)} · ${escape(report.createdAt.slice(0, 10))} · TEST</footer>
  </body></html>`;
  if (![2, 3, 4, 5, 6, 7, 8, 9].includes(report.presentationVersion ?? 0)) return html;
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
  let summary = `<section class="score-dashboard">
    <div class="overall"><div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="51" fill="none" stroke="#e5ebf3" stroke-width="9"/><circle cx="60" cy="60" r="51" fill="none" stroke="${primary}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${total * 3.2044} 320.44" transform="rotate(-90 60 60)"/></svg><div class="ring-value">${scoreText(total)}<small>/100</small></div></div><div><h2>${label("score")}</h2><p class="meta">${policyText}</p></div></div>
    <div class="area-grid">${visaAssessmentSections(report.assessment)
      .map(
        ([key, score], index) =>
          `<div class="area-card"><div class="area-heading"><span class="area-index">0${index + 1}</span><strong>${scoreText(numeric(score))}<small>/100</small></strong></div><p>${label(key)}</p><div class="track"><div style="width:${numeric(score)}%;background:${index % 2 ? accent : primary}"></div></div></div>`,
      )
      .join("")}</div></section>`;
  if ([4, 5, 6, 7, 8, 9].includes(report.presentationVersion ?? 0)) {
    const mix = (a: string, b: string) =>
      "#" +
      [1, 3, 5]
        .map((offset) =>
          Math.round(
            (parseInt(a.slice(offset, offset + 2), 16) +
              parseInt(b.slice(offset, offset + 2), 16)) /
              2,
          )
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    const colors = topical ? Object.values(VISA_TOPIC_COLORS) : scaled ? [VISA_SCORE_COLORS.completeness, VISA_SCORE_COLORS.currency, VISA_SCORE_COLORS.consistency, VISA_SCORE_COLORS.requirements] : [
      primary,
      accent,
      mix(accent, "#059669"),
      mix(primary, "#a855f7"),
    ];
    const keys = topical ? VISA_REPORT_TOPICS : [
      "completeness",
      "currency",
      "consistency",
      "requirements",
    ] as const;
    const areas = keys.map((key, index) => ({
      key,
      score: numeric(visaAssessmentSections(report.assessment).find(([section]) => section === key)![1]),
      color: colors[index],
      radius: 98 - index * 22,
    }));
    summary = `<section class="score-dashboard nested-dashboard">
      <div class="nested-breakdown"><div class="nested-chart"><svg viewBox="0 0 240 240" aria-hidden="true">${areas
        .map((area) => {
          const circumference = 2 * Math.PI * area.radius;
          return `<circle cx="120" cy="120" r="${area.radius}" fill="none" stroke="${area.color}" stroke-opacity=".10" stroke-width="15"/>${area.score > 0 ? `<circle class="area-ring" data-area="${area.key}" cx="120" cy="120" r="${area.radius}" fill="none" stroke="${area.color}" stroke-width="15" stroke-linecap="round" stroke-dasharray="${(area.score * circumference) / 100} ${circumference}" transform="rotate(-90 120 120)"/>` : ""}`;
        })
        .join(
          "",
        )}<circle cx="120" cy="120" r="14" fill="${scaled ? VISA_SCORE_COLORS.overall : primary}" fill-opacity=".06"/><circle cx="120" cy="120" r="4" fill="${scaled ? VISA_SCORE_COLORS.overall : primary}"/></svg></div>
      <div class="nested-legend">${areas.map((area, index) => `<div class="legend-row"><span class="legend-dot" style="background:${area.color}"></span><div class="legend-label"><small>0${index + 1}</small><span>${label(area.key)}</span></div><strong>${scoreText(area.score)}<small>/100</small></strong></div>`).join("")}</div></div>
      <div class="overall-result"><div><h2>${label("score")}</h2><p class="meta">${policyText}</p></div><div class="overall-number">${scoreText(total)}<small>/100</small></div></div></section>`;
  }
  const newHeader = `<header class="report-header"><div class="brand-lockup">${logo ? `<img class="report-logo" src="${escape(logo.dataUrl)}" alt="${escape(brand?.name || report.brand)}"/>` : `<div class="brand">${escape(brand?.name || report.brand)}</div>`}</div><div class="report-meta"><strong>${escape(report.createdAt.slice(0, 10))}</strong><br><span>v${report.version}</span></div></header><section class="report-title"><div class="title-mark"></div><div><h1>${title}</h1><p class="meta">${escape(report.reference)}</p></div></section>`;
  // Static CSS/SVG only: no JS, canvas, third-party fonts or render-time network.
  const styles = `<style>
    :root{--brand:${primary};--accent:${accent}}body{color:#17283e}h2{color:var(--brand)}
    .report-header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e0e7ef;padding-bottom:16px;gap:20px}.brand-lockup{max-width:72%}.report-logo{display:block;max-width:220px;max-height:65px;object-fit:contain}.brand{color:var(--brand)}.report-meta{text-align:end;color:#64748b;font-size:10px}.report-title{display:flex;gap:13px;align-items:center;padding:20px 0 8px}.title-mark{width:5px;height:49px;background:var(--accent);border-radius:8px}.report-title h1{color:var(--brand);margin:0 0 4px}.notice{font-size:9px;background:#f7f9fc}.identity{margin-bottom:15px}.score-dashboard{break-inside:avoid;border:1px solid #e0e7ef;border-radius:16px;padding:17px;background:#fafcfe;margin:16px 0}.overall{display:flex;align-items:center;gap:20px;padding-bottom:17px;border-bottom:1px solid #e0e7ef}.overall h2{font-size:16px;margin:0 0 7px}.overall .meta{max-width:300px}.ring{position:relative;flex:0 0 110px;width:110px;height:110px}.ring svg{width:110px;height:110px}.ring-value{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:800;color:var(--brand);direction:ltr}.ring-value small{font-size:11px;margin:9px 0 0 3px}.area-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding-top:14px}.area-card{background:white;border:1px solid #e6ebf2;border-radius:10px;padding:12px}.area-heading{display:flex;justify-content:space-between;align-items:center;direction:ltr}.area-index{font-size:10px;color:#72829a}.area-heading strong{font-size:20px;color:var(--brand)}.area-heading small{font-size:10px;font-weight:400}.area-card p{font-weight:600;font-size:11px;margin:4px 0 10px}.track{height:5px;background:#e9eef5;border-radius:6px;overflow:hidden}.track div{height:5px;border-radius:6px}th{background:#eef2f7;color:var(--brand)}a{color:var(--brand)}.source{padding:9px 12px;border:1px solid #e3e9f1;border-radius:8px}.footer{border-top:1px solid #e0e7ef;padding-top:10px}
  ${[3, 4, 5, 6, 7, 8, 9].includes(report.presentationVersion ?? 0) ? "li{break-inside:avoid;margin-bottom:8px}" : ""}
  ${[4, 5, 6, 7, 8, 9].includes(report.presentationVersion ?? 0) ? `.nested-dashboard{padding:20px;background:#fafcfe}.nested-breakdown{display:flex;align-items:center;gap:24px}.nested-chart{width:225px;flex:0 0 225px;direction:ltr}.nested-chart svg{display:block;width:225px;height:225px}.nested-legend{flex:1;min-width:0}.legend-row{display:flex;align-items:center;gap:10px;border-bottom:1px solid #e4eaf2;padding:13px 0;break-inside:avoid}.legend-row:last-child{border:0}.legend-dot{width:9px;height:9px;border-radius:50%;flex:0 0 9px}.legend-label{flex:1;min-width:0}.legend-label small{display:block;font-size:8px;letter-spacing:1px;color:#7a879b}.legend-label span{font-size:11px;font-weight:600}.legend-row strong{font-size:23px;white-space:nowrap;color:var(--brand);direction:ltr}.legend-row strong small{font-size:9px;font-weight:400;margin-inline-start:2px}.overall-result{display:flex;justify-content:space-between;align-items:center;gap:20px;margin-top:15px;padding:17px 17px 12px;border-top:1px solid #dce5ef;background:white;border-radius:10px}.overall-result h2{font-size:15px;margin:0 0 5px}.overall-result .meta{font-size:9px;max-width:300px}.overall-number{font-size:47px;font-weight:800;color:var(--brand);line-height:1.2;white-space:nowrap;direction:ltr}.overall-number small{font-size:12px;font-weight:500;color:#72829a;margin-inline-start:3px}` : ""}
  ${scaled ? `.overall-number{color:${VISA_SCORE_COLORS.overall}}.overall-result{border-top:3px solid ${VISA_SCORE_COLORS.overall}}` : ""}
  </style>`;
  let rendered = html
    .replace("</head>", styles + "</head>")
    .replace(/<header class="hero">[\s\S]*?<\/header>/, () => newHeader)
    .replace(
      /<h2>[^<]*<\/h2><p class="score">[\s\S]*?<\/tbody><\/table>/,
      () => summary,
    );
  if ([5, 6, 7, 8, 9].includes(report.presentationVersion ?? 0)) {
    const guidance = visaReportGuidance(report, locale);
    rendered = rendered
      .replace(
        /(<section class="identity">[\s\S]*?<\/section>)/,
        (_match, identity) => identity + guidance.introduction,
      )
      .replace(
        /<h2>[^<]*<\/h2><table><thead>[\s\S]*?<\/tbody><\/table>/,
        () => guidance.actions,
      )
      .replace(
        "</head>",
        `<style>.student-welcome{background:#fffaf2;border-inline-start:4px solid var(--accent);border-radius:10px;padding:14px 17px;margin:15px 0;break-inside:avoid}.student-welcome h2{margin:0 0 8px;font-size:16px}.student-greeting{font-weight:700}.student-welcome p{margin:7px 0}.student-action{break-inside:avoid;border:1px solid #e3e6eb;border-radius:11px;padding:13px 15px;margin:10px 0;background:#fffdfa}.action-title{display:flex;align-items:flex-start;gap:12px;justify-content:space-between}.action-title h3{font-size:12px;line-height:1.4;margin:0 0 7px;color:var(--brand);max-width:80%}.action-status{font-size:9px;white-space:nowrap;border:1px solid #dce3ec;border-radius:10px;padding:2px 7px;color:#5b6473}.student-action p{margin:5px 0 9px}.action-ready{background:#f5faf7}.source-explanation{border-top:1px solid #e1e8ed;padding-top:8px}blockquote{border-inline-start:2px solid #d5dfeb;margin:8px 0;padding-inline-start:10px;color:#566477;font-size:9px}</style></head>`,
      );
  }
  if ([6, 7, 8, 9].includes(report.presentationVersion ?? 0)) {
    rendered = rendered
      .replace(
        "</head>",
        `<style>.student-action{padding:10px 13px;margin:8px 0}.student-action p{margin:4px 0 7px}.source{padding:7px 10px;margin:6px 0}.report-closing{break-inside:avoid}</style></head>`,
      )
      .replace(
        /(<p class="meta">[^<]* → [^<]*<\/p>\s*<p>[\s\S]*?<footer class="footer">[\s\S]*?<\/footer>)/,
        (_match, closing) => `<div class="report-closing">${closing}</div>`,
      );
  }
  if ([7, 8].includes(report.presentationVersion ?? 0)) {
    const checklist = `<section class="document-checklist"><h2>${label("checklist")}</h2><table><thead><tr><th>${label("documentName")}</th><th>${label("status")}</th><th>${label("source")}</th></tr></thead><tbody>${report.assessment.checks.map(check => `<tr><td><span class="check-square ${check.state === "verified" ? "check-ready" : ""}">${check.state === "verified" ? "✓" : ""}</span> ${escape(check.name.length > (report.assessment.checks.length > 40 ? 64 : 160) ? check.name.slice(0, report.assessment.checks.length > 40 ? 61 : 157) + "…" : check.name)} <small>· ${escape(check.code)}</small></td><td>${stateLabel(check.state)}</td><td><small>${escape(check.sourceCode)}</small></td></tr>`).join("")}</tbody></table></section>`;
    // Snapshot-only: no live catalog lookup can silently change a downloaded report.
    rendered = rendered.replace('<section class="student-actions">', checklist + '<section class="student-actions">')
      .replace('</head>', '<style>.document-checklist{margin:18px 0}.document-checklist th:first-child{width:58%}.document-checklist td,.document-checklist th{padding:3px 5px;font-size:9px;line-height:1.25}.check-square{display:inline-block;width:12px;height:12px;line-height:10px;text-align:center;border:1px solid #94a3b8;border-radius:2px;vertical-align:middle;color:var(--brand);font-weight:bold}.check-ready{background:#eef7f1;border-color:#39916a}</style></head>');
  }
  if (topical) rendered = rendered.replace("</head>", `<style>.topic-actions{margin:22px 0}.topic-actions h2{break-after:avoid}.topic-actions h2 small{font-size:12px}.topic-controls,.control-checks{display:flex;flex-wrap:wrap;gap:5px 12px;padding:7px 0;font-size:9px;color:#52647d}.topic-controls{background:#f4f7fb;padding:9px;border-radius:8px;break-after:avoid}.control-checks span{white-space:nowrap}.topic-actions .student-action{margin:6px 0;padding:9px 12px}</style></head>`);
  return rendered;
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
      if (pdf.getPageCount() > 20) {
        console.warn("[VISA_PDF] page budget exceeded", pdf.getPageCount(), locale);
        throw new VisaPreparationError(422, "report_limit");
      }
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      pdf.getPages().forEach((page, index) => {
        page.drawText([10, 11].includes(report.presentationVersion ?? 0) ? `${String(index + 1).padStart(2,"0")} / ${String(pdf.getPageCount()).padStart(2,"0")}` : `${index + 1} / ${pdf.getPageCount()}`, {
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
