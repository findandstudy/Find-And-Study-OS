import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { customFetch } from "@workspace/api-client-react";
import { examRule, scoreValid, splitExamScore, type ExamOption } from "@workspace/api-zod/exams";
import { useI18n } from "@/hooks/use-i18n";

export function ExamScoreInput({value,onChange,disabled=false,className="",notTaken}:{notTaken?: {label:string;selected:boolean;onChange:(selected:boolean)=>void};value:string;onChange:(value:string)=>void;disabled?:boolean;className?:string}) {
  const {t}=useI18n(); const id=useId();
  const {data,isError,isLoading}=useQuery({queryKey:["catalog-options"],staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,queryFn:()=>customFetch<{grouped:Record<string,ExamOption[]>}>("/api/catalog-options")});
  const exams=data?.grouped?.exams||[], parsed=splitExamScore(value,exams), rule=parsed?.rule;
  const available=exams.filter(o=>o.isActive&&examRule(o.metadata));
  const legacy=!!value&&!parsed, invalid=!!parsed&&(!parsed.option.isActive||!!parsed.score&&!scoreValid(parsed.rule,parsed.score));
  const entries=rule?.kind==="levels"?rule.levels!:rule?.inputMode==="select"?Array.from({length:Math.round((rule.max!-rule.min!)/rule.step!)+1},(_,i)=>String(Number((rule.min!+i*rule.step!).toFixed(2)))):[];
  const selectExam=(code:string)=>{ notTaken?.onChange(code==="__none__"); if(!code||code==="__none__"){onChange("");return;} onChange(code+" "); };
  return <div className={className}>
    <div className="flex min-w-0 rounded-xl border border-input bg-background shadow-sm focus-within:ring-2 focus-within:ring-ring overflow-hidden">
      <select aria-label={t("exams.exam")} value={notTaken?.selected?"__none__":rule?.code||""} disabled={disabled||isLoading||isError} onChange={e=>selectExam(e.target.value)} className="min-w-0 w-[48%] bg-muted/40 border-r px-3 py-2 text-sm outline-none">
        <option value="">{t("exams.select")}</option>
        {notTaken&&<option value="__none__">{notTaken.label}</option>}
        {available.map(o=><option key={o.id} value={examRule(o.metadata)!.code}>{o.value}</option>)}
        {parsed&&!parsed.option.isActive&&<option value={rule!.code}>{parsed.option.value} · {t("exams.inactive")}</option>}
      </select>
      {entries.length?<select aria-label={t("exams.score")} aria-describedby={id} aria-invalid={invalid} value={parsed?.score||""} disabled={disabled||!parsed?.option.isActive} onChange={e=>onChange(rule!.code+" "+e.target.value)} className="min-w-0 flex-1 bg-background px-3 py-2 text-sm outline-none"><option value="">{t("exams.score")}</option>{entries.map(s=><option key={s} value={s}>{s}</option>)}</select>:<input aria-label={t("exams.score")} aria-describedby={id} aria-invalid={invalid} type="number" inputMode="decimal" min={rule?.min} max={rule?.max} step={rule?.step} value={parsed?.score||""} disabled={disabled||!parsed?.option.isActive} onChange={e=>onChange(rule!.code+" "+e.target.value)} placeholder={t("exams.score")} className="min-w-0 flex-1 w-0 bg-background px-3 py-2 text-sm outline-none"/>}
    </div>
    <p id={id} className={`mt-1 text-xs ${legacy||invalid||isError?"text-amber-700":"text-muted-foreground"}`} role={invalid||isError?"alert":undefined}>
      {isError?t("exams.unavailable"):legacy?`${t("exams.legacy")}: ${value}`:invalid?t("exams.invalid"):rule?.kind==="numeric"?`${rule.min}–${rule.max} · ${t("exams.step")} ${rule.step}`:rule?.levels?.join(" · ")}
    </p>
  </div>;
}

/** Adapter for existing structured requirement/matching fields. */
export function ExamPairInput({test,overall,onChange,notTaken}:{notTaken?: {label:string;selected:boolean;onChange:(selected:boolean)=>void};test?:string;overall?:number;onChange:(next:{test:string;overall:number})=>void}) {
  return <ExamScoreInput notTaken={notTaken} value={test?`${test.toUpperCase()} ${Number.isFinite(overall)?overall:""}`:""} onChange={value=>{const i=value.indexOf(" ");onChange({test:i<0?"":value.slice(0,i).toLowerCase(),overall:i<0||!value.slice(i+1)?NaN:Number(value.slice(i+1))});}}/>;
}
