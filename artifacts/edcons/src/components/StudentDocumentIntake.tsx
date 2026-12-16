import { GpaInput } from "@/components/GpaInput";
import { ExamScoreInput } from "@/components/ExamScoreInput";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { applicationDocumentLabel } from "@/lib/applicationDocumentLabel";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DocumentScanner } from "@/components/DocumentScanner";
import { createDocumentRecord, uploadDocumentFile } from "@/lib/uploadDocumentFile";
import { validateApplicationDocumentFileObj } from "@/lib/fileUploadValidation";
import { Loader2, Camera, CheckCircle2 } from "lucide-react";

const TYPES = ["passport", "diploma", "transcript", "photo", "language_certificate", "cv", "motivation_letter", "recommendation", "other"];
const FIELDS: Record<string,string> = { firstName:"firstName",lastName:"lastName",nationality:"nationality",dateOfBirth:"dateOfBirth",cityOfBirth:"cityOfBirth",addressCity:"addressCity",gender:"gender",passportNumber:"passportNumber",passportIssueDate:"issueDate",passportExpiry:"expiryDate",motherName:"motherName",fatherName:"fatherName",address:"address",highSchool:"highSchool",universityBachelor:"universityBachelor",universityMaster:"universityMaster",graduationYear:"graduationYear",gpa:"gpa",languageScore:"languageScore" };
type Item = { file: File; type: string };
type ProviderPolicy = { hash: string; providers: { provider: string; model: string }[] };

async function loadProviderPolicy(): Promise<ProviderPolicy> {
  const data = await customFetch<ProviderPolicy>("/api/students/me/document-intake/provider-policy");
  if (typeof data?.hash !== "string" || !data.hash.trim() ||
    !Array.isArray(data.providers) || !data.providers.length ||
    data.providers.some(item => typeof item?.provider !== "string" || !item.provider.trim() ||
      typeof item?.model !== "string" || !item.model.trim())) {
    throw new Error("INTAKE_AI_UNAVAILABLE");
  }
  return data;
}
type Proposal = { proposalId: string; fields: Record<string,string|number>; current: Record<string,unknown>; mode: "ai"|"manual"; types?:Record<string,string> };

