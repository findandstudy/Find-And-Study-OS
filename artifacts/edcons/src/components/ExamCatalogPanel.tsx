import { Plus, Pencil, Lock, Check, MoreHorizontal, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { academicExamRule, examRule, type ExamRule, type ExamOption } from "@workspace/api-zod/exams";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
export function ExamCatalogPanel({ visibleIds, category = "exams" }: { visibleIds?: number[]; category?: "exams" | "academic_exams" }) {
  const {t, lang}=useI18n(), qc=useQueryClient();
  const academic = category === "academic_exams";
  const parse = academic ? academicExamRule : examRule;
  const title = academic ? (lang === "tr" ? "Akademik sınavlar" : "Academic exams") : t("exams.title");
  const description = academic ? (lang === "tr" ? "Onboarding’de kullanılacak sınavları ve puan ölçeklerini yönetin." :
    "Manage academic exams and scoring scales for university onboarding.") : t("exams.description");
  const {data}=useQuery({queryKey:["catalog-options"],queryFn:()=>customFetch<{grouped:Record<string,ExamOption[]>}>("/api/catalog-options")});
  const [edit,setEdit]=useState<Partial<ExamOption>|null>(null), [rule,setRule]=useState<ExamRule|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const items=data?.grouped?.[category]||[];
  const displayed = visibleIds?.flatMap(id => items.filter(item => item.id === id)) ?? items;
  async function save(path:string,body:unknown,method="POST") {
    setBusy(true);setError("");
    try {await customFetch(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}); await qc.invalidateQueries({queryKey:["catalog-options"]});setEdit(null);} catch {setError(t("exams.saveFailed"));}finally{setBusy(false);}
  }
  function start(item?:ExamOption){setError("");setEdit(item||{value:""});setRule(item?parse(item.metadata):{schemaVersion:1,code:"",kind:"numeric",min:0,max:100,step:1,inputMode:"number",sourceUrl:"",checkedAt:new Date().toISOString().slice(0,10)});}
  return <section className="border rounded-lg overflow-hidden">
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-b bg-muted/30">
      <div className="min-w-0"><h3 className="text-sm font-semibold">{title}</h3><p className="text-xs text-muted-foreground">{description}</p></div>
      <div className="flex items-center gap-2 shrink-0">
        <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} aria-label={t("common.actions")}><MoreHorizontal className="w-4 h-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem disabled={busy} onSelect={()=>void save(`/api/catalog-options/${category}/defaults`,{})}>{t("exams.defaults")}</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        <Button size="sm" disabled={busy} onClick={()=>start()}><Plus className="w-4 h-4 mr-1" />{t("common.add")}</Button>
      </div>
    </div>
    {error&&!edit&&<p role="alert" className="px-4 py-3 text-sm text-destructive">{error}</p>}
    <div className="divide-y">{displayed.map((item,index)=>{const r=parse(item.metadata);return <div key={item.id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/30 group">
      <span className="text-xs text-muted-foreground w-6 text-center shrink-0">{index+1}</span>
      <div className="flex-1 min-w-0"><p className={`text-sm ${!item.isActive?"line-through text-muted-foreground":""}`}>{item.value}</p><div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-xs text-muted-foreground"><span>{r?.kind==="numeric"?`${r.min}–${r.max} · ${t("exams.step")} ${r.step}`:r?.levels?.join(" · ")}</span>{r&&<a href={r.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline" title={`${t("exams.source")} · ${r.checkedAt}`}>{t("exams.source")}<ExternalLink className="w-3 h-3" /></a>}</div></div>
      {!item.isActive&&<Badge variant="outline" className="text-[10px] bg-muted">{t("exams.inactive")}</Badge>}
      <div className="flex items-center gap-1 shrink-0 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
        <Button size="icon" variant="ghost" className="h-7 w-7" disabled={busy} aria-label={`${t("common.edit")} · ${item.value}`} title={t("common.edit")} onClick={()=>start(item)}><Pencil className="w-3.5 h-3.5" /></Button>
        <Button size="icon" variant="ghost" className="h-7 w-7" disabled={busy} aria-label={`${t(item.isActive?"exams.deactivate":"exams.activate")} · ${item.value}`} title={t(item.isActive?"exams.deactivate":"exams.activate")} onClick={()=>void save(`/api/catalog-options/${item.id}`,{isActive:!item.isActive},"PATCH")}>{item.isActive?<Lock className="w-3.5 h-3.5 text-orange-500" />:<Check className="w-3.5 h-3.5 text-green-600" />}</Button>
      </div>
    </div>;})}{!displayed.length&&<p className="text-center text-muted-foreground text-sm py-8">{t(items.length ? "programs.noResults" : "exams.empty")}</p>}</div>
    <Dialog open={!!edit} onOpenChange={open=>{if(!open&&!busy)setEdit(null);}}><DialogContent className="sm:max-w-2xl"><DialogHeader><DialogTitle>{t(edit?.id?"common.edit":"common.add")} · {title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{edit&&rule&&<div className="space-y-4">
      <div className="grid sm:grid-cols-2 gap-3">
        <div><Label htmlFor="exam-name">{t("exams.name")}</Label><Input id="exam-name" value={edit.value||""} maxLength={100} onChange={e=>setEdit({...edit,value:e.target.value})}/></div>
        <div><Label htmlFor="exam-code">{t("exams.code")}</Label><Input id="exam-code" value={rule.code} disabled={!!edit.id} maxLength={24} onChange={e=>setRule({...rule,code:e.target.value.toUpperCase()})}/></div>
        <div><Label htmlFor="exam-kind">{t("exams.kind")}</Label><select id="exam-kind" className="w-full border rounded-lg p-2" value={rule.kind} onChange={e=>setRule({...rule,kind:e.target.value as ExamRule["kind"],inputMode:e.target.value==="levels"?"select":"number",levels:rule.levels||["A1","A2","B1","B2","C1","C2"]})}><option value="numeric">{t("exams.numeric")}</option><option value="levels">{t("exams.levels")}</option></select></div>
        {rule.kind==="numeric"?<><div><Label htmlFor="exam-mode">{t("exams.mode")}</Label><select id="exam-mode" className="w-full border rounded-lg p-2" value={rule.inputMode} onChange={e=>setRule({...rule,inputMode:e.target.value as ExamRule["inputMode"]})}><option value="select">{t("exams.dropdown")}</option><option value="number">{t("exams.manual")}</option></select></div>{(["min","max","step"] as const).map(k=><div key={k}><Label htmlFor={`exam-${k}`}>{t(`exams.${k}`)}</Label><Input id={`exam-${k}`} type="number" step="0.01" value={rule[k]??""} onChange={e=>setRule({...rule,[k]:e.target.value===""?undefined:Number(e.target.value)})}/></div>)}</>:<div><Label htmlFor="exam-allowedLevels">{t("exams.allowedLevels")}</Label><Input id="exam-allowedLevels" value={rule.levels?.join(", ")||""} onChange={e=>setRule({...rule,levels:e.target.value.split(",").map(s=>s.trim())})}/></div>}
        <div><Label htmlFor="exam-source">{t("exams.source")}</Label><Input id="exam-source" type="url" value={rule.sourceUrl} onChange={e=>setRule({...rule,sourceUrl:e.target.value})}/></div>
        <div><Label htmlFor="exam-checkedAt">{t("exams.checkedAt")}</Label><Input id="exam-checkedAt" type="date" value={rule.checkedAt} onChange={e=>setRule({...rule,checkedAt:e.target.value})}/></div>
      </div><div className="flex gap-2"><Button disabled={busy||!edit.value?.trim()||!parse(rule)} onClick={()=>void save(edit.id?`/api/catalog-options/${edit.id}`:"/api/catalog-options",{...(!edit.id?{category,sortOrder:items.length+1}:{}),value:edit.value,metadata:rule},edit.id?"PATCH":"POST")}>{t("common.save")}</Button><Button variant="outline" disabled={busy} onClick={()=>setEdit(null)}>{t("common.cancel")}</Button></div>
    </div>}</DialogContent></Dialog>
  </section>;
}
