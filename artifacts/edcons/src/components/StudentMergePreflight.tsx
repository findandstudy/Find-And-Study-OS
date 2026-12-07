import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { apiFetch } from "@/lib/apiFetch";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";

export const mergeReviewUrl = "/api/admin/data-quality/student-merge/reviews";
type Move = { relation: string; count: number };

export function mergeRelationLabel(lang: Parameters<typeof translateUi>[0], relation: string) {
  const labels: Record<string, [string, string]> = {
    applications: ["Applications", "Başvurular"], documents: ["Documents", "Belgeler"],
    education_records: ["Education history", "Eğitim geçmişi"], student_education_records: ["Education records", "Eğitim kayıtları"],
    external_contacts: ["Inbox conversations", "Inbox konuşmaları"], follow_ups: ["Follow-ups", "Takip görevleri"],
    leads: ["Linked leads", "Bağlı lead kayıtları"], notes: ["Notes", "Notlar"],
  };
  const label = labels[relation];
  return label ? translateUi(lang, label[0], label[1]) : relation;
}

type Preview={sourceId:number;targetId:number;canExecute:false;recordsChanged:0;matches:Record<string,boolean>;
  relationships:{group:string;source:number;target:number}[];blockers:string[];
  review?: {planHash:string;moves:Move[]}|{blocker:string};
  coverage:{directForeignKeys:number;inspectedForeignKeys:number;scopedOrUnclassifiedForeignKeys:number};};
export function StudentMergePreflight({candidateIds,onRequested}:{candidateIds:number[];onRequested?:()=>void}){
  const {user}=useAuth(),{t}=useI18n();
  const {lang}=useUiLanguage();
  const [open,setOpen]=useState(false),[source,setSource]=useState(""),[target,setTarget]=useState(""),[result,setResult]=useState<Preview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
  const scope=`${user?.id}:${user?.role}`,current=useRef(scope),controller=useRef<AbortController|null>(null);current.current=scope;
  useEffect(()=>{controller.current?.abort();setOpen(false);setResult(null);setBusy(false);setError(false);return()=>controller.current?.abort();},[scope]);
  if(user?.role!=="super_admin"||candidateIds.length<2)return null;
  function close(){controller.current?.abort();setOpen(false);setResult(null);setBusy(false);setError(false);}
  async function preview(){
    controller.current?.abort();const abort=new AbortController();controller.current=abort;setBusy(true);setError(false);setResult(null);
    try{
      const response=await apiFetch("/api/admin/data-quality/student-merge/preview",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({sourceId:Number(source),targetId:Number(target),expectedActorId:user!.id}),signal:abort.signal});
      if(!response.ok)throw new Error("MERGE_PREVIEW_FAILED");
      const data=await response.json() as Preview;
      if(!abort.signal.aborted&&current.current===scope)setResult(data);
    }catch{if(!abort.signal.aborted&&current.current===scope)setError(true);}
    finally{if(!abort.signal.aborted&&current.current===scope)setBusy(false);}
  }
  async function requestApproval() {
    if (!result?.review || !("planHash" in result.review)) return;
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    setBusy(true);
    setError(false);
    try {
      const response = await apiFetch(mergeReviewUrl, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: result.sourceId, targetId: result.targetId, expectedActorId: user!.id, planHash: result.review.planHash }),
        signal: abort.signal });
      if (!response.ok) throw new Error("MERGE_REQUEST_FAILED");
      if (!abort.signal.aborted && current.current === scope) {
        close();
        onRequested?.();
      }
    } catch { if (!abort.signal.aborted && current.current === scope) setError(true); }
    finally { if (!abort.signal.aborted && current.current === scope) setBusy(false); }
  }
  return <><Button size="sm" variant="outline" onClick={()=>{setSource(String(candidateIds[0]));setTarget(String(candidateIds[1]));setResult(null);setOpen(true);}}>{t("studentMerge.preview")}</Button>
    <Dialog open={open} onOpenChange={value=>{if(!value)close();}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>{t("studentMerge.title")}</DialogTitle><DialogDescription>{result?.review && "planHash" in result.review
        ? translateUi(lang, "Review which records will move before requesting approval.", "Onay istemeden önce taşınacak kayıtları inceleyin.")
        : t("studentMerge.notice")}</DialogDescription></DialogHeader>
      <div className="grid grid-cols-2 items-end gap-3"><div><Label htmlFor="merge-source">{t("studentMerge.source")}</Label><Input id="merge-source" type="number" min="1" max="2147483647" value={source} disabled={busy} onChange={event=>{setSource(event.target.value);setResult(null);}}/></div>
        <div><Label htmlFor="merge-target">{t("studentMerge.target")}</Label><Input id="merge-target" type="number" min="1" max="2147483647" value={target} disabled={busy} onChange={event=>{setTarget(event.target.value);setResult(null);}}/></div></div>
      <Button disabled={busy||!source||!target||source===target} onClick={()=>void preview()}>{busy?t("common.loading"):t("studentMerge.preview")}</Button>
      {error&&<p role="alert" className="text-sm text-destructive">{t("studentMerge.error")}</p>}
      {result&&<div className="space-y-3 text-sm">
        {result.review && "planHash" in result.review ? <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
          <p className="font-medium">{translateUi(lang, "Ready for independent approval", "Bağımsız onaya hazır")}</p>
          <p>{translateUi(lang, "The target profile is kept. The source profile is archived and its linked records are moved.", "Hedef profil korunur. Kaynak profil arşivlenir ve bağlı kayıtları taşınır.")}</p>
          {!!result.review.moves.length && <ul className="list-disc ps-5">{result.review.moves.map(move =>
            <li key={move.relation}>{mergeRelationLabel(lang, move.relation)} · {move.count}</li>)}</ul>}
          <Button size="sm" disabled={busy} onClick={() => void requestApproval()}>{translateUi(lang, "Request approval", "Onay iste")}</Button>
        </div> : <p role="status" className="rounded-lg bg-muted p-3">{t("studentMerge.closed")}</p>}
        <div className="space-y-1">{Object.entries(result.matches).map(([key,match])=><p key={key}>{t(`studentMerge.match_${key}`)}: {t(match?"studentMerge.matchYes":"studentMerge.matchNo")}</p>)}</div>
        <div className="rounded-lg border p-3"><p className="mb-2 font-medium">{t("studentMerge.relations")}</p>
          <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground"><span/><span>#{result.sourceId}</span><span>#{result.targetId}</span></div>
          {result.relationships.map(row=><div key={row.group} className="grid grid-cols-3 gap-2 border-t py-2"><span className="break-words">{t(`studentMerge.group_${row.group}`)}</span><span>{row.source}</span><span>{row.target}</span></div>)}
        </div>
        <p>{t("studentMerge.coverage",{count:result.coverage.inspectedForeignKeys,total:result.coverage.directForeignKeys})}</p>
        {(!result.review || !("planHash" in result.review)) && <ul className="list-disc space-y-1 ps-5">{result.blockers.map(code=><li key={code}>{t(`studentMerge.block_${code}`)}</li>)}</ul>}
      </div>}
    </DialogContent></Dialog>
  </>;
}