export function StudentDocumentIntake({open,onClose,initialType="other",initialLabel,applicationId,noteId,onSaved,existingDocuments=[]}: {
  open:boolean;onClose:()=>void;initialType?:string;initialLabel?:string;applicationId?:number;noteId?:number;onSaved?:(documentIds:number[])=>void;
  existingDocuments?:{id:number;name:string}[];
}) {
  const {user}=useAuth(true); const {t}=useI18n(); const qc=useQueryClient();
  const documentLabel = (type: string) => type === initialType && initialLabel
    ? initialLabel : applicationDocumentLabel(t, type);
  const impersonating=(user as {isImpersonating?:boolean}|undefined)?.isImpersonating === true;
  const owner=useRef(user?.id); owner.current=user?.id;
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const [boundOwner,setBoundOwner]=useState(user?.id);
  const pendingObjects=useRef<Record<number,Awaited<ReturnType<typeof uploadDocumentFile>>>>({});
  const [items,setItems]=useState<Item[]>([]); const [saved,setSaved]=useState<number[]>([]);
  const [readConsent,setReadConsent]=useState(false); const [approveConsent,setApproveConsent]=useState(false);
  const [readConsentHash,setReadConsentHash]=useState<string|null>(null);
  const [busy,setBusy]=useState(false); const [error,setError]=useState(""); const [done,setDone]=useState(false);
  const [proposal,setProposal]=useState<Proposal|null>(null); const [values,setValues]=useState<Record<string,string>>({});
  const [approvedTypes,setApprovedTypes]=useState<Record<string,string>>({});
  const [selected,setSelected]=useState<Record<string,boolean>>({}); const [scanner,setScanner]=useState(false);
  const {data:profile}=useQuery<any>({queryKey:["student-intake-profile",user?.id],queryFn:()=>customFetch("/api/students/me"),enabled:open&&user?.role==="student",retry:false});
  const {data:policy, isFetching:policyLoading, isError:policyFailed, refetch:retryPolicy} = useQuery({
    queryKey: ["student-document-provider-policy", user?.id],
    queryFn: loadProviderPolicy, enabled: open && user?.role === "student" && !impersonating,
    retry: false, staleTime: 0,
  });
  const providerPolicy = policyFailed || policyLoading ? undefined : policy;
  useEffect(()=>{setReadConsent(false);},[providerPolicy?.hash]);
  const existingDocumentKey=existingDocuments.map(document=>document.id).join(",");
  useEffect(()=>{if(open){setBoundOwner(user?.id);pendingObjects.current={};setItems([]);setSaved(existingDocumentKey?existingDocumentKey.split(",").map(Number):[]);setReadConsent(false);setApproveConsent(false);setProposal(null);setValues({});setSelected({});setApprovedTypes({});setError("");setDone(false);setScanner(false);}},[open,user?.id,existingDocumentKey]);
  function addFiles(files:File[]) {
    if(busy||saved.length||Object.keys(pendingObjects.current).length)return;
    const next=[...new Map([...items,...files.map(file=>({file,type:initialType}))].map(x=>[`${x.file.name}|${x.file.size}|${x.file.lastModified}`,x])).values()];
    if(next.length>5||next.reduce((n,x)=>n+x.file.size,0)>10*1024*1024||files.some(f=>!validateApplicationDocumentFileObj(f).valid)){setError(t("studentIntake.fileLimit"));return;}
    setItems(next);setError("");
  }
  async function invalidate(documentIds:number[]=saved){for(const key of ["student-document-review-requests","student-documents","apply-existing-docs","student-me","student-intake-profile","course-finder-self-student","student-missing-docs","/api/auth/me"])await qc.invalidateQueries({queryKey:[key]});onSaved?.(documentIds);}
  async function prepare(mode:"ai"|"manual"|"save") {
    if(!profile?.id||!user||busy||(!items.length&&!saved.length)||(mode==="ai"&&(!readConsent||readConsentHash!==providerPolicy?.hash||impersonating||!providerPolicy||policyLoading)))return;
    const actor=user.id; const assertOwner=()=>{if(!alive.current||owner.current!==actor)throw new Error("account changed");};
    setBusy(true);setError(""); let ids=[...saved];
    try{
      // Resume partial batches using registered IDs. Never overwrite an existing file.
      for(let i=ids.length;i<items.length;i++){
        assertOwner();const item=items[i];
        let uploaded=pendingObjects.current[i];
        if(uploaded){
          const known=await customFetch<any[]>("/api/documents");assertOwner();
          const found=known.find(d=>d.fileKey===uploaded.fileKey&&d.studentId===profile.id&&(d.applicationId??null)===(applicationId??null));
          if(found){ids=[...ids,found.id];setSaved(ids);continue;}
        }else{uploaded=await uploadDocumentFile(item.file);assertOwner();pendingObjects.current[i]=uploaded;}
        const doc=await createDocumentRecord({name:`${profile.firstName} ${profile.lastName} - ${item.file.name}`,type:item.type,studentId:profile.id,applicationId,respondingToNoteId:i===0?noteId:undefined,...uploaded,originalFileName:item.file.name});assertOwner();
        ids=[...ids,doc.id];setSaved(ids);
      }
      await invalidate(ids);assertOwner();
      if(mode==="save"){setDone(true);return;}
      const next=await customFetch<Proposal>("/api/students/me/document-intake/preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({documentIds:ids,mode,consent:true,...(mode==="ai"?{providerPolicyHash:providerPolicy!.hash}:{})})});assertOwner();
      setProposal(next);setValues(Object.fromEntries(Object.keys(next.mode==="manual"?FIELDS:next.fields).map(k=>[k,String(next.fields[k]??next.current[k]??"")])));setSelected({});setApprovedTypes({});setApproveConsent(false);
    }catch(error){
      if(!alive.current||owner.current!==actor)return;
      const previewFailed=ids.length>0&&ids.length>=items.length;
      const noFields=(error as {data?:{error?:string}})?.data?.error==="INTAKE_NO_FIELDS";
      setError(t(noFields?"studentIntake.noFields":previewFailed?"studentIntake.unavailable":"account.toastUploadFailed"));
    }
    finally{if(alive.current&&owner.current===actor)setBusy(false);}
  }
  async function approve(){
    if(!proposal||!approveConsent||busy||impersonating)return;
    const changes=Object.fromEntries(Object.entries(values).filter(([k,v])=>selected[k]&&v.trim()).map(([k,v])=>[k,k==="graduationYear"?Number(v):v]));
    const reviewOnly=!Object.keys(changes).length&&!Object.keys(approvedTypes).length;
    setBusy(true);setError("");const actor=user?.id;
    try{await customFetch("/api/students/me/document-intake/approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({proposalId:proposal.proposalId,changes,documentTypes:approvedTypes,consent:true,reviewOnly})});if(!alive.current||owner.current!==actor)return;await invalidate();setDone(true);}
    catch{if(alive.current&&owner.current===actor)setError(t("studentIntake.refresh"));}finally{if(alive.current&&owner.current===actor)setBusy(false);}
  }
  return <>
    <Dialog open={open&&user?.role==="student"&&boundOwner===user.id} onOpenChange={v=>{if(!v&&!busy)onClose();}}>
      <DialogContent className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto" onEscapeKeyDown={e=>{if(busy)e.preventDefault();}} onInteractOutside={e=>{if(busy)e.preventDefault();}}>
        <DialogHeader className="pe-7">
          <DialogTitle>{t("studentIntake.title")}</DialogTitle>
          {initialLabel && !done && !proposal && <p className="text-sm font-medium text-primary" style={{overflowWrap:"anywhere"}}>{initialLabel}</p>}
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t("studentIntake.hint")}</p>
        {impersonating&&<p role="status" className="rounded-lg border p-3 text-sm">{t("studentIntake.directSessionRequired")}</p>}
        {done?<div role="status" className="space-y-4"><CheckCircle2 className="text-green-600"/><p>{t(proposal?"studentIntake.profileSaved":"studentIntake.filesSaved")}</p><Button onClick={onClose}>{t("common.close")}</Button></div>:<>
          {!proposal&&<>
            {existingDocuments.length>0 ? <ul className="text-sm space-y-2">{existingDocuments.map(document=><li key={document.id} className="break-words rounded-lg border p-3">{document.name}</li>)}</ul> : <>
            <Label className="block rounded-xl border-2 border-dashed p-6 text-center cursor-pointer" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();addFiles(Array.from(e.dataTransfer.files));}}>
              {t("account.dragOrClick")}
              <Input type="file" multiple accept="application/pdf,image/jpeg,image/png" className="mt-3" disabled={busy||!!saved.length||!!Object.keys(pendingObjects.current).length} onChange={e=>addFiles(Array.from(e.target.files||[]))}/>
            </Label>
            <p className="text-xs text-muted-foreground">{t("studentIntake.fileLimit")}</p>
            <Button variant="outline" disabled={busy||!!saved.length||!!Object.keys(pendingObjects.current).length} onClick={()=>setScanner(true)}><Camera className="h-4 w-4 mr-2"/>{t("scanner.scanWithCamera")}</Button>
            </>}
            <ul className="space-y-2">{items.map((item,i)=><li key={i} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm"><span className="min-w-0 flex-1 break-words">{item.file.name}</span>{saved[i]?<CheckCircle2 className="w-4 h-4 text-green-600"/>:<><select aria-label={`${t("account.documentType")}: ${item.file.name}`} value={item.type} disabled={busy||!!Object.keys(pendingObjects.current).length} className="max-w-full rounded-lg border p-2" onChange={e=>setItems(xs=>xs.map((x,n)=>n===i?{...x,type:e.target.value}:x))}>{[...new Set([initialType,...TYPES])].map(type=><option key={type} value={type}>{documentLabel(type)}</option>)}</select><Button variant="ghost" disabled={busy||!!Object.keys(pendingObjects.current).length} onClick={()=>setItems(xs=>xs.filter((_,n)=>n!==i))}>{t("common.remove")}</Button></>}</li>)}</ul>
            {providerPolicy&&!impersonating&&<div className="rounded-lg border p-3 text-xs space-y-1"><p>{t("studentIntake.providers")}</p>{providerPolicy.providers.map((p,i)=><p key={i}>{i+1}. {p.provider} · {p.model}</p>)}</div>}
            {policyFailed&&!impersonating&&<div role="alert" className="space-y-2 rounded-lg border p-3 text-sm text-destructive"><p>{t("studentIntake.unavailable")}</p><Button variant="outline" size="sm" onClick={()=>void retryPolicy()} disabled={policyLoading}>{t("common.retry")}</Button></div>}
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={readConsent&&readConsentHash===providerPolicy?.hash} disabled={busy||impersonating||!providerPolicy||policyLoading} onChange={e=>{setReadConsent(e.target.checked);setReadConsentHash(e.target.checked?providerPolicy!.hash:null);}}/><span>{t("studentIntake.readConsent")}</span></label>
            <div className="flex flex-wrap gap-2"><Button disabled={(!items.length&&!saved.length)||!profile?.id||!readConsent||busy||impersonating||!providerPolicy||policyLoading} onClick={()=>void prepare("ai")}>{busy&&<Loader2 className="w-4 h-4 mr-2 animate-spin"/>}{t("studentIntake.read")}</Button>{!existingDocuments.length&&<Button variant="outline" disabled={!items.length||!profile?.id||busy} onClick={()=>void prepare("save")}>{t("studentIntake.saveOnly")}</Button>}{(saved.length===items.length||existingDocuments.length>0)&&saved.length>0&&<Button variant="outline" disabled={busy} onClick={()=>void prepare("manual")}>{t("studentIntake.manual")}</Button>}</div>
          </>}
          {proposal&&<div className="space-y-4">
            <h3 className="font-semibold">{t("studentIntake.review")}</h3>
            {proposal.mode==="manual"&&<p className="text-xs text-muted-foreground">{t("studentIntake.manual")}</p>}
            <ul className="text-xs text-muted-foreground">{items.map((x,i)=><li key={i}>{x.file.name}</li>)}</ul>
            {!existingDocuments.length&&!!Object.keys(proposal.types||{}).length&&<div className="rounded-xl border p-3 space-y-2"><h4 className="font-medium text-sm">{t("account.documentType")}</h4>{saved.map((id,i)=>proposal.types?.[id]&&<label key={id} className="flex flex-wrap gap-2 text-sm"><input type="checkbox" checked={!!approvedTypes[id]} onChange={e=>setApprovedTypes(old=>{const next={...old};if(e.target.checked)next[id]=proposal.types![id];else delete next[id];return next;})}/><span className="break-words">{items[i]?.file.name}: {documentLabel(proposal.types![id])}</span></label>)}</div>}
            {!Object.keys(values).length&&<p>{t("studentIntake.noFields")}</p>}
            {proposal.mode==="ai"&&<Button variant="outline" disabled={busy} onClick={()=>void prepare("manual")}>{t("studentIntake.manual")}</Button>}
            {Object.entries(values).map(([key,value])=><div key={key} className="rounded-xl border p-3 space-y-2">
              <label className="flex items-center gap-2 font-medium text-sm"><input type="checkbox" checked={!!selected[key]} disabled={busy} onChange={e=>setSelected(s=>({...s,[key]:e.target.checked}))}/>{t(`account.${FIELDS[key]}`)}</label>
              <p className="text-xs text-muted-foreground break-words">{t("studentIntake.current")}: {String(proposal.current[key]??"—")}</p>
              {key==="gender"?<select aria-label={t("account.gender")} value={value} disabled={busy} className="w-full rounded-lg border bg-background p-2" onChange={e=>setValues(v=>({...v,[key]:e.target.value}))}><option value="">—</option>{["male","female","other"].map(g=><option key={g} value={g}>{t(`account.gender_${g}`)}</option>)}</select>:key==="gpa"?<GpaInput value={value} disabled={busy} onChange={value=>setValues(v=>({...v,[key]:value}))}/>:key==="languageScore"?<ExamScoreInput value={value} disabled={busy} onChange={value=>setValues(v=>({...v,[key]:value}))}/>: <Input aria-label={t(`account.${FIELDS[key]}`)} value={value} disabled={busy} onChange={e=>setValues(v=>({...v,[key]:e.target.value}))}/>}
              {proposal.current[key]!=null&&String(proposal.current[key])!==value&&<p className="text-xs text-amber-700">{t("studentIntake.changed")}</p>}
            </div>)}
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={approveConsent} disabled={busy||impersonating} onChange={e=>setApproveConsent(e.target.checked)}/><span>{t("studentIntake.approveConsent")}</span></label>
            <Button disabled={busy||!approveConsent||impersonating} onClick={()=>void approve()}>{t(!Object.keys(approvedTypes).length&&!Object.keys(selected).some(k=>selected[k]&&values[k]?.trim())?"common.confirm":"studentIntake.approve")}</Button>
          </div>}
          {error&&<><p role="alert" className="text-sm text-destructive">{error}</p>{proposal&&<Button variant="outline" disabled={busy} onClick={()=>void prepare(proposal.mode)}>{t("common.retry")}</Button>}</>}
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t("account.cancelBtn")}</Button>
        </>}
      </DialogContent>
    </Dialog>
    <DocumentScanner open={scanner&&boundOwner===user?.id} onClose={()=>setScanner(false)} onCapture={file=>{addFiles([file]);setScanner(false);}}/>
  </>;
}
