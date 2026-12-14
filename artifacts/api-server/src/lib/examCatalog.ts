import { db, catalogOptionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { invalidExamPath, validExamScore, examRule, type ExamOption } from "@workspace/api-zod/exams";
import type { Response } from "express";
import { invalidGpaPath, splitGpa, validGpa, type GradeOption } from "@workspace/api-zod/grades";

// Always read current rules. Admin edits take effect immediately; no stale cache.
type CatalogReadExecutor = Pick<typeof db, "select">;
export async function loadExams(executor: CatalogReadExecutor = db): Promise<ExamOption[]> {
  return executor.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"exams"));
}
export async function rejectInvalidExamScores(res: Response, body: unknown, previous?: unknown, executor: CatalogReadExecutor = db): Promise<boolean> {
  if(invalidGpaPath(body,[],previous)){
    const grades=await executor.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"grading_systems"));
    const field=invalidGpaPath(body,grades,previous);
    if(field){res.status(422).json({error:"Select a grading system and enter a score within its permitted range.",code:"GPA_INVALID",field});return true;}
  }
  if (!invalidExamPath(body, [], previous)) return false;
  const field = invalidExamPath(body, await loadExams(executor), previous);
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

export async function loadGradingSystems(executor: CatalogReadExecutor = db):Promise<GradeOption[]>{return executor.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category,"grading_systems"));}
export async function normalizeExtractedGpa(raw:unknown,scale?:unknown,options?:GradeOption[]):Promise<string|null>{
  const grades=options||await loadGradingSystems(),parsed=splitGpa(raw,scale);
  return parsed&&validGpa(raw,grades,scale)?`${parsed.score} / ${parsed.scale}`:null;
}
