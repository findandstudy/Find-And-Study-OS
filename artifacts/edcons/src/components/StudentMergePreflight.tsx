import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { apiFetch } from "@/lib/apiFetch";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Preview={sourceId:number;targetId:number;canExecute:false;recordsChanged:0;matches:Record<string,boolean>;
  relationships:{group:string;source:number;target:number}[];blockers:string[];
  coverage:{directForeignKeys:number;inspectedForeignKeys:number;scopedOrUnclassifiedForeignKeys:number};};
export function StudentMergePreflight({candidateIds}:{candidateIds:number[]}){
  const {user}=useAuth(),{t}=useI18n();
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
  return <><Button size="sm" variant="outline" onClick={()=>{setSource(String(candidateIds[0]));setTarget(String(candidateIds[1]));setResult(null);setOpen(true);}}>{t("studentMerge.preview")}</Button>
    <Dialog open={open} onOpenChange={value=>{if(!value)close();}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>{t("studentMerge.title")}</DialogTitle><DialogDescription>{t("studentMerge.notice")}</DialogDescription></DialogHeader>
      <div className="grid grid-cols-2 items-end gap-3"><div><Label htmlFor="merge-source">{t("studentMerge.source")}</Label><Input id="merge-source" type="number" min="1" max="2147483647" value={source} disabled={busy} onChange={event=>{setSource(event.target.value);setResult(null);}}/></div>
        <div><Label htmlFor="merge-target">{t("studentMerge.target")}</Label><Input id="merge-target" type="number" min="1" max="2147483647" value={target} disabled={busy} onChange={event=>{setTarget(event.target.value);setResult(null);}}/></div></div>
      <Button disabled={busy||!source||!target||source===target} onClick={()=>void preview()}>{busy?t("common.loading"):t("studentMerge.preview")}</Button>
      {error&&<p role="alert" className="text-sm text-destructive">{t("studentMerge.error")}</p>}
      {result&&<div className="space-y-3 text-sm">
        <p role="status" className="rounded-lg bg-muted p-3">{t("studentMerge.closed")}</p>
        <div className="space-y-1">{Object.entries(result.matches).map(([key,match])=><p key={key}>{t(`studentMerge.match_${key}`)}: {t(match?"studentMerge.matchYes":"studentMerge.matchNo")}</p>)}</div>
        <div className="rounded-lg border p-3"><p className="mb-2 font-medium">{t("studentMerge.relations")}</p>
          <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground"><span/><span>#{result.sourceId}</span><span>#{result.targetId}</span></div>
          {result.relationships.map(row=><div key={row.group} className="grid grid-cols-3 gap-2 border-t py-2"><span className="break-words">{t(`studentMerge.group_${row.group}`)}</span><span>{row.source}</span><span>{row.target}</span></div>)}
        </div>
        <p>{t("studentMerge.coverage",{count:result.coverage.inspectedForeignKeys,total:result.coverage.directForeignKeys})}</p>
        <ul className="list-disc space-y-1 ps-5">{result.blockers.map(code=><li key={code}>{t(`studentMerge.block_${code}`)}</li>)}</ul>
      </div>}
    </DialogContent></Dialog>
  </>;
}
