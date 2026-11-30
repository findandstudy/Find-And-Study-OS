import { visaWorkflowLabels, type VisaCaseReport } from "@workspace/api-zod";
import { guidanceCopy, guidanceKeys } from "./reportGuidanceCopy";
import { VisaPreparationError } from "./catalog";

const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );

/** Pure presentation of frozen findings and approved rule conditions.
 * No model, web search, score changes or inferred visa eligibility. */
export function visaReportGuidance(report: VisaCaseReport, locale: string) {
  const copy = guidanceCopy[locale],
    labels = visaWorkflowLabels[locale];
  if (!copy || copy.length !== guidanceKeys.length || !labels)
    throw new VisaPreparationError(400, "unsupported_language");
  const text = (
    key: (typeof guidanceKeys)[number],
    values: Record<string, string | number> = {},
  ) =>
    escape(copy[guidanceKeys.indexOf(key)]).replace(
      /\{([a-z]+)\}/g,
      (_match, field: string) => escape(values[field] ?? ""),
    );
  const checks = report.assessment.checks;
  const open = checks.filter(
    (check) => check.critical && check.state !== "verified",
  ).length;
  const introduction = `<section class="student-welcome"><h2>${text("summaryTitle")}</h2><p class="student-greeting">${text("hello", { name: report.name })}</p><p>${text("summary", { ready: checks.filter((check) => check.state === "verified").length, open })}</p><p>${text("care")}</p></section>`;
  const ordered = [...checks].sort(
    (a, b) =>
      Number(b.critical && b.state !== "verified") -
      Number(a.critical && a.state !== "verified"),
  );
  const actions = `<section class="student-actions"><h2>${text("next")}</h2>${ordered
    .map((check) => {
      const guidance = report.guidance?.requirements.find(
        (row) => row.code === check.code,
      );
      const document =
        [6, 7, 8].includes(report.presentationVersion ?? 0) ? `“${check.name}”` : check.name;
      let advice: string;
      if (check.state === "verified") advice = text("ready");
      else if (check.state === "optional" || check.state === "not_applicable")
        advice = escape(
          labels[check.state === "optional" ? "optional" : "notApplicable"],
        );
      else if (
        check.requirement === "conditional" &&
        guidance?.condition &&
        guidance.conditionDecision === "unknown"
      )
        advice = text("condition", {
          document,
          condition:
            [6, 7, 8].includes(report.presentationVersion ?? 0)
              ? guidance.condition.trim().replace(/[.!?。！？।]+$/u, "")
              : guidance.condition,
        });
      else
        advice = text(
          check.state === "missing" || check.state === "unreadable"
            ? "gather"
            : check.state === "expired"
              ? "refresh"
              : check.state === "conflicting"
                ? "clarify"
                : "pending",
          { document },
        );
      const explanation = guidance?.explanation;
      const extra =
        explanation?.locale === locale &&
        explanation.sourceCode === check.sourceCode
          ? `<p class="source-explanation">${escape(explanation.text)}</p><blockquote>${escape(explanation.quote)}</blockquote>`
          : "";
      return `<article class="student-action ${check.state === "verified" ? "action-ready" : ""}"><div class="action-title"><h3>${escape(check.name)}</h3><span class="action-status">${escape(labels[check.state === "unresolved" ? "unknown" : check.state === "not_applicable" ? "notApplicable" : check.state])}</span></div><p>${advice}</p>${extra}<small>${escape(labels.source)}: ${escape(check.sourceCode)} · ${escape(check.code)}</small></article>`;
    })
    .join("")}</section>`;
  return { introduction, actions };
}
