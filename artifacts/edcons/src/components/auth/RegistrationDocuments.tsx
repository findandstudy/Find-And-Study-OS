import { useEffect, useRef, useState } from "react";
import { Loader2, Sparkles, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { useProgramDocRequirements, useResolveDocMeta } from "@/lib/programDocTypes";
import { useDocumentAiDisclosure } from "@/components/DocumentAiDisclosure";
import { applicationAnalysisDocuments, applicationDocumentFields } from "@/lib/applicationDocumentReview";
import { DropZone, type UploadedDoc } from "@/pages/public/PublicProgramApplicationDialog";
import { toLatinUpper } from "@/lib/textTransform";
import { detailKeys, type Details, type RegistrationDraft, type SuggestedIdentity } from "./registrationDraft";
import { analysisBatches, mergeAnalysis } from "./registrationAnalysis";
import type { SchoolField } from "@workspace/api-zod/student-registration";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

export default function RegistrationDocuments({ programId, school, initial, onContinue, disabled = false }: {
  school:SchoolField;
  programId: number; initial?:RegistrationDraft|null; disabled?:boolean;
  onContinue:(draft:RegistrationDraft, identity:SuggestedIdentity)=>void;
}) {
  const { t, lang } = useI18n();
  const tr = lang === "tr";
  const [docs,setDocs] = useState<Record<string,UploadedDoc>>(() => initial?.programId===programId ? initial.docs : {});
  const [session] = useState(()=>crypto.randomUUID());
  const requirements = useProgramDocRequirements(programId);
  const resolve = useResolveDocMeta();
  const [processing,setProcessing] = useState(0);
  const [analyzing,setAnalyzing] = useState(false);
  const [progress,setProgress] = useState("");
  const [error,setError] = useState("");
  const pending = useRef<AbortController|null>(null);
  useEffect(()=>()=>{pending.current?.abort();pending.current=null;},[]);
  const analyzable = applicationAnalysisDocuments(docs);
  const disclosure = useDocumentAiDisclosure(analyzable.length>0,docs,session);
  const slots = (requirements.data?.length ? [...requirements.data] :
    [{documentType:"other",mandatory:true,sortOrder:0}])
    .sort((a,b)=>Number(b.mandatory)-Number(a.mandatory)||(a.sortOrder??0)-(b.sortOrder??0))
    .map(row=>{
      const meta = resolve(row.documentType);
      return {...meta, key:row.documentType.toLowerCase(), required:row.mandatory, labelKey:"apply.docLabel_"+meta.key};
    });
  const files = slots.flatMap(slot=>Object.hasOwn(docs,slot.key)?[docs[slot.key]]:[]);
  const missing = slots.filter(slot=>slot.required&&!Object.hasOwn(docs,slot.key));
  const tooLarge = files.reduce((sum,item)=>sum+item.base64.length,0)>Math.ceil(20*1024*1024*4/3)+64;
  const blocked = !files.length || !!missing.length || tooLarge || !!processing || disabled || analyzing || requirements.isFetching;

  function proceed(extracted?:unknown, hasConflicts=false) {
    const values = applicationDocumentFields(extracted,true);
    const details:Details = {};
    for (const key of detailKeys(school)) {
      const value = values[key];
      if (value && (!["dateOfBirth","passportExpiry","passportIssueDate"].includes(key) || /^\d{4}-\d{2}-\d{2}$/.test(value))) details[key]=value;
    }
    const identity:SuggestedIdentity = {};
    if (values.firstName) identity.firstName=toLatinUpper(values.firstName);
    if (values.lastName) identity.lastName=toLatinUpper(values.lastName);
    if (extracted && !Object.keys(details).length && !Object.keys(identity).length) {
      setError(t("studentIntake.analysisFailed")); return;
    }
    const sameDraft = initial?.programId===programId && initial.docs===docs;
    if (sameDraft) {
      for (const key of detailKeys(school)) {
        if (Object.hasOwn(initial.details,key)) details[key]=initial.details[key];
      }
    }
    onContinue({programId,docs:files.length===Object.keys(docs).length ? docs : Object.fromEntries(files.map(doc=>[doc.key,doc])),
      details,hasConflicts:hasConflicts || (sameDraft && !!initial.hasConflicts)},identity);
  }

  async function analyze() {
    if (blocked || pending.current || !disclosure.accepted || !analyzable.length) return;
    const groups = analysisBatches(analyzable);
    if (!groups) {setError(t("studentIntake.fileLimit")); return;}
    const controller = new AbortController();
    pending.current=controller;
    setAnalyzing(true); setError("");
    const results: unknown[] = [];
    try {
      for (const [index,group] of groups.entries()) {
        if (pending.current!==controller || controller.signal.aborted) return;
        setProgress(groups.length>1 ? (index+1)+" / "+groups.length : "");
        const timeout = window.setTimeout(()=>controller.abort(),125000);
        try {
          const response=await fetch(BASE_URL+"/api/public/ai/extract-document",{
            method:"POST",signal:controller.signal,
            headers:{"Content-Type":"application/json","X-Application-Session":session},
            body:JSON.stringify({documents:group.map(doc=>({label:doc.label,type:doc.isImage?"image":"pdf",
              data:doc.base64,mediaType:doc.mediaType})),...disclosure.consent}),
          });
          const payload=await response.json().catch(()=>null);
          if (pending.current!==controller) return;
          if (!response.ok || !payload?.extracted) {
            setError(["AI_PROVIDER_POLICY_REFRESH_REQUIRED","AI_PROVIDER_CONSENT_REQUIRED"].includes(payload?.error)
              ? disclosure.refreshMessage : response.status===413 ? t("studentIntake.fileLimit")
              : t("studentIntake.analysisFailed"));
            return;
          }
          results.push(payload.extracted);
        } finally {window.clearTimeout(timeout);}
      }
      const {values,conflicts}=mergeAnalysis(results);
      proceed(values,conflicts.size>0);
    } catch {
      if (pending.current===controller) setError(t("studentIntake.analysisFailed"));
    } finally {
      if (pending.current===controller) {pending.current=null;setAnalyzing(false);setProgress("");}
    }
  }

  if (requirements.isError) return <div role="alert" className="space-y-2">
    <p>{tr?"Belge listesi alınamadı.":"We couldn’t load the document list."}</p>
    <Button type="button" variant="outline" onClick={()=>void requirements.refetch()}>{t("common.retry")}</Button>
  </div>;
  if (!requirements.isSuccess) return <p role="status">{t("common.loading")}</p>;
  return <section aria-labelledby="registration-documents-title" className="min-w-0 space-y-5 rounded-2xl border bg-card p-4 shadow-sm sm:p-6">
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="registration-documents-title" className="text-lg font-semibold">{t("apply.stepDocuments")}</h3>
        <span role="status" className="text-xs font-medium text-muted-foreground">{t("apply.uploaded",{count:String(files.length),total:String(slots.length)})}</span>
      </div>
      <p className="text-sm text-muted-foreground">{tr?"Dosyaları bırak, seç veya telefonunla tara.":"Drop your files, choose them from your device or scan with your camera."}</p>
      <p className="text-xs text-muted-foreground">PDF, JPG, PNG · {tr?"Dosya başına 5 MB, toplam 20 MB":"5 MB per file, 20 MB total"}</p>
    </div>
    <fieldset disabled={analyzing || disabled} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {slots.map(slot=><DropZone key={slot.key} docType={slot} uploaded={Object.hasOwn(docs,slot.key)?docs[slot.key]:undefined}
        applicationSession={session} onProcessing={busy=>setProcessing(value=>value+(busy?1:-1))}
        onUpload={doc=>{setError("");setDocs(current=>({...current,[slot.key]:doc}));}}
        onRemove={()=>{setError("");setDocs(current=>{const next={...current};delete next[slot.key];return next;});}} />)}
    </fieldset>
    {!!files.length && !!missing.length && <p className="text-sm text-muted-foreground">{t("apply.missingRequired",{docs:missing.map(slot=>slot.label).join(", ")})}</p>}
    {!slots.some(slot=>slot.required)&&!files.length&&<p className="text-sm text-muted-foreground">{tr?"Devam etmek için en az bir belge ekle.":"Add at least one supporting document to continue."}</p>}
    {tooLarge&&<p role="alert" className="text-sm text-destructive">{tr?"Toplam belge boyutu 20 MB’ı aşıyor.":"Documents exceed 20 MB in total."}</p>}
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    {!!analyzable.length && <>
      <fieldset disabled={analyzing || disabled}>{disclosure.disclosure}</fieldset>
      <Button type="button" disabled={blocked || !disclosure.accepted} className="h-auto min-h-11 w-full whitespace-normal gap-2"
        onClick={()=>void analyze()}>{analyzing?<Loader2 className="size-4 animate-spin"/>:<Sparkles className="size-4"/>}
        <span aria-live="polite">{analyzing?t("apply.aiAnalyzing")+" "+progress:t("apply.analyzeWithAi")}</span></Button>
    </>}
    <Button type="button" variant={analyzable.length?"outline":"default"} disabled={blocked}
      onClick={()=>proceed()} className="h-auto min-h-11 w-full whitespace-normal gap-2">
      {initial?.docs===docs?t("apply.continueToReview"):tr?"Bilgilerimi elle gireceğim":"Enter my details manually"}<ArrowRight className="size-4" />
    </Button>
  </section>;
}
