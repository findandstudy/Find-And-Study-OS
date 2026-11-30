import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { gradeRule,gradeScale,splitGpa,validGpa,type GradeOption } from "@workspace/api-zod/grades";
import { useI18n } from "@/hooks/use-i18n";

export function GpaInput({value,onChange,disabled=false}:{value:string;onChange:(value:string)=>void;disabled?:boolean}) {
  const {t}=useI18n();
  const {data,isLoading,isError}=useQuery({queryKey:["catalog-options"],staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,queryFn:()=>customFetch<{grouped:Record<string,GradeOption[]>}>("/api/catalog-options")});
  const options=data?.grouped?.grading_systems||[], parsed=splitGpa(value), current=options.find(o=>gradeRule(o.metadata)?.scale===parsed?.scale),r=gradeRule(current?.metadata),legacy=!!value&&!parsed;
  const invalid=!!parsed&&!!parsed.score&&!validGpa(value,options);
  // A selected scale without a score is a draft; never synthesize a zero.
  const draft=value.match(/^\s*\/\s*(\d+)$/),selected=parsed?.scale??(draft?Number(draft[1]):null),selectedOption=options.find(o=>gradeRule(o.metadata)?.scale===selected),rule=gradeRule(selectedOption?.metadata);
  return <div>
    <div className="flex min-w-0 rounded-xl border border-input bg-background shadow-sm focus-within:ring-2 focus-within:ring-ring overflow-hidden">
      <select aria-label={t("grades.system")} disabled={disabled||isLoading||isError} value={selected??""} className="w-[42%] min-w-0 border-r bg-muted/40 px-3 py-2 text-sm outline-none" onChange={e=>onChange(e.target.value?` / ${e.target.value}`:"")}><option value="">{t("grades.select")}</option>{options.filter(o=>o.isActive&&gradeRule(o.metadata)).map(o=><option key={o.id} value={gradeRule(o.metadata)!.scale}>{o.value}</option>)}{selected!=null&&!selectedOption&&<option value={selected}>{selected} · {t("grades.legacySystem")}</option>}{current&&!current.isActive&&<option value={r!.scale}>{current.value} · {t("exams.inactive")}</option>}</select>
      <input aria-label={t("grades.score")} aria-invalid={invalid} type="number" inputMode="decimal" min={rule?.min} max={rule?.max} step={rule?.step} value={parsed?.score||""} disabled={disabled||!selectedOption?.isActive} placeholder={t("grades.score")} className="min-w-0 flex-1 w-0 px-3 py-2 bg-background text-sm outline-none" onChange={e=>onChange(`${e.target.value} / ${selected}`)}/>
    </div>
    <p className={`mt-1 text-xs ${legacy||invalid||isError?"text-amber-700":"text-muted-foreground"}`} role={invalid||isError?"alert":undefined}>{isError?t("grades.unavailable"):legacy&&!draft?`${t("grades.legacy")}: ${value}`:invalid?t("grades.invalid"):rule?`${rule.min}–${rule.max} · ${t("exams.step")} ${rule.step}`:""}</p>
  </div>;
}
export function GpaPairInput({score,scale,onChange,disabled=false}:{score:string;scale:string;onChange:(score:string,scale:string)=>void;disabled?:boolean}) {
  return <GpaInput disabled={disabled} value={splitGpa(score)?score:scale?`${score} / ${scale}`:score} onChange={value=>{const parsed=splitGpa(value), draft=value.match(/^\s*\/\s*(\d+)$/);onChange(parsed?.score||"",String(parsed?.scale??draft?.[1]??""));}}/>;
}
export function GradeValueInput({value,scale,onChange}:{value?:number|null;scale?:string|null;onChange:(value:number|null,scale:string|null)=>void}){
  return <GpaPairInput score={value!=null&&Number.isFinite(value)?String(value):""} scale={String(gradeScale(scale)??"")} onChange={(score,scale)=>onChange(score?Number(score):null,scale?(Number(scale)===100?"percent_100":`gpa_${scale}`):null)}/>;
}
