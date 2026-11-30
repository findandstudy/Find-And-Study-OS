import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { examRule, type ExamRule, type ExamOption } from "@workspace/api-zod/exams";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function ExamCatalogPanel() {
  const {t}=useI18n(), qc=useQueryClient();
  const {data}=useQuery({queryKey:["catalog-options"],queryFn:()=>customFetch<{grouped:Record<string,ExamOption[]>}>("/api/catalog-options")});
  const [edit,setEdit]=useState<Partial<ExamOption>|null>(null), [rule,setRule]=useState<ExamRule|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const items=data?.grouped?.exams||[];
  async function save(path:string,body:unknown,method="POST") {
    setBusy(true);setError("");
    try {await customFetch(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}); await qc.invalidateQueries({queryKey:["catalog-options"]});setEdit(null);} catch {setError(t("exams.saveFailed"));}finally{setBusy(false);}
  }
  function start(item?:ExamOption){setError("");setEdit(item||{value:""});setRule(item?examRule(item.metadata):{schemaVersion:1,code:"",kind:"numeric",min:0,max:100,step:1,inputMode:"number",sourceUrl:"",checkedAt:new Date().toISOString().slice(0,10)});}
  return <section className="rounded-xl border overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-muted/30 border-b"><div><h3 className="font-semibold">{t("exams.title")}</h3><p className="text-sm text-muted-foreground">{t("exams.description")}</p></div><div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={()=>void save("/api/catalog-options/exams/defaults",{})}>{t("exams.defaults")}</Button><Button disabled={busy} onClick={()=>start()}>{t("common.add")}</Button></div></div>
    {error&&<p role="alert" className="p-4 text-destructive">{error}</p>}
    {edit&&rule&&<div className="border-b p-4 space-y-4 bg-muted/10">
      <div className="grid sm:grid-cols-2 gap-3">
        <div><Label>{t("exams.name")}</Label><Input value={edit.value||""} maxLength={100} onChange={e=>setEdit({...edit,value:e.target.value})}/></div>
        <div><Label>{t("exams.code")}</Label><Input value={rule.code} disabled={!!edit.id} maxLength={24} onChange={e=>setRule({...rule,code:e.target.value.toUpperCase()})}/></div>
        <div><Label>{t("exams.kind")}</Label><select className="w-full border rounded-lg p-2" value={rule.kind} onChange={e=>setRule({...rule,kind:e.target.value as ExamRule["kind"],inputMode:e.target.value==="levels"?"select":"number",levels:rule.levels||["A1","A2","B1","B2","C1","C2"]})}><option value="numeric">{t("exams.numeric")}</option><option value="levels">{t("exams.levels")}</option></select></div>
        {rule.kind==="numeric"?<><div><Label>{t("exams.mode")}</Label><select className="w-full border rounded-lg p-2" value={rule.inputMode} onChange={e=>setRule({...rule,inputMode:e.target.value as ExamRule["inputMode"]})}><option value="select">{t("exams.dropdown")}</option><option value="number">{t("exams.manual")}</option></select></div>{(["min","max","step"] as const).map(k=><div key={k}><Label>{t(`exams.${k}`)}</Label><Input type="number" step="0.01" value={rule[k]??""} onChange={e=>setRule({...rule,[k]:e.target.value===""?undefined:Number(e.target.value)})}/></div>)}</>:<div><Label>{t("exams.allowedLevels")}</Label><Input value={rule.levels?.join(", ")||""} onChange={e=>setRule({...rule,levels:e.target.value.split(",").map(s=>s.trim())})}/></div>}
        <div><Label>{t("exams.source")}</Label><Input type="url" value={rule.sourceUrl} onChange={e=>setRule({...rule,sourceUrl:e.target.value})}/></div>
        <div><Label>{t("exams.checkedAt")}</Label><Input type="date" value={rule.checkedAt} onChange={e=>setRule({...rule,checkedAt:e.target.value})}/></div>
      </div><div className="flex gap-2"><Button disabled={busy||!edit.value?.trim()||!examRule(rule)} onClick={()=>void save(edit.id?`/api/catalog-options/${edit.id}`:"/api/catalog-options",{...(!edit.id?{category:"exams",sortOrder:items.length+1}:{}),value:edit.value,metadata:rule},edit.id?"PATCH":"POST")}>{t("common.save")}</Button><Button variant="outline" disabled={busy} onClick={()=>setEdit(null)}>{t("common.cancel")}</Button></div>
    </div>}
    <div className="divide-y">{items.map(item=>{const r=examRule(item.metadata);return <div key={item.id} className="p-4 flex flex-wrap justify-between gap-3"><div className="min-w-0"><p className="font-medium">{item.value} {!item.isActive&&<span className="text-muted-foreground text-xs">· {t("exams.inactive")}</span>}</p><p className="text-xs text-muted-foreground mt-1">{r?.kind==="numeric"?`${r.min}–${r.max} · ${t("exams.step")} ${r.step}`:r?.levels?.join(" · ")}</p>{r&&<a href={r.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">{t("exams.source")} · {r.checkedAt}</a>}</div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={()=>start(item)}>{t("common.edit")}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void save(`/api/catalog-options/${item.id}`,{isActive:!item.isActive},"PATCH")}>{t(item.isActive?"exams.deactivate":"exams.activate")}</Button></div></div>;})}{!items.length&&<p className="p-6 text-sm text-muted-foreground">{t("exams.empty")}</p>}</div>
  </section>;
}
