import { useState, type ReactNode } from "react";
import { ArrowRight, BookOpen, Building2, CalendarDays, CheckCircle2, CircleAlert, Clock3, FileText, GraduationCap, Info, Languages, MapPin, type LucideIcon } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { useProgramDocRequirements, useResolveDocMeta } from "@/lib/programDocTypes";
import { type Preview, type ProgramDetails, type ProgramMatch, type Tuition } from "./registrationPrograms";

type Program = ProgramMatch & Partial<ProgramDetails>;
type Translate = ReturnType<typeof useI18n>["t"];
type Action = (id:number, mode:"info"|"choose")=>void;

export function University({p}:{p:Program}) {
  const [failed,setFailed]=useState("");
  return <div className="flex min-w-0 items-center gap-3">
    <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl border bg-background text-primary">
      {p.logo && p.logo!==failed && /^\/api\/universities\/\d+\/logo(?:\?v=[a-z0-9]+)?$/i.test(p.logo)
        ? <img className="size-full bg-white object-contain p-1" alt="" loading="lazy" src={p.logo} onError={()=>setFailed(p.logo!)}/>
        : <Building2 className="size-6" aria-hidden/>}
    </span>
    <div className="min-w-0 flex-1">
      <p className="text-sm font-semibold leading-snug">{p.universityName}</p>
      <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
        <MapPin className="size-3.5 shrink-0" aria-hidden/>{[p.city,p.country].filter(Boolean).join(", ")}
      </p>
    </div>
    {p.degree && <span className="max-w-[34%] rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold text-primary">{p.degree}</span>}
  </div>;
}

function Fit({decision,academic}:{decision:string;academic?:string}) {
  const {t}=useI18n();
  const mismatch=academic==="not_met";
  const meets=!mismatch && decision==="compatible";
  const Icon=meets?CheckCircle2:CircleAlert;
  return <p className={`flex items-start gap-2 text-sm font-medium ${meets?"text-emerald-800 dark:text-emerald-300":mismatch?"text-destructive":"text-amber-800 dark:text-amber-300"}`}>
    <Icon className="mt-0.5 size-4 shrink-0" aria-hidden/>{t("registrationBrowse."+(meets?"compatible":mismatch?"mismatch":"check"))}
  </p>;
}

function period(t:Translate,frequency?:string|null) {
  const value=frequency?.toLowerCase().replace(/[_ -]/g,"");
  if(value && ["annual","annually","peryear","yearly","year"].includes(value)) return t("registrationBrowse.year");
  if(value && ["persemester","semester","semesterly"].includes(value)) return t("registrationBrowse.semester");
  if(value && ["perprogram","perprogramme","program","programme","onetime","once"].includes(value)) return t("common.total");
  return frequency;
}
function money(value:number,currency:string|null|undefined,lang:string) {
  return <bdi>{value.toLocaleString(lang,{maximumFractionDigits:3})} {currency}</bdi>;
}
function TuitionLine({price,frequency}:{price?:Tuition|null; frequency?:string|null}) {
  const {t,lang}=useI18n();
  return <div>
    <p className="text-xs font-medium text-muted-foreground">{t("programs.filterTuitionFee")}</p>
    <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
      {price ? <>
        {price.isFrom && <span className="text-xs">{t("reporting.from")}</span>}
        <strong className="text-xl leading-tight tracking-tight">{money(price.amount,price.currency,lang)}</strong>
        <span className="text-xs text-muted-foreground">{period(t,price.frequency||frequency)}</span>
      </> : <span className="text-sm font-medium text-muted-foreground">{t("registrationBrowse.confirm")}</span>}
    </div>
    {price && !price.verified && <p className="mt-1 text-xs text-muted-foreground">{t("registrationBrowse.confirm")}</p>}
  </div>;
}

function Facts({rows}:{rows:[LucideIcon,string,ReactNode][]}) {
  return <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-4 rounded-xl bg-muted/50 p-4 empty:hidden">
    {rows.map(([Icon,label,value])=>value!=null && value!=="" &&
      <div key={label} className="min-w-0">
        <dt className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon aria-hidden className="size-3.5 shrink-0 text-primary"/>{label}</dt>
        <dd className="mt-1 text-sm font-medium">{value}</dd>
      </div>)}
  </dl>;
}
function facts(p:Program,t:Translate):[LucideIcon,string,ReactNode][] {
  return [[Languages,t("apply.language"),p.language],[BookOpen,t("apply.field"),p.field],
    [Clock3,t("programs.duration"),p.duration],[CalendarDays,t("apply.intakes"),p.intakes]];
}

