import { randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type {
  VisaCase,
  VisaCatalog,
  VisaWorkflowActor,
} from "@workspace/api-zod";
import { VisaPreparationError } from "./catalog";
import {
  assessVisaCase,
  currentVisaRules,
  visaHash,
  visaInputSnapshot,
} from "./workflow";

export const VISA_SYNTHETIC_EVALUATOR = "TEST-KNOWN-ANSWER-1" as const;
type Job = NonNullable<VisaCase["evaluations"]>[number];
/** Deterministic known-answer documents for staging acceptance tests, not an
 * OCR/AI accuracy claim. No real file is sent to a model or inferred verified.
 * Unknown byte hashes stay unverified. Source/rule/application changes change
 * the fixture hash, so old test files cannot satisfy a new official rule set. */
export async function visaKnownAnswerPdf(
  contextHash: string,
  requirementCode: string,
  condition: boolean | "unknown" = "unknown",
) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date("2026-01-01T00:00:00Z"));
  pdf.setModificationDate(new Date("2026-01-01T00:00:00Z"));
  pdf.setProducer(VISA_SYNTHETIC_EVALUATOR);
  pdf.setCreator("Find And Study TEST");
  const font = await pdf.embedFont(StandardFonts.Helvetica),
    page = pdf.addPage([595, 842]);
  [
    "TEST ONLY - NO LEGAL EFFECT",
    VISA_SYNTHETIC_EVALUATOR,
    requirementCode,
    "Context: " + contextHash,
    "Conditional fixture result: " + String(condition),
    "Synthetic evidence fixture. No real student data.",
    "Not a passport, admission, bank or visa document.",
  ].forEach((text, index) =>
    page.drawText(text, { x: 35, y: 785 - index * 28, font, size: 12 }),
  );
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
export function visaEvaluationContext(
  catalog: VisaCatalog,
  item: VisaCase,
  today: string,
) {
  const { route, instruction } = currentVisaRules(catalog, item, today);
  return visaHash({
    application: {
      ...item.application,
      contacts: undefined,
      stageKey: undefined,
      trigger: undefined,
    },
    route: route.data,
    version: route.version,
    sources: route.sourceVersions,
    instruction: instruction.version,
    policy: VISA_SYNTHETIC_EVALUATOR,
  });
}
export function beginVisaEvaluation(
  catalog: VisaCatalog,
  item: VisaCase,
  actor: VisaWorkflowActor,
  now: string,
  policy: Job["policy"] = VISA_SYNTHETIC_EVALUATOR,
) {
  const assessment = assessVisaCase(catalog, item, now); // consent, submission and exact current sources
  const existing = item.evaluations?.find(
    (job) =>
      job.inputHash === assessment.inputHash &&
      job.policy === policy &&
      job.status !== "cancelled",
  );
  if (existing) return existing;
  if ((item.evaluations?.length ?? 0) >= 30 || item.receipts.length >= 498)
    throw new VisaPreparationError(422, "workflow_limit");
  const job: Job = {
    id: randomUUID(),
    inputHash: assessment.inputHash,
    policy,
    status: "pending",
    startedAt: now,
  };
  (item.evaluations ??= []).push(job);
  item.receipts.push({
    event: "synthetic_evaluation_requested",
    actorId: actor.id,
    at: now,
    inputHash: job.inputHash,
  });
  item.revision++;
  item.updatedAt = now;
  return job;
}
export async function runVisaKnownAnswers(
  catalog: VisaCatalog,
  item: VisaCase,
  documents: Array<{ requirementCode: string; hash: string; bytes: Buffer }>,
  today: string,
) {
  const { route } = currentVisaRules(catalog, item, today),
    context = visaEvaluationContext(catalog, item, today);
  const results: NonNullable<Job["results"]> = [];
  let total = 0;
  if (documents.length > 100)
    throw new VisaPreparationError(422, "workflow_limit");
  for (const document of documents) {
    total += document.bytes.length;
    if (
      total > 20 * 1024 * 1024 ||
      document.hash !== visaHash(document.bytes.toString("base64"))
    )
      throw new VisaPreparationError(422, "synthetic_document_required");
    const requirement = route.data.requirements.find(
      (row) => row.code === document.requirementCode,
    );
    if (!requirement)
      throw new VisaPreparationError(422, "unknown_requirement");
    let status: "verified" | "unverified" = "unverified",
      condition: boolean | "unknown" = "unknown";
    for (const candidate of [true, false, "unknown"] as const) {
      const known = await visaKnownAnswerPdf(
        context,
        requirement.code,
        candidate,
      );
      if (document.bytes.equals(known)) {
        status = "verified";
        condition = candidate;
        break;
      }
    }
    results.push({
      requirementCode: requirement.code,
      documentHash: document.hash,
      status,
      ...(requirement.requirement === "conditional" ? { condition } : {}),
    });
  }
  return results;
}
export function completeVisaEvaluation(
  catalog: VisaCatalog,
  item: VisaCase,
  id: string,
  results: NonNullable<Job["results"]>,
  actor: VisaWorkflowActor,
  now: string,
) {
  const job = item.evaluations?.find((row) => row.id === id);
  if (!job || ![VISA_SYNTHETIC_EVALUATOR, "TEST-DOCUMENT-REVIEW-1", "TEST-DOCUMENT-REVIEW-2"].includes(job.policy))
    throw new VisaPreparationError(409, "stale_revision");
  if (job.status === "cancelled") return false;
  const input = visaHash(visaInputSnapshot(catalog, item, now.slice(0, 10)));
  if (
    !item.active ||
    !item.consent ||
    !item.submission ||
    item.submission.inputHash !== input ||
    input !== job.inputHash
  ) {
    job.status = "cancelled";
    item.receipts.push({
      event: "synthetic_evaluation_cancelled",
      actorId: actor.id,
      at: now,
      inputHash: job.inputHash,
    });
    item.revision++;
    item.updatedAt = now;
    return false;
  }
  if (job.status === "completed") {
    if (job.outputHash !== visaHash(results))
      throw new VisaPreparationError(409, "report_integrity");
    return false;
  }
  if (
    job.status !== "pending" ||
    new Set(results.map((row) => row.requirementCode)).size !== results.length
  )
    throw new VisaPreparationError(409, "stale_revision");
  const { route } = currentVisaRules(catalog, item, now.slice(0, 10));
  for (const result of results) {
    const doc = item.documents
      .filter(
        (row) => row.requirementCode === result.requirementCode && !row.deleted,
      )
      .at(-1);
    if (!doc || doc.hash !== result.documentHash)
      throw new VisaPreparationError(409, "application_binding_changed");
    if (result.conditionEffects?.length) {
      if (job.policy !== "TEST-DOCUMENT-REVIEW-2" || result.conditionEffects.length > 100 ||
          new Set(result.conditionEffects.map(effect => effect.requirementCode)).size !== result.conditionEffects.length)
        throw new VisaPreparationError(409, "report_integrity");
      for (const effect of result.conditionEffects) {
        const target = route.data.requirements.find(row => row.code === effect.requirementCode);
        if (!target || target.requirement !== "conditional" || target.sourceCode !== effect.sourceCode ||
            !/^[a-f0-9]{64}$/.test(effect.evidenceHash) ||
            (effect.value !== "unknown" && (typeof effect.value !== "boolean" || result.areas?.consistency !== true)))
          throw new VisaPreparationError(409, "report_integrity");
        const sourceVersion = visaInputSnapshot(catalog, item, now.slice(0, 10)).sourceVersions[effect.sourceCode];
        if (effect.sourceVersion !== sourceVersion) throw new VisaPreparationError(409, "report_integrity");
      }
    }
  }
  job.results = structuredClone(results);
  job.outputHash = visaHash(results);
  job.status = "completed";
  job.completedAt = now;
  item.receipts.push({
    event: "synthetic_evaluation_completed",
    actorId: actor.id,
    at: now,
    inputHash: input,
  });
  item.revision++;
  item.updatedAt = now;
  return true;
}
