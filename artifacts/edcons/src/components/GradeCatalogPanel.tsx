import { useState } from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { gradeRule,type GradeOption,type GradeRule } from "@workspace/api-zod/grades";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function GradeCatalogPanel(){
 const {t}=useI18n(),qc=useQueryClient();
 const {data}=useQuery({queryKey:["catalog-options"],queryFn:()=>customFetch<{grouped:Record<string,GradeOption[]>}>("/api/catalog-options")});
 const items=data?.grouped?.grading_systems||[];
 const [edit,setEdit]=useState<Partial<GradeOption>|null>(null),[rule,setRule]=useState<GradeRule|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function save(path:string,body:unknown,method="POST"){setBusy(true);setError("");try{await customFetch(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});await qc.invalidateQueries({queryKey:["catalog-options"]});setEdit(null);}catch{setError(t("grades.saveFailed"));}finally{setBusy(false);}}
 function start(item?:GradeOption){setEdit(item||{value:""});setRule(item?gradeRule(item.metadata):{schemaVersion:1,scale:4,min:0,max:4,step:0.01});setError("");}
 return <section className="rounded-xl border overflow-hidden"><div className="flex flex-wrap justify-between gap-3 p-4 bg-muted/30 border-b"><div><h3 className="font-semibold">{t("grades.title")}</h3><p className="text-sm text-muted-foreground">{t("grades.description")}</p></div><div className="flex gap-2"><Button disabled={busy} variant="outline" onClick={()=>void save("/api/catalog-options/grading-systems/defaults",{})}>{t("grades.defaults")}</Button><Button disabled={busy} onClick={()=>start()}>{t("common.add")}</Button></div></div>
 {error&&<p role="alert" className="p-4 text-destructive">{error}</p>}
 {edit&&rule&&<div className="p-4 border-b space-y-3"><div className="grid sm:grid-cols-2 gap-3"><div><Label htmlFor="grade-name">{t("grades.name")}</Label><Input id="grade-name" value={edit.value||""} maxLength={80} onChange={e=>setEdit({...edit,value:e.target.value})}/></div><div><Label htmlFor="grade-scale">{t("grades.system")}</Label><Input id="grade-scale" type="number" min={1} max={100} step={1} disabled={!!edit.id} value={rule.scale} onChange={e=>setRule({...rule,scale:Number(e.target.value),max:Number(e.target.value)})}/></div>{(["min","step"] as const).map(key=><div key={key}><Label htmlFor={`grade-${key}`}>{t(`exams.${key}`)}</Label><Input id={`grade-${key}`} type="number" step="0.01" value={rule[key]} onChange={e=>setRule({...rule,[key]:e.target.value===""?NaN:Number(e.target.value)})}/></div>)}</div><p className="text-xs text-muted-foreground">{t("exams.max")}: {rule.max}</p><div className="flex gap-2"><Button disabled={busy||!edit.value?.trim()||!gradeRule(rule)} onClick={()=>void save(edit.id?`/api/catalog-options/${edit.id}`:"/api/catalog-options",{...(!edit.id?{category:"grading_systems",sortOrder:items.length+1}:{}),value:edit.value,metadata:rule},edit.id?"PATCH":"POST")}>{t("common.save")}</Button><Button variant="outline" disabled={busy} onClick={()=>setEdit(null)}>{t("common.cancel")}</Button></div></div>}
 <div className="divide-y">{items.map(item=>{const r=gradeRule(item.metadata);return <div key={item.id} className="flex flex-wrap justify-between gap-3 p-4"><div><p className="font-medium">{item.value} {!item.isActive&&`· ${t("exams.inactive")}`}</p><p className="text-xs text-muted-foreground">{r&&`${r.min}–${r.max} · ${t("exams.step")} ${r.step}`}</p></div><div className="flex gap-2"><Button disabled={busy} size="sm" variant="outline" onClick={()=>start(item)}>{t("common.edit")}</Button><Button disabled={busy} size="sm" variant="ghost" onClick={()=>void save(`/api/catalog-options/${item.id}`,{isActive:!item.isActive},"PATCH")}>{t(item.isActive?"exams.deactivate":"exams.activate")}</Button></div></div>;})}{!items.length&&<p className="p-6 text-muted-foreground text-sm">{t("grades.empty")}</p>}</div></section>;
}
