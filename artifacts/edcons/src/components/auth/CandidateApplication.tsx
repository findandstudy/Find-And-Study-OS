import { useEffect, useRef, useState, type FormEvent } from "react";
import { customFetch } from "@workspace/api-client-react";
import { ArrowLeft, CheckCircle2, FileCheck2, Loader2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { performLogout } from "@/lib/logout";
import { clearAuthCache, clearStickyUser } from "@/lib/auth-cache";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toLatinUpper } from "@/lib/textTransform";
import type { Candidate, RegistrationDraft } from "./registrationDraft";
import { registrationSchoolField } from "@workspace/api-zod/student-registration";
import { RegistrationDetails } from "./RegistrationDetails";
import { StudentMatchingOnboarding, type StudentMatchingProfile, type ProgramMatch } from "./StudentMatchingOnboarding";

export default function CandidateApplication({candidate,intent,onSignIn}:{
  candidate:Pick<Candidate,"email"|"firstName"|"lastName">;intent?:string;onSignIn?:()=>void;
}) {
  const {t,lang}=useI18n();
  const tr=lang==="tr";
  const [profile,setProfile]=useState<StudentMatchingProfile|null>(null);
  const [program,setProgram]=useState<ProgramMatch|null>(null);
  const [draft,setDraft]=useState<RegistrationDraft|null>(null);
  const [name,setName]=useState({firstName:candidate.firstName,lastName:candidate.lastName});
  const heading=useRef<HTMLHeadingElement>(null);
  const programId=profile?.selectedProgramId;
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState("");
  const [submitted,setSubmitted]=useState(false);
  const [sent,setSent]=useState(false);
  const [retryNotice,setRetryNotice]=useState("");
  const [cooldown,setCooldown]=useState(0);
  useEffect(()=>{
    if (cooldown<=0) return;
    const timer=window.setTimeout(()=>setCooldown(n=>Math.max(0,n-1)),1000);
    return ()=>window.clearTimeout(timer);
  },[cooldown]);
  const [confirmed,setConfirmed]=useState(false);
  useEffect(()=>{
    if(profile || submitted) {heading.current?.focus({preventScroll:true});heading.current?.scrollIntoView({block:"start"});}
  },[profile,submitted]);
  function backToDocuments() {
    setProfile(null); setConfirmed(false); setMessage("");
    requestAnimationFrame(()=>document.getElementById("registration-documents-title")?.scrollIntoView({block:"start"}));
  }
  function refresh(){
    clearStickyUser();clearAuthCache();
    window.location.replace("/student");
  }

  async function resend() {
    if (saving || !submitted || !intent || cooldown) return;
    setSaving(true);setRetryNotice("");
    try {
      const result=await customFetch<{verificationSent?:boolean}>("/api/auth/resend-verification-email",{
        method:"POST",credentials:"include",headers:{"Content-Type":"application/json","X-Registration-Intent":intent},
        body:JSON.stringify({email:candidate.email})});
      setSent(result.verificationSent===true);
      setRetryNotice(result.verificationSent===false ? t("studentIntake.mailUnconfirmed") : t("studentIntake.checkLink"));
      setCooldown(60);
    } catch {
      setRetryNotice(t("studentIntake.mailUnconfirmed"));
    } finally {setSaving(false);}
  }

  async function submit(event:FormEvent) {
    event.preventDefault();
    if (!draft || saving || !confirmed || !programId || draft.programId!==programId) return;
    setSaving(true);setMessage("");
    try {
      const details=Object.fromEntries(Object.entries(draft.details).filter(([,v])=>v?.trim())
        .map(([key,value])=>[key,key==="graduationYear"?Number(value):value.trim()]));
      const receipt=await customFetch<{submitted:boolean;applicationId?:number;requiresVerification?:boolean;verificationSent?:boolean}>("/api/auth/registration/submit",{
        method:"POST",headers:{"Content-Type":"application/json",...(intent?{"X-Registration-Intent":intent}:{})},credentials:"include",
        body:JSON.stringify({confirmed:true,programId,matchingProfile:profile,details:{...details,...name},documents:Object.values(draft.docs).map(doc=>({
          label:doc.key,mediaType:doc.mediaType,data:doc.base64,
        }))}),
      });
      if (!receipt.submitted || (intent ? !receipt.requiresVerification : !receipt.applicationId)) throw new Error();
      setSent(receipt.verificationSent===true);
      if (receipt.verificationSent===true) setCooldown(60);
      setDraft(null);setSubmitted(true);
    } catch (error) {
      const problem=error as {status?:number;data?:{error?:string}};
      const code=problem.data?.error;
      if (code==="INVALID_DOCUMENTS"||code==="DOCUMENTS_REQUIRED") {
        backToDocuments();
        setMessage(tr?"Gerekli belgeleri ve dosya türlerini kontrol et.":"Check the required documents and file formats.");
      } else if (problem.status===409||problem.status===403) {
        setMessage(intent ? (tr?"Bu kayıt süresi dolmuş veya başvuru zaten alınmış olabilir. E-postanı kontrol et.":"This registration may have expired or already been submitted. Check your email.")
          :(tr?"Kayıt durumu değişti. Güncel durumu görmek için sayfayı yenile.":"The registration has changed. Refresh to check its current status."));
      } else if (problem.status===422||problem.status===400) {
        setMessage(tr?"Bilgilerini ve programın güncel koşullarını kontrol et.":"Check your details and the current program requirements.");
      } else setMessage(tr?"Gönderim doğrulanamadı. Yeniden denemeden önce kayıt durumunu kontrol et.":"Submission could not be confirmed. Check your status before trying again.");
    } finally {setSaving(false);}
  }

  return <div className={intent?"min-w-0":"grid min-h-dvh place-items-center bg-muted/40 p-4"}>
    <section className={intent?"min-w-0 space-y-5":"w-full min-w-0 max-w-xl space-y-5 rounded-2xl border bg-card p-5 shadow-sm sm:p-7"}>
      {!intent&&<div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="size-4"/>{tr?"E-posta doğrulandı":"Email verified"}</span>
        <Button type="button" disabled={saving} variant="ghost" onClick={()=>void performLogout()}>{t("dashboard.signOut")}</Button>
      </div>}
      {!submitted&&<div hidden={!!profile}>
        <StudentMatchingOnboarding language={lang} draft={draft}
          onChangeChoice={()=>{setDraft(null);setProgram(null);setMessage("");setConfirmed(false);}}
          onComplete={(answers,documents,identity,selected)=>{
            if (draft?.docs!==documents.docs) {
              setName({firstName:identity.firstName || candidate.firstName,lastName:identity.lastName || candidate.lastName});
            }
            setDraft(documents);setProgram(selected);setProfile(answers);setConfirmed(false);setMessage("");
          }}/>
      </div>}
      {(submitted||profile)&&<>
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold outline-none">{submitted?t("apply.appSubmitted"):t("apply.stepReview")}</h1>
        {program&&<div className="rounded-xl border bg-muted/30 p-4 [overflow-wrap:anywhere]">
          <p className="font-semibold">{program.name}</p><p className="text-sm text-muted-foreground">{program.universityName} · {program.country}</p>
          <p className="mt-2 text-xs text-muted-foreground">{[program.degree,program.language,program.field].filter(Boolean).join(" · ")}</p>
        </div>}
      </>}
      {message&&<div role="alert" className="space-y-2 text-sm text-destructive"><p>{message}</p>
        {!intent&&<Button type="button" variant="outline" onClick={refresh}>{tr?"Durumu kontrol et":"Check status"}</Button>}</div>}
      {submitted ? <div className="space-y-4" role="status">
        <p>{tr?"Başvurun kaydedildi. Belgelerin inceleme bekliyor.":"Your application is saved. Your documents are awaiting review."}</p>
        {intent?<div className="space-y-3">
          <div className="rounded-xl border bg-muted/40 p-4 text-sm [overflow-wrap:anywhere]">
            <p className="font-medium">{candidate.email}</p>
            <p className="mt-1">{retryNotice || t(sent?"studentIntake.checkLink":"studentIntake.mailUnconfirmed")}</p>
          </div>
          <Button className="w-full h-auto min-h-11 whitespace-normal" disabled={saving || cooldown>0} variant="outline" onClick={()=>void resend()}>
            {saving&&<Loader2 className="size-4 animate-spin me-2"/>}
            {t("studentIntake.resendLink")}
            {cooldown>0&&<span aria-live="off" className="ms-2 tabular-nums" dir="ltr">0{cooldown===60?1:0}:{String(cooldown%60).padStart(2,"0")}</span>}
          </Button>
          <Button className="w-full" onClick={onSignIn}>{t("login.signIn")}</Button>
        </div>:<Button className="w-full" onClick={refresh}>{tr?"Profilime git":"Go to my profile"}</Button>}
      </div> : profile && draft &&
        <form onSubmit={submit} className="space-y-4">
          <fieldset className="min-w-0 space-y-4" disabled={saving}>
            <ul className="space-y-2">{Object.values(draft.docs).map(doc=><li key={doc.key} className="flex min-w-0 items-center gap-2 text-sm">
              <FileCheck2 className="size-4 shrink-0 text-primary"/><span className="truncate">{doc.label} · {doc.file.name}</span></li>)}</ul>
            <Button type="button" variant="link" className="h-auto px-0" onClick={backToDocuments}>
              <ArrowLeft className="size-4 me-2"/>{t("apply.stepDocuments")}</Button>
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{candidate.email}</p>
              <p className="text-sm">{t("studentIntake.reviewDetails")}</p>
              {draft.hasConflicts && <p role="alert" className="text-sm font-medium text-amber-800 dark:text-amber-300">{t("studentIntake.conflictingFields")}</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                {(["firstName","lastName"] as const).map(key=><div key={key} className="min-w-0 space-y-1.5">
                  <Label htmlFor={"review-"+key}>{t("login."+key)}</Label>
                  <Input id={"review-"+key} required value={name[key]} autoComplete="off" maxLength={100}
                    onChange={event=>{setConfirmed(false);setName({...name,[key]:toLatinUpper(event.target.value)});}} />
                </div>)}
              </div>
            </div>
            <RegistrationDetails school={registrationSchoolField(profile)} value={draft.details} onChange={details=>{setConfirmed(false);setDraft({...draft,details});}}/>
            <label className="flex items-start gap-3 rounded-xl border p-3 text-sm">
              <input required className="mt-0.5 size-4 shrink-0" type="checkbox" checked={confirmed}
                onChange={e=>setConfirmed(e.target.checked)}/>
              {tr?"Bu programı, bilgilerimi ve belgelerimi kontrol ettim. Başvurumu incelemeye göndermek istiyorum.":"I have checked my program, details and documents and want to submit this application for review."}
            </label>
            <Button className="h-auto min-h-11 w-full whitespace-normal" disabled={!confirmed || saving || !name.firstName.trim() || !name.lastName.trim()} type="submit">
              {saving&&<Loader2 className="size-4 animate-spin me-2"/>}{saving?t("apply.submitting"):t("apply.submitApplication")}</Button>
          </fieldset>
        </form>}
    </section>
  </div>;
}