export function RegistrationCard({p,disabled,onOpen}:{p:ProgramMatch;disabled:boolean;onOpen:Action}) {
  const {t}=useI18n();
  return <article data-program-id={p.id} className="flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-5 shadow-sm transition hover:border-primary/40 hover:shadow-md focus-within:border-primary/50 [overflow-wrap:anywhere]">
    <University p={p}/>
    <div className="flex flex-1 flex-col gap-4 border-t pt-4">
      <h3 className="font-display text-lg font-bold leading-snug tracking-tight">{p.name}</h3>
      <div className="mt-auto"><TuitionLine price={p.tuition} frequency={p.feeType}/></div>
    </div>
    <Facts rows={facts(p,t)}/>
    <Fit decision={p.status} academic={p.academicStatus}/>
    <div className="grid grid-cols-2 gap-2">
      <Button id={"program-info-"+p.id} type="button" disabled={disabled} variant="outline"
        className="h-auto min-h-11 gap-2 whitespace-normal border-border px-2" onClick={()=>onOpen(p.id,"info")}>
        <Info className="size-4" aria-hidden/>{t("programs.viewDetails")}
      </Button>
      <Button id={"program-choose-"+p.id} type="button" disabled={disabled} className="h-auto min-h-11 gap-2 whitespace-normal px-2" onClick={()=>onOpen(p.id,"choose")}>
        {t("registrationBrowse.choose")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden/>
      </Button>
    </div>
  </article>;
}

function Checklist({id}:{id:number}) {
  const {t}=useI18n();
  const requirements=useProgramDocRequirements(id);
  const resolve=useResolveDocMeta();
  if (requirements.isError) return <Button type="button" variant="outline" onClick={()=>void requirements.refetch()}>{t("apply.requiredDocuments")} · {t("common.retry")}</Button>;
  if(!requirements.isSuccess) return <p role="status">{t("docChecklist.loading")}</p>;
  const required=requirements.data.filter(r=>r.mandatory);
  return required.length>0 ? <div className="border-t pt-4">
    <h3 className="mb-3 flex items-center gap-2 font-semibold"><FileText className="size-4 text-primary"/>{t("apply.requiredDocuments")}</h3>
    <ul className="grid gap-2 text-sm sm:grid-cols-2">{required.map(({documentType})=>{
      const meta=resolve(documentType),key="apply.docLabel_"+meta.key;
      const label=t(key);
      return <li key={documentType} className="flex items-baseline gap-2"><span className="text-primary">•</span>{label && label!==key?label:meta.label}</li>;
    })}</ul>
  </div>:null;
}

export function ProgramCosts({p}:{p:Program}) {
  const {t,lang}=useI18n();
  const fees:[string,number|null|undefined][]=[
    [t("apply.applicationFee"),p.applicationFee],[t("apply.enrollmentFee"),p.enrollmentFee],
    [t("apply.depositFee"),p.depositFee],[t("apply.languageFee"),p.languageFee],
  ];
  return <div className="space-y-4">
    <TuitionLine price={p.tuition} frequency={p.feeType}/>
    <dl className="space-y-3 text-sm empty:hidden">
      {p.scholarship!=null && p.scholarship>0 && p.scholarship<=100 && <div className="flex justify-between gap-2 text-emerald-800 dark:text-emerald-300">
        <dt>{t("apply.scholarship")}</dt><dd>{(p.scholarship/100).toLocaleString(lang,{style:"percent",maximumFractionDigits:2})}</dd>
      </div>}
      {fees.map(([label,amount])=>amount!=null && amount>=0 && p.currency &&
        <div key={label} className="flex justify-between gap-2"><dt>{label}</dt><dd className="text-end font-semibold">{money(amount,p.currency,lang)}</dd></div>)}
      {p.serviceFees?.map((fee,index)=><div key={index} className="flex justify-between gap-2">
        <dt>{t("catalogDetail.serviceFee")}</dt><dd className="text-end font-semibold">{money(fee.amount,fee.currency,lang)} {period(t,fee.frequency)}</dd>
      </div>)}
    </dl>
  </div>;
}

function explain(code:string,t:Translate) {
  switch(code) {
    case "grade_not_met": return t("registrationBrowse.grade");
    case "nationality_policy_unverified": return t("registrationBrowse.nationality");
    case "education_level_not_met": return t("leadsPage.priorEducation")+" · "+t("registrationBrowse.check");
    case "target_level_not_met": return t("apply.degree")+" · "+t("registrationBrowse.check");
    case "language_not_met": case "language_expired": case "language_test_not_accepted": return t("registrationBrowse.language");
    default: return (code.startsWith("language_") ? t("apply.languageScore") : code.startsWith("grade_") ?
      t("universityOnboarding.minimumGrade") : code.startsWith("education_") ? t("leadsPage.priorEducation") : t("programs.requirements"))+" · "+t("registrationBrowse.confirm");
  }
}

export function ProgramDetail({preview,p,info,loading,limited,onOpen,onDocuments}:{
  preview:Preview;p:Program;info:boolean;loading:boolean;limited:boolean;onOpen:Action;onDocuments:()=>void;
}) {
  const {t,lang}=useI18n();
  const {assessment,alternatives}=preview;
  const lines=p.requirements?.split(/\s*\|\s*|\r?\n/).map(x=>x.trim()).filter(Boolean)??[];
  const value=(key:string)=>lines.find(x=>x.toLowerCase().startsWith(key+":"))?.split(":").slice(1).join(":").trim();
  const requirements=lines.filter(line=>!(/^(campus|mode):/i.test(line)||(/^country:/i.test(line)&&value("country")===p.country)));
  const reasons=[...new Set(assessment.reasons.filter(r=>r.outcome!=="pass").map(r=>explain(r.code,t)))];
  const language=Array.isArray(p.languageRequirements)?p.languageRequirements.filter(l=>typeof l?.test==="string" && typeof l.overall==="number").map(l=>l.test+" "+l.overall.toLocaleString(lang)).join(", "):null;
  return <section aria-label={t("registrationBrowse.preview")} className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(20rem,1fr)]">
    <div className="min-w-0 space-y-5">
      <article className="space-y-5 rounded-2xl border bg-card p-5 shadow-sm sm:p-7">
        <University p={p}/>
        <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">{p.name}</h1>
        <Facts rows={[...facts(p,t),[Building2,t("programs.filterUniversityType"),p.universityType],
          [MapPin,t("common.city"),p.city],[GraduationCap,t("registrationBrowse.campus"),value("campus")],
          [BookOpen,t("registrationBrowse.mode"),value("mode")]]}/>
        {p.description&&<p className="whitespace-pre-line text-sm leading-relaxed">{p.description}</p>}
        <h2 className="border-t pt-5 text-lg font-semibold">{t("programs.requirements")}</h2>
        <Facts rows={[[GraduationCap,t("leadsPage.priorEducation"),p.requiredEducationLevel],
          [BookOpen,t("universityOnboarding.minimumGrade"),p.minGradeValue!=null?[p.minGradeValue.toLocaleString(lang),p.gradeScale].filter(Boolean).join(" / "):null],
          [Languages,t("apply.languageScore"),language]]}/>
        {!!requirements.length && <ul className="list-disc space-y-2 ps-5 text-sm leading-relaxed">{requirements.map((line,i)=><li key={i}>{line}</li>)}</ul>}
        <div className="rounded-xl bg-muted/45 p-4">
          <Fit decision={assessment.decision} academic={assessment.academicStatus}/>
          {!!reasons.length && <ul className="mt-2 list-disc space-y-1 ps-6 text-sm text-muted-foreground">{reasons.map(r=><li key={r}>{r}</li>)}</ul>}
        </div>
        {assessment.academicStatus!=="not_met" && <Checklist id={p.id}/>}
      </article>
      {(alternatives.length>0 || assessment.academicStatus==="not_met") && <section className="space-y-3 rounded-2xl border bg-card p-5 shadow-sm">
        <h2 className="font-semibold">{t("applicationAlternatives.title")}</h2>
        {!alternatives.length && <p>{t("applicationAlternatives.preparation_empty")}</p>}
        {alternatives.slice(0,6).map(a=><div key={a.program.id} className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-semibold">{a.program.name}</p><p>{a.program.universityName} · {a.program.city}</p>
            {typeof a.program.fee==="number" && <p>{money(a.program.fee,a.program.currency,lang)} {period(t,a.program.feeType)}</p>}
            <p className="text-xs text-muted-foreground">{t("applicationAlternatives."+a.priceComparison)}</p>
          </div>
          <Button type="button" variant="outline" disabled={loading} onClick={()=>onOpen(a.program.id,"choose")}>{t("registrationBrowse.choose")}</Button>
        </div>)}
        {limited && <p className="text-sm text-muted-foreground">{t("registrationBrowse.limited")}</p>}
      </section>}
    </div>
    <aside className="min-w-0 space-y-5 rounded-2xl border bg-card p-5 shadow-sm lg:sticky lg:top-5 lg:p-6">
      <ProgramCosts p={p}/>
      <div className="space-y-4 border-t pt-4">
        <Fit decision={assessment.decision} academic={assessment.academicStatus}/>
        {assessment.academicStatus!=="not_met" && <Button id="registration-next-documents" type="button" disabled={loading} className="min-h-12 w-full gap-2 whitespace-normal" onClick={onDocuments}>
          {t(info?"registrationBrowse.choose":"registrationBrowse.documents")}<ArrowRight className="size-4 rtl:rotate-180"/>
        </Button>}
        <p className="text-xs leading-relaxed text-muted-foreground">{t("registrationBrowse.disclaimer")}</p>
      </div>
    </aside>
  </section>;
}
