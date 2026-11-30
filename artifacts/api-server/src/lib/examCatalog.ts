import { db, catalogOptionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { invalidExamPath, validExamScore, examRule, type ExamOption } from "@workspace/api-zod/exams";
import type { Response } from "express";

// Always read current rules. Admin edits take effect immediately; no stale cache.
export async function loadExams(): Promise<ExamOption[]> {
  return db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"exams"));
}
export async function rejectInvalidExamScores(res: Response, body: unknown, previous?: unknown): Promise<boolean> {
  if (!invalidExamPath(body, [], previous)) return false;
  const field = invalidExamPath(body, await loadExams(), previous);
  if (!field) return false;
  res.status(422).json({error:"Select an exam and enter a score within its published scale.",code:"EXAM_SCORE_INVALID",field});
  return true;
}
/** Unknown/ambiguous AI scores remain review drafts, never a verified profile score. */
export async function normalizeExtractedExamScore(raw: unknown, options?: ExamOption[]): Promise<string | null> {
  if (typeof raw !== "string" || raw.length > 100) return null;
  const exams=options||await loadExams(), text=raw.trim();
  if(validExamScore(text,exams)) return text||null;
  const matches=exams.flatMap(o=>{
    const r=examRule(o.metadata); if(!r||!o.isActive)return [];
    const prefix=o.value+" ";
    if(!text.toLowerCase().startsWith(prefix.toLowerCase()))return [];
    const candidate=r.code+" "+text.slice(prefix.length).replace(",", ".");
    return validExamScore(candidate,[o])?[candidate]:[];
  });
  return matches.length===1?matches[0]:null;
}
