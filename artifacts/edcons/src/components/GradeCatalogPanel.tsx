import { Plus, Pencil, Lock, Check, MoreHorizontal, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useState } from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { gradeRule,type GradeOption,type GradeRule } from "@workspace/api-zod/grades";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
export function GradeCatalogPanel({ visibleIds }: { visibleIds?: number[] }){
 const {t}=useI18n(),qc=useQueryClient();
 const {data}=useQuery({queryKey:["catalog-options"],queryFn:()=>customFetch<{grouped:Record<string,GradeOption[]>}>("/api/catalog-options")});
 const items=data?.grouped?.grading_systems||[];
 const displayed = visibleIds?.flatMap(id => items.filter(item => item.id === id)) ?? items;
 const [edit,setEdit]=useState<Partial<GradeOption>|null>(null),[rule,setRule]=useState<GradeRule|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function save(path:string,body:unknown,method="POST"){setBusy(true);setError("");try{await customFetch(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});await qc.invalidateQueries({queryKey:["catalog-options"]});setEdit(null);}catch{setError(t("grades.saveFailed"));}finally{setBusy(false);}}
 function start(item?:GradeOption){setEdit(item||{value:""});setRule(item?gradeRule(item.metadata):{schemaVersion:1,scale:4,min:0,max:4,step:0.01});setError("");}
  return <section className="border rounded-lg overflow-hidden">
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-b bg-muted/30">
      <div className="min-w-0"><h3 className="text-sm font-semibold">{t("grades.title")}</h3><p className="text-xs text-muted-foreground">{t("grades.description")}</p></div>
      <div className="flex items-center gap-2 shrink-0">
        <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} aria-label={t("common.actions")}><MoreHorizontal className="w-4 h-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem disabled={busy} onSelect={()=>void save("/api/catalog-options/grading-systems/defaults",{})}>{t("grades.defaults")}</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        <Button size="sm" disabled={busy} onClick={()=>start()}><Plus className="w-4 h-4 mr-1" />{t("common.add")}</Button>
      </div>
    </div>
    {error&&!edit&&<p role="alert" className="px-4 py-3 text-sm text-destructive">{error}</p>}
    <div className="divide-y">{displayed.map((item,index)=>{const r=gradeRule(item.metadata);return <div key={item.id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/30 group">
      <span className="text-xs text-muted-foreground w-6 text-center shrink-0">{index+1}</span>
      <div className="flex-1 min-w-0"><p className={`text-sm ${!item.isActive?"line-through text-muted-foreground":""}`}>{item.value}</p><div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-xs text-muted-foreground"><span>{r&&`${r.min}–${r.max} · ${t("exams.step")} ${r.step}`}</span></div></div>
      {!item.isActive&&<Badge variant="outline" className="text-[10px] bg-muted">{t("exams.inactive")}</Badge>}
      <div className="flex items-center gap-1 shrink-0 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
        <Button size="icon" variant="ghost" className="h-7 w-7" disabled={busy} aria-label={`${t("common.edit")} · ${item.value}`} title={t("common.edit")} onClick={()=>start(item)}><Pencil className="w-3.5 h-3.5" /></Button>
        <Button size="icon" variant="ghost" className="h-7 w-7" disabled={busy} aria-label={`${t(item.isActive?"exams.deactivate":"exams.activate")} · ${item.value}`} title={t(item.isActive?"exams.deactivate":"exams.activate")} onClick={()=>void save(`/api/catalog-options/${item.id}`,{isActive:!item.isActive},"PATCH")}>{item.isActive?<Lock className="w-3.5 h-3.5 text-orange-500" />:<Check className="w-3.5 h-3.5 text-green-600" />}</Button>
      </div>
    </div>;})}{!displayed.length&&<p className="text-center text-muted-foreground text-sm py-8">{t(items.length ? "programs.noResults" : "grades.empty")}</p>}</div>
    <Dialog open={!!edit} onOpenChange={open=>{if(!open&&!busy)setEdit(null);}}><DialogContent className="sm:max-w-2xl"><DialogHeader><DialogTitle>{t(edit?.id?"common.edit":"common.add")} · {t("grades.title")}</DialogTitle><DialogDescription>{t("grades.description")}</DialogDescription></DialogHeader>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{edit&&rule&&<div className="space-y-4"><div className="grid sm:grid-cols-2 gap-3"><div><Label htmlFor="grade-name">{t("grades.name")}</Label><Input id="grade-name" value={edit.value||""} maxLength={80} onChange={e=>setEdit({...edit,value:e.target.value})}/></div><div><Label htmlFor="grade-scale">{t("grades.system")}</Label><Input id="grade-scale" type="number" min={1} max={100} step={1} disabled={!!edit.id} value={rule.scale} onChange={e=>setRule({...rule,scale:Number(e.target.value),max:Number(e.target.value)})}/></div>{(["min","step"] as const).map(key=><div key={key}><Label htmlFor={`grade-${key}`}>{t(`exams.${key}`)}</Label><Input id={`grade-${key}`} type="number" step="0.01" value={rule[key]} onChange={e=>setRule({...rule,[key]:e.target.value===""?NaN:Number(e.target.value)})}/></div>)}</div><p className="text-xs text-muted-foreground">{t("exams.max")}: {rule.max}</p><div className="flex gap-2"><Button disabled={busy||!edit.value?.trim()||!gradeRule(rule)} onClick={()=>void save(edit.id?`/api/catalog-options/${edit.id}`:"/api/catalog-options",{...(!edit.id?{category:"grading_systems",sortOrder:items.length+1}:{}),value:edit.value,metadata:rule},edit.id?"PATCH":"POST")}>{t("common.save")}</Button><Button variant="outline" disabled={busy} onClick={()=>setEdit(null)}>{t("common.cancel")}</Button></div></div>}</DialogContent></Dialog>
  </section>;
}
