/** Shared browser/server exam contract. No database or provider dependencies. */
export type ExamRule = { schemaVersion: 1; code: string; kind: "numeric" | "levels"; min?: number; max?: number; step?: number; levels?: string[]; inputMode: "select" | "number"; sourceUrl: string; checkedAt: string };
export type ExamOption = { id: number; value: string; isActive: boolean; metadata: unknown };
function parseExamRule(raw: unknown, maximumScore: number): ExamRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as ExamRule;
  if (r.schemaVersion !== 1 || !/^[A-Z][A-Z0-9_]{1,23}$/.test(r.code || "") || !["select", "number"].includes(r.inputMode)) return null;
  if (typeof r.sourceUrl!=="string" || r.sourceUrl.length>2000 || !/^https:\/\/[a-z0-9][a-z0-9.-]*(?:\/[^\s<>]*)?$/i.test(r.sourceUrl)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.checkedAt || "") || !Number.isFinite(Date.parse(r.checkedAt))) return null;
  if (r.kind === "levels") return Array.isArray(r.levels) && r.levels.length > 0 && r.levels.length <= 50 && r.levels.every(x => typeof x === "string" && /^[\p{L}\p{N}+.-]{1,20}$/u.test(x)) && new Set(r.levels).size === r.levels.length && r.inputMode === "select" ? r : null;
  if (r.kind !== "numeric" || ![r.min, r.max, r.step].every(x => typeof x === "number" && Number.isFinite(x)) || r.min! < 0 || r.max! > maximumScore || r.max! <= r.min! || r.step! < 0.01 || r.step! > r.max! - r.min!) return null;
  const count = (r.max! - r.min!) / r.step!;
  if (Math.abs(count - Math.round(count)) > 1e-7 || count > 10000 || r.inputMode === "select" && count > 500) return null;
  return r;
}
export const examRule = (raw: unknown) => parseExamRule(raw, 1000);
export const academicExamRule = (raw: unknown) => parseExamRule(raw, 10000);
export function scoreValid(rule: ExamRule, score: string): boolean {
  if (rule.kind === "levels") return rule.levels!.includes(score);
  if (!/^\d+(?:\.\d{1,2})?$/.test(score)) return false;
  const n = Number(score), step = (n - rule.min!) / rule.step!;
  return n >= rule.min! && n <= rule.max! && Math.abs(step - Math.round(step)) < 1e-7;
}
export function splitExamScore(value: unknown, options: ExamOption[]) {
  if (typeof value !== "string") return null;
  for (const option of options) {
    const rule = examRule(option.metadata);
    if (!rule || !value.startsWith(rule.code + " ")) continue;
    return { option, rule, score: value.slice(rule.code.length + 1) };
  }
  return null;
}
export function validExamScore(value: unknown, options: ExamOption[]): boolean {
  if (value == null || value === "") return true;
  const p = splitExamScore(value, options);
  return !!p && p.option.isActive && scoreValid(p.rule, p.score);
}
export function examRequirementResult(value: unknown, requirements: unknown, legacyMinimum: number | null | undefined, options: ExamOption[]): "none" | "pass" | "fail" | "review" {
  const rules=Array.isArray(requirements)?requirements:[];
  if(!rules.length)return legacyMinimum!=null&&legacyMinimum>0?"review":"none";
  const parsed=splitExamScore(value,options);
  if(!parsed||!validExamScore(value,options))return "review";
  const valid=rules.filter(r=>r&&typeof r.test==="string"&&typeof r.overall==="number"&&validExamScore(r.test.toUpperCase()+" "+r.overall,options));
  const matching=valid.filter(r=>r.test.toUpperCase()===parsed.rule.code);
  if(matching.length)return matching.some(r=>Number(parsed.score)>=r.overall)?"pass":"fail";
  return valid.length===rules.length?"fail":"review";
}
/** Preserve untouched legacy values, but never accept a new unclassified score. */
export function invalidExamPath(input: unknown, options: ExamOption[], previous?: unknown, path = "", depth = 0): string | null {
  if (depth > 10) return "payload";
  if (!input || typeof input !== "object") return null;
  const pair=input as {languageTest?:unknown;languageOverall?:unknown};
  if(pair.languageTest!=null||pair.languageOverall!=null){
    const old=previous as typeof pair|undefined;
    if(!(old&&old.languageTest===pair.languageTest&&old.languageOverall===pair.languageOverall)&&!validExamScore(`${String(pair.languageTest||"").toUpperCase()} ${pair.languageOverall??""}`,options))return path?path+".languageOverall":"languageOverall";
  }
  for (const [key, value] of Object.entries(input)) {
    const old = previous && typeof previous === "object" ? (previous as any)[key] : undefined;
    const here = path ? path + "." + key : key;
    if (key === "languageScore" || key === "eduLanguageScore") {
      if (value === old && (typeof value === "string" || value == null)) continue;
      if (!validExamScore(value, options)) return here;
    } else if (value && typeof value === "object") {
      let prior = old;
      if (Array.isArray(value) && Array.isArray(old)) prior = value.map((r: any, i) => r?.level ? old.find((o: any) => o?.level === r.level) : old[i]);
      const found = invalidExamPath(value, options, prior, here, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const numeric = (code: string, min: number, max: number, step: number, sourceUrl: string, inputMode: "select" | "number" = "select"): ExamRule => ({schemaVersion:1,code,kind:"numeric",min,max,step,inputMode,sourceUrl,checkedAt:"2026-11-30"});
const academic = (code: string, min: number, max: number, step: number, sourceUrl: string) =>
  ({ ...numeric(code, min, max, step, sourceUrl, "number"), checkedAt: "2026-12-08" });
const greSource = "https://www.eu.ets.org/gre/score-users/about/general-test/scoring.html";
const gmatSource = "https://www.mba.com/exams-and-exam-prep/gmat-exam/gmat-focus-evolving-score-scale";
export const ACADEMIC_EXAM_DEFAULTS = [
  { value: "SAT · Total", metadata: academic("SAT", 400, 1600, 10, "https://satsuite.collegeboard.org/k12-educators/about/understand-scores-benchmarks/score-structure") },
  { value: "GRE · Verbal Reasoning", metadata: academic("GRE_VERBAL", 130, 170, 1, greSource) },
  { value: "GRE · Quantitative Reasoning", metadata: academic("GRE_QUANT", 130, 170, 1, greSource) },
  { value: "GRE · Analytical Writing", metadata: academic("GRE_WRITING", 0, 6, 0.5, greSource) },
  { value: "GMAT · 205–805 scale", metadata: academic("GMAT_805", 205, 805, 10, gmatSource) },
  { value: "GMAT · 200–800 scale", metadata: academic("GMAT_800", 200, 800, 10, gmatSource) },
];
/** Official overall reported scales. No conversion or admission threshold is implied. */
export const EXAM_DEFAULTS = [
  {value:"IELTS Academic",metadata:numeric("IELTS_ACADEMIC",0,9,0.5,"https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail")},
  {value:"IELTS General Training",metadata:numeric("IELTS_GENERAL",0,9,0.5,"https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail")},
  {value:"TOEFL iBT · 2026 scale (1–6)",metadata:numeric("TOEFL_IBT_2026",1,6,0.5,"https://www.ets.org/toefl/test-takers/ibt/scores/understand-scores.html")},
  {value:"TOEFL iBT · 0–120 scale",metadata:numeric("TOEFL_IBT_120",0,120,1,"https://www.ets.org/toefl/test-takers/ibt/scores/understand-scores.html","number")},
  {value:"PTE Academic",metadata:numeric("PTE_ACADEMIC",10,90,1,"https://www.pearsonpte.com/pte-academic/scoring/understand-your-score","number")},
  {value:"Duolingo English Test",metadata:numeric("DUOLINGO",10,160,5,"https://blog.englishtest.duolingo.com/how-is-the-duolingo-english-test-scored/")},
  {value:"Cambridge B2 First",metadata:numeric("CAMBRIDGE_B2_FIRST",122,190,1,"https://www.cambridgeenglish.org/exams-and-tests/qualifications/results/","number")},
  {value:"Cambridge C1 Advanced",metadata:numeric("CAMBRIDGE_C1_ADVANCED",142,210,1,"https://www.cambridgeenglish.org/Images/183468-cambridge-english-advanced-sample-statement-of-results.pdf","number")},
  {value:"TOEFL ITP · Level 1",metadata:numeric("TOEFL_ITP_1",310,677,1,"https://www.ets.org/toefl/itp/test-content.html","number")},
];
