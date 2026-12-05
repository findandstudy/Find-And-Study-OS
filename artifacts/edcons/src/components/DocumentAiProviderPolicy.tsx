import {useEffect,useRef,useState} from "react";
import {customFetch} from "@workspace/api-client-react";
import {useI18n} from "@/hooks/use-i18n";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";
const SCOPES=["public_apply","embed","staff","agent","student_intake"];
type Backup={provider:string;connectionKey:string;model:string;scopes:string[]};
type Snapshot={id:number;provider:string;model:string;providerPolicyVersion:string;rules:{documentAiConnectionKey?:string;documentAiFallbacks?:{fallbacks:Backup[]}}};
const baseKey=(p:string)=>p==="anthropic"?"claude":p;
export function DocumentAiProviderPolicy({id,onSaved}:{id?:number;onSaved:(row:Snapshot)=>void}){
 const {t}=useI18n(),[snapshot,setSnapshot]=useState<Snapshot|null>(null),[key,setKey]=useState("");
 const currentId=useRef(id);currentId.current=id;
 const [backups,setBackups]=useState<Backup[]>([]),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[saved,setSaved]=useState(false);
 async function refresh(){if(!id)return;const requested=id;setBusy(true);setError("");setConfirmed(false);try{
  const {extractor}=await customFetch<{extractor:Snapshot}>(`/api/ai-extractors/${id}`);if(currentId.current!==requested)return;setSnapshot(extractor);setKey(extractor.rules.documentAiConnectionKey||baseKey(extractor.provider));setBackups((extractor.rules.documentAiFallbacks?.fallbacks||[]).map(({provider,connectionKey,model,scopes})=>({provider,connectionKey,model,scopes})));
 }catch{if(currentId.current===requested)setError(t("documentAiPolicy.refresh"));}finally{if(currentId.current===requested)setBusy(false);}}
 useEffect(()=>{setSnapshot(null);void refresh();},[id]);
 function changed(next:Backup[]){setBackups(next);setConfirmed(false);setSaved(false);}
 function change(i:number,next:Partial<Backup>){changed(backups.map((b,n)=>n===i?{...b,...next}:b));}
 async function save(){if(!snapshot||snapshot.id!==id||!confirmed||busy)return;const requested=id;setBusy(true);setError("");setSaved(false);try{
  const {extractor}=await customFetch<{extractor:Snapshot}>(`/api/ai-extractors/${snapshot.id}/document-ai-policy`,{method:"PUT",body:JSON.stringify({expectedVersion:snapshot.providerPolicyVersion,confirm:true,connectionKey:key,fallbacks:backups})});if(currentId.current!==requested)return;setSnapshot(extractor);setConfirmed(false);setSaved(true);onSaved(extractor);
 }catch{if(currentId.current===requested)setError(t("documentAiPolicy.refresh"));}finally{if(currentId.current===requested)setBusy(false);}}
 return <Card data-testid="document-ai-provider-policy"><CardHeader><CardTitle className="text-sm">{t("documentAiPolicy.title")}</CardTitle></CardHeader><CardContent className="space-y-4">
  <p className="text-xs text-muted-foreground">{t("documentAiPolicy.hint")}</p>
  {!id?<p>{t("aiExtractor.testSaveFirst")}</p>:<><Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>void refresh()}>{t("common.retry")}</Button>{snapshot&&<>
   <p className="text-sm">{t("documentAiPolicy.savedPrimary")}: {snapshot.provider} · {snapshot.model}</p>
   <Label htmlFor="doc-ai-primary">{t("documentAiPolicy.connection")}</Label><Input id="doc-ai-primary" value={key} maxLength={80} disabled={busy} onChange={e=>{setKey(e.target.value);setConfirmed(false);setSaved(false);}}/>
   {backups.map((b,i)=><fieldset key={i} disabled={busy} className="rounded-lg border p-3 space-y-3"><legend className="text-sm px-1">{t("documentAiPolicy.backup")} {i+1}</legend>
    <div className="grid gap-3 sm:grid-cols-3">
     <label className="space-y-2 text-sm">{t("aiExtractor.provider")}<select className="block w-full h-9 rounded-lg border bg-background px-2" value={b.provider} onChange={e=>change(i,{provider:e.target.value,connectionKey:baseKey(e.target.value),model:""})}>{["anthropic","openai","gemini"].map(p=><option key={p}>{p}</option>)}</select></label>
     <label className="space-y-2 text-sm">{t("documentAiPolicy.connection")}<Input value={b.connectionKey} maxLength={80} onChange={e=>change(i,{connectionKey:e.target.value})}/></label>
     <label className="space-y-2 text-sm">{t("aiExtractor.model")}<Input value={b.model} maxLength={120} onChange={e=>change(i,{model:e.target.value})}/></label>
    </div>
    <div className="flex flex-wrap gap-3">{SCOPES.map(s=><label key={s} className="flex gap-2 text-xs items-center"><input type="checkbox" checked={b.scopes.includes(s)} onChange={e=>change(i,{scopes:e.target.checked?[...b.scopes,s]:b.scopes.filter(x=>x!==s)})}/>{t(`aiExtractor.scope_${s}`)}</label>)}</div>
    <Button type="button" size="sm" variant="ghost" onClick={()=>changed(backups.filter((_,n)=>n!==i))}>{t("common.remove")}</Button>
   </fieldset>)}
   <Button type="button" size="sm" variant="outline" disabled={busy||backups.length>=2} onClick={()=>changed([...backups,{provider:"openai",connectionKey:"openai",model:"",scopes:[]}])}>{t("documentAiPolicy.addBackup")}</Button>
   {!backups.length&&<p className="text-xs text-muted-foreground">{t("documentAiPolicy.noBackup")}</p>}
   <label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>{t("documentAiPolicy.confirm")}</label>
   <Button type="button" disabled={busy||!confirmed||backups.some(b=>!b.model.trim()||!b.scopes.length)} onClick={()=>void save()}>{t("documentAiPolicy.save")}</Button>
  </>}</>}
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{saved&&<p role="status">{t("documentAiPolicy.saved")}</p>}
 </CardContent></Card>;
}
