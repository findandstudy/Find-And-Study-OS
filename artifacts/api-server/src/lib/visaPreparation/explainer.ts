import { z } from "zod/v4";
import {
  publishedVisaVersion,
  visaWorkflowLabels,
  type VisaCatalog,
  type VisaCase,
} from "@workspace/api-zod";
import { assessVisaCase, currentVisaRules } from "./workflow";
import { VisaPreparationError } from "./catalog";

export function visaHelpPayload(
  catalog: VisaCatalog,
  item: VisaCase,
  requirementCode: string,
  locale: string,
  now: string,
) {
  if (!visaWorkflowLabels[locale])
    throw new VisaPreparationError(400, "unsupported_language");
  const assessment = assessVisaCase(catalog, item, now),
    { route, instruction } = currentVisaRules(catalog, item, now.slice(0, 10));
  const requirement = route.data.requirements.find(
      (row) => row.code === requirementCode,
    ),
    check = assessment.checks.find((row) => row.code === requirementCode);
  if (!requirement || !check)
    throw new VisaPreparationError(404, "unknown_requirement");
  const source = publishedVisaVersion(catalog.sources[requirement.sourceCode]);
  if (!source?.data.text)
    throw new VisaPreparationError(422, "source_text_required");
  // Deliberate minimisation: no student name/ID, application identifiers,
  // contact information, finances, passport, raw file, secret or signed URL.
  return {
    schemaVersion: 1,
    locale,
    inputHash: assessment.inputHash,
    requirement: {
      code: requirement.code,
      name: requirement.name,
      condition: requirement.condition,
      state: check.state,
    },
    source: {
      code: requirement.sourceCode,
      url: source.data.url,
      text: source.data.text.slice(0, 12000),
      version: source.version,
    },
    style: {
      tone: instruction.data.tone,
      directions: instruction.data.directions,
      version: instruction.version,
    },
  };
}
export type VisaHelpPayload = ReturnType<typeof visaHelpPayload>;
const explanation = z
  .object({
    requirementCode: z.string(),
    sourceCode: z.string(),
    explanation: z.string().trim().min(1).max(700),
    quote: z.string().trim().min(10).max(400),
  })
  .strict();
export function parseVisaExplanation(raw: string, payload: VisaHelpPayload) {
  let value: z.infer<typeof explanation>;
  try {
    value = explanation.parse(
      JSON.parse(raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")),
    );
  } catch {
    throw new VisaPreparationError(502, "invalid_ai_explanation");
  }
  if (
    value.requirementCode !== payload.requirement.code ||
    value.sourceCode !== payload.source.code ||
    !payload.source.text.includes(value.quote) ||
    /%|\bguarantee\b|\bprobability\b|visa.{0,40}(?:approved|success|certain)/i.test(
      value.explanation,
    )
  )
    throw new VisaPreparationError(502, "invalid_ai_explanation");
  return {
    text: value.explanation,
    quote: value.quote,
    sourceCode: value.sourceCode,
  };
}
export function simulateVisaExplanation(payload: VisaHelpPayload) {
  return {
    text: payload.requirement.name + ": " + payload.source.text.slice(0, 300),
    quote: payload.source.text.slice(0, 300),
    sourceCode: payload.source.code,
  };
}
