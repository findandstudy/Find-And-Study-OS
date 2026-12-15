import { useI18n } from "@/hooks/use-i18n";
import { GradeValueInput } from "@/components/GpaInput";
import { ExamPairInput } from "@/components/ExamScoreInput";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import type { RegistrationDraft, SuggestedIdentity } from "./registrationDraft";
import { registrationSchoolField } from "@workspace/api-zod/student-registration";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CountryFlag } from "@/components/CountryFlag";

const RegistrationDocuments = lazy(()=>import("./RegistrationDocuments"));
const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

export type StudentMatchingProfile = {
  nationalityCode?: string;
  educationCountryCode?: string;
  completedEducationLevel?: string;
  targetEducationLevel?: string;
  gradeValue?: number;
  gradeScale?: string;
  languageTest?: string;
  languageOverall?: number;
  preferredCountryCodes: string[];
  preferredFields: string[];
  selectedProgramId?: number;
};

type Country = { code: string; name: string; flagEmoji?: string | null };
export type ProgramMatch = {
  city?:string|null; fee?:number|null; currency?:string|null; feeType?:string|null; tuitionFee?:number|null;
  minGradeValue?:number|null; gradeScale?:string|null; requiredEducationLevel?:string|null;
  languageRequirements?:Array<{test:string;overall:number}>|null;
  id: number; name: string; universityName: string; country: string; countryCode?: string | null;
  degree?: string | null; language?: string | null; field?: string | null; status: "compatible" | "review_required";
  academicStatus?: "met" | "not_met" | "review_required";
  reasons: Array<{ code: string; outcome: string; detail?: string }>;
};
type MatchResponse = {
  details?: {id:number; description?:string|null; requirements?:string|null; duration?:string|null; intakes?:string|null;
    tuition?:{amount:number;currency:string;frequency:string|null;verified:boolean;isFrom:boolean}|null;
    languageFee?:number|null; universityType?:string|null; applicationFee?:number|null; enrollmentFee?:number|null; depositFee?:number|null; scholarship?:number|null};
  destinations: Array<{ code: string; name: string; compatible: number; reviewRequired: number }>;
  programs: ProgramMatch[];
  preview?: { hash: string; body: { selected: ProgramMatch; assessment: { academicStatus: string; decision: string; reasons: ProgramMatch["reasons"] }; alternatives: Array<{ program: ProgramMatch & { fee?: number|null; currency?: string|null; feeType?: string|null; city?: string|null }; location: "same_city"|"same_country"; priceComparison: "comparable"|"separate" }>; authorizationEffect: "NONE" } }|null;
  meta: { compatible: number; reviewRequired: number; excluded: number; truncated: boolean; nextAfterId?: number; alternativeSearchLimited?: boolean };
};

function searchKey(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/ı/g, "i").trim();
}

function mergeMatches(previous: MatchResponse | null, page: MatchResponse): MatchResponse {
  const matches = new Map((previous?.programs ?? []).map(program => [program.id, program]));
  for (const program of page.programs) matches.set(program.id, program);
  const programs = [...matches.values()].sort((a, b) =>
    Number(b.status === "compatible") - Number(a.status === "compatible") ||
    a.universityName.localeCompare(b.universityName) || a.name.localeCompare(b.name) || a.id - b.id);
  const destinations = new Map<string, MatchResponse["destinations"][number]>();
  for (const program of programs) {
    const code = program.countryCode;
    if (!code) continue;
    const destination = destinations.get(code) ?? { code, name: program.country, compatible: 0, reviewRequired: 0 };
    if (program.status === "compatible") destination.compatible++;
    else destination.reviewRequired++;
    destinations.set(code, destination);
  }
  return { ...page, programs, destinations: [...destinations.values()].sort((a,b) => a.name.localeCompare(b.name)) };
}

const copy = {
  en: {
    title: "Tell us about your study goal", intro: "We’ll use your answers to find programs that match your study goals.",
    nationality: "Nationality", education: "Completed education", target: "Target level", gradeScale: "Grade system",
    grade: "Your grade", language: "Language test", score: "Overall score", notTaken: "Not taken yet",
    find: "Find matching options", searching: "Checking the catalogue…", destinations: "Available destinations",
    programs: "Suggested programs", compatible: "Known requirements match", review: "Some requirements need checking",
    mismatch: "Your declared information does not meet these academic requirements. An adviser can review your interest; this is not an eligible application or an admission decision.",
    alternatives: "Alternatives matching known requirements", noAlternatives: "No verified alternative was found in the checked catalogue. An adviser needs to review the available options.", sameCity: "Same city", sameCountry: "Same country", comparable: "Same currency and fee period", separate: "Fee shown separately; not price-ranked", preview: "Selection preview", previewError: "The selection could not be checked. Please try again.", limited: "The checked catalogue is limited; these results are not exhaustive.",
    noResults: "No explainable match was found. Try changing your answers or ask an adviser for help.",
    back: "Change answers", select: "Choose", selected: "Selected",
    disclaimer: "Suggestions are not an admission guarantee. Declared grades and scores must be verified during application.",
  },
  tr: {
    title: "Eğitim hedefini tanıyalım", intro: "Yanıtlarına göre eğitim hedefine uygun programları bulacağız.",
    nationality: "Uyruk", education: "Tamamlanan eğitim", target: "Hedef seviye", gradeScale: "Not sistemi",
    grade: "Notun", language: "Dil sınavı", score: "Genel puan", notTaken: "Henüz girmedim",
    find: "Uygun seçenekleri bul", searching: "Katalog kontrol ediliyor…", destinations: "Uygun destinasyonlar",
    programs: "Önerilen programlar", compatible: "Bilinen koşullar uyumlu", review: "Bazı koşullar kontrol edilmeli",
    mismatch: "Beyan ettiğin bilgiler bu akademik koşulları karşılamıyor. Danışman ilgilendiğin programı inceleyebilir; bu sonuç uygun başvuru veya kabul kararı değildir.",
    alternatives: "Bilinen koşulları karşılayan alternatifler", noAlternatives: "Kontrol edilen katalogda doğrulanmış alternatif bulunamadı. Danışmanın seçenekleri incelemesi gerekiyor.", sameCity: "Aynı şehir", sameCountry: "Aynı ülke", comparable: "Aynı para birimi ve ücret dönemi", separate: "Ücreti ayrı gösterilir; fiyat sırasına katılmaz", preview: "Seçim önizlemesi", previewError: "Seçim kontrol edilemedi. Tekrar dene.", limited: "Kontrol edilen katalog sınırlıdır; sonuçlar bütün seçenekleri kapsamaz.",
    noResults: "Açıklanabilir bir eşleşme bulunamadı. Yanıtlarını değiştirebilir veya danışman desteği isteyebilirsin.",
    back: "Cevapları değiştir", select: "Seç", selected: "Seçildi",
    disclaimer: "Öneriler kabul garantisi değildir. Beyan edilen not ve puanlar başvuruda doğrulanmalıdır.",
  },
} as const;

export function StudentMatchingOnboarding({ language, onComplete, draft, onChangeChoice }: {
  language: string;
  draft: RegistrationDraft|null;
  onChangeChoice: ()=>void;
  onComplete: (profile:StudentMatchingProfile,draft:RegistrationDraft,identity:SuggestedIdentity,program:ProgramMatch) => void;
}) {
  const { t } = useI18n();
  const [noExam,setNoExam]=useState(false);
  const [showDocuments,setShowDocuments]=useState(false);
  const [documentsOpened,setDocumentsOpened]=useState(false);
  const [query, setQuery] = useState("");
  const [teachingLanguage, setTeachingLanguage] = useState("");
  const [field, setField] = useState("");
  const [limit, setLimit] = useState(20);
  const listRef = useRef<HTMLDivElement>(null);
  const { lang: uiLanguage } = useUiLanguage();
  const c = language === "tr" ? copy.tr : copy.en;
  const [countries, setCountries] = useState<Country[]>([]);
  const [profile, setProfile] = useState<StudentMatchingProfile>({ preferredCountryCodes: [], preferredFields: [] });
  const [result, setResult] = useState<MatchResponse | null>(null);
  const [allResults,setAllResults]=useState<MatchResponse|null>(null);
  const catalogue=allResults??result;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const activeRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>activeRequest.current?.abort(),[]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${BASE_URL}/api/public/countries`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject(new Error("countries")))
      .then(payload => setCountries(Array.isArray(payload?.data) ? payload.data : []))
      .catch(error => { if (error?.name !== "AbortError") setError("Country list is temporarily unavailable."); });
    return () => controller.abort();
  }, []);

  const canSearch = Boolean(profile.nationalityCode && profile.completedEducationLevel && profile.targetEducationLevel);
  const preview = result?.preview?.body;
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const selected = preview?.selected;
  const details = result?.details?.id === selected?.id ? result?.details : undefined;
  const money = (amount:number|null|undefined) => typeof amount==="number" && Number.isFinite(amount)
    ? [amount.toLocaleString(language),selected?.currency].filter(Boolean).join(" ") : null;
  const price=details?.tuition;
  const tuition=price ? [price.isFrom ? (language==="tr"?"Başlangıç":"From") : "",
    price.amount.toLocaleString(language),price.currency,price.frequency || selected?.feeType,
    !price.verified ? (language==="tr"?"(teyit gerekli)":"(to confirm)") : ""].filter(Boolean).join(" ")
    : details ? null : money(selected?.fee);
  const facts = [
    [language==="tr"?"Üniversite türü":"University type", details?.universityType],
    [language==="tr"?"Şehir":"City",selected?.city],
    [language==="tr"?"Burs":"Scholarship",typeof details?.scholarship==="number" && details.scholarship>0 ? details.scholarship+"%" : null],
    [t("programs.duration"),details?.duration],
    [t("apply.intakes"),details?.intakes],
    [t("programs.tuition"),tuition],
    [language==="tr"?"Dil eğitimi ücreti":"Language fee",money(details?.languageFee)],
    [t("apply.applicationFee"),money(details?.applicationFee)],
    [t("apply.enrollmentFee"),money(details?.enrollmentFee)],
    [t("apply.depositFee"),money(details?.depositFee)],
    [language==="tr"?"Önceki eğitim":"Prior education",selected?.requiredEducationLevel],
    [language==="tr"?"En düşük not":"Minimum grade",selected?.minGradeValue!=null?[selected.minGradeValue,selected.gradeScale].filter(v=>v!=null).join(" / "):null],
    [c.language,Array.isArray(selected?.languageRequirements)?selected.languageRequirements.map(exam=>[exam?.test,exam?.overall].join(" ")).join(", "):null],
  ].filter(([,value])=>!!value);
  useEffect(()=>{ if (profile.selectedProgramId) {
    previewTitle.current?.focus({preventScroll:true});
    previewTitle.current?.scrollIntoView({block:"start"});
  } },[profile.selectedProgramId,showDocuments]);

  const options = useMemo(() => {
    const rows = catalogue?.programs ?? [];
    const labels = (key: "language" | "field") => [...new Set(rows.map(row => row[key]?.trim() ?? "").filter(Boolean))].sort((a,b) => a.localeCompare(b));
    return { languages: labels("language"), fields: labels("field"),
      rows: rows.map(program => ({ program, key: searchKey(program.name + " " + program.universityName) })) };
  }, [catalogue?.programs]);
  const filtered = useMemo(() => {
    const terms = searchKey(query).split(/\s+/);
    return options.rows.filter(({ program, key }) =>
      (!profile.preferredCountryCodes.length || !!program.countryCode && profile.preferredCountryCodes.includes(program.countryCode)) &&
      (!teachingLanguage || program.language?.trim() === teachingLanguage) &&
      (!field || program.field?.trim() === field) &&
      terms.every(term => key.includes(term))).map(row => row.program);
  }, [options, query, teachingLanguage, field, profile.preferredCountryCodes]);
  const hasFilters = Boolean(query || teachingLanguage || field || profile.preferredCountryCodes.length);
  function changeFilters(codes = profile.preferredCountryCodes) {
    if (allResults) {setResult(allResults);setAllResults(null);}
    setProfile(current => ({ ...current, selectedProgramId: undefined, preferredCountryCodes: codes }));
    setError("");
    setLimit(20);
    if (listRef.current) listRef.current.scrollTop = 0;
  }
  function clearFilters() {
    setQuery(""); setTeachingLanguage(""); setField(""); changeFilters([]);
  }

  async function findMatches(selectedProgramId?: number, nextPage = false, searchCatalogue = false) {
    if (!canSearch) return;
    activeRequest.current?.abort();
    const controller=new AbortController();activeRequest.current=controller;
    const timeout=setTimeout(()=>controller.abort(),15000);
    setLoading(true); setError("");
    try {
      const remote = searchCatalogue || !!allResults;
      let merged = nextPage ? result : null;
      let cursor = merged?.meta.nextAfterId ?? 0;
      // One bounded initial browse covers several server pages. Filtering is
      // local so typing never burns the public matching request quota.
      for (let batch = 0; batch < 4; batch++) {
        const requestBody = selectedProgramId ? { ...profile, selectedProgramId, previewOnly:true }
          : { ...profile, selectedProgramId: undefined, preferredCountryCodes: [], browseAfterId: cursor,
            ...(remote ? {browseSearch:query.trim() || undefined, browseLanguage:teachingLanguage || undefined,
              preferredCountryCodes:profile.preferredCountryCodes,preferredFields:field?[field]:[]} : {}) };
        const response = await fetch(`${BASE_URL}/api/public/student-registration/matches`, {
          method: "POST", signal:controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(requestBody),
        });
        if (!response.ok) throw new Error("Matching failed");
        const payload: MatchResponse = await response.json();
        if (activeRequest.current !== controller) return;
        if (selectedProgramId) {
          if (payload.preview?.body.selected.id !== selectedProgramId) throw new Error("Invalid preview");
          setResult(current => current && ({ ...current, preview: payload.preview, details:payload.details,
            meta: { ...current.meta, alternativeSearchLimited: payload.meta.alternativeSearchLimited } }));
          if (profile.selectedProgramId !== selectedProgramId) { setShowDocuments(false); setDocumentsOpened(false); onChangeChoice(); }
          setProfile(current => ({ ...current, selectedProgramId }));
          return;
        }
        if (searchCatalogue && batch===0) setAllResults(result);
        merged = mergeMatches(merged, payload);
        setResult(merged);
        if (!payload.meta.nextAfterId || payload.meta.nextAfterId <= cursor) break;
        cursor = payload.meta.nextAfterId;
      }
    } catch { if(activeRequest.current===controller)setError(c.previewError); }
    finally {clearTimeout(timeout); if(activeRequest.current===controller){activeRequest.current=null;setLoading(false);} }
  }

  const reasonText=(code:string)=>{
    const text:Record<string,[string,string]>={
      grade_not_met:["Your grade is below the required minimum.","Notun gerekli asgari puanın altında."],
      language_not_met:["Your language score is below the required minimum.","Dil puanın gerekli asgari puanın altında."],
      education_level_not_met:["Your completed education does not match this requirement.","Tamamladığın eğitim bu koşulla eşleşmiyor."],
      target_level_not_met:["This program does not match your target level.","Bu program hedeflediğin eğitim seviyesiyle eşleşmiyor."],
      nationality_policy_unverified:["Nationality acceptance needs verification.","Uyruk kabulü doğrulanmalı."],
      grade_scale_not_comparable:["Grade systems differ; no automatic conversion was made.","Not sistemleri farklı; otomatik dönüşüm yapılmadı."],
      language_subscores_require_review:["Language component requirements need checking.","Dil sınavının bölüm koşulları kontrol edilmeli."],
      language_date_requires_review:["The exam date needs checking.","Sınav tarihi kontrol edilmeli."],
      language_expired:["The language result is outside the required validity period.","Dil sonucu istenen geçerlilik süresinin dışında."],
    };
    return text[code]?.[language==="tr"?1:0]??(language==="tr"?"Bu koşul danışman tarafından doğrulanmalı.":"This requirement needs adviser verification.");
  };

  if (result && preview && preview.selected.id === profile.selectedProgramId) return <div className="space-y-5">
    {showDocuments ? <Button type="button" className="px-0 gap-2" variant="link" onClick={()=>setShowDocuments(false)}>
      <ArrowLeft className="size-4"/>{t("programs.programDetails")}</Button> :
    <Button type="button" disabled={loading} className="px-0 gap-2" variant="link" onClick={()=>{
      onChangeChoice();setError("");setProfile(current=>({...current,selectedProgramId:undefined}));
      setResult(current=>current&&({...current,preview:null}));
    }}><ArrowLeft className="size-4"/>{language==="tr"?"Programlara dön":"Back to programs"}</Button>}
    <section aria-label={c.preview} className="space-y-2 rounded-xl border bg-card p-4">
      <h2 tabIndex={-1} ref={previewTitle} className="scroll-mt-6 break-words text-xl font-bold outline-none">{preview.selected.name}</h2>
      <p className="text-sm font-medium">{preview.selected.universityName} · {preview.selected.country}</p>
      <p className="text-xs text-muted-foreground">{[preview.selected.degree,preview.selected.field,preview.selected.language].filter(Boolean).join(" · ")}</p>
      {!showDocuments && <>
      {!!facts.length && <dl className="grid grid-cols-2 gap-3 border-y py-3 text-sm">
        {facts.map(([label,value])=><div key={label} className="min-w-0 [overflow-wrap:anywhere]">
          <dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd></div>)}
      </dl>}
      {details?.description&&<p className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">{details.description}</p>}
      {details?.requirements&&<div className="text-sm [overflow-wrap:anywhere]"><h3 className="font-semibold">{t("programs.requirements")}</h3>
        <p className="whitespace-pre-line">{details.requirements}</p></div>}
      <p className="text-sm text-muted-foreground">{preview.assessment.academicStatus==="not_met"?c.mismatch:preview.assessment.decision==="compatible"?c.compatible:c.review}</p>
      <details open={preview.assessment.academicStatus==="not_met"} className="text-sm">
        <summary className="cursor-pointer font-medium text-primary">{language==="tr"?"Koşullar ve alternatifler":"Requirements and alternatives"}</summary>
        <div className="space-y-2 pt-2">
        {preview.assessment.reasons.some(reason=>reason.outcome!=="pass")&&<ul className="list-disc ps-4 space-y-1 text-muted-foreground">{[...new Set(preview.assessment.reasons.filter(reason=>reason.outcome!=="pass").map(reason=>reasonText(reason.code)))].map(text=><li key={text}>{text}</li>)}</ul>}
        <h4 className="font-semibold">{c.alternatives}</h4>
        {!preview.alternatives.length?<p className="text-muted-foreground">{c.noAlternatives}</p>:preview.alternatives.slice(0,6).map(item=><div key={item.program.id} className="rounded-lg border p-3 space-y-1">
          <p className="font-semibold">{item.program.name}</p><p>{item.program.universityName} · {item.program.city}</p>
          <p className="text-xs text-muted-foreground">{item.location==="same_city"?c.sameCity:c.sameCountry} · {item.priceComparison==="comparable"?c.comparable:c.separate}</p>
          {typeof item.program.fee==="number"&&Number.isFinite(item.program.fee)&&<p>{item.program.fee.toLocaleString()} {item.program.currency} · {item.program.feeType}</p>}
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={()=>void findMatches(item.program.id)}>{c.select}</Button>
        </div>)}
        {result.meta.alternativeSearchLimited&&<p className="text-xs text-muted-foreground">{c.limited}</p>}
        </div>
      </details>
      </>}
    </section>
    {error&&<p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    {loading&&<p role="status">{c.searching}</p>}
    {preview.assessment.academicStatus!=="not_met"&&<>
    {!showDocuments && <Button id="registration-next-documents" className="w-full min-h-11" type="button" disabled={loading}
      onClick={()=>{setDocumentsOpened(true);setShowDocuments(true);}}>
      {language==="tr"?"Belge yüklemeye geç":"Continue to documents"}
    </Button>}
    <div hidden={!showDocuments}>
    {documentsOpened && <Suspense fallback={<p role="status">{t("common.loading")}</p>}>
      <RegistrationDocuments key={preview.selected.id} programId={preview.selected.id} initial={draft} school={registrationSchoolField(profile)}
        disabled={loading} onContinue={(next,identity)=>onComplete(profile,next,identity,preview.selected)} />
    </Suspense>}</div></>}
  </div>;

  if (result) return <div className="space-y-5" aria-live="polite">
    <div><h2 className="text-2xl font-display font-bold">{c.destinations}</h2><p className="text-sm text-muted-foreground mt-1">{c.disclaimer}</p>{result.meta.truncated&&<p className="mt-2 text-xs text-muted-foreground">{c.limited}</p>}</div>
    {!!catalogue?.destinations.length && <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto py-1">{catalogue.destinations.map(destination => <button type="button" key={destination.code}
      aria-pressed={profile.preferredCountryCodes.includes(destination.code)}
      disabled={loading} onClick={() => changeFilters(profile.preferredCountryCodes.includes(destination.code) ? [] : [destination.code])}
      className={`rounded-xl border px-3 py-2 text-sm flex items-center gap-2 ${profile.preferredCountryCodes.includes(destination.code) ? "border-primary bg-primary/10" : "hover:bg-muted"}`}>
      <CountryFlag code={destination.code} size="sm" /> {destination.name} <span className="text-xs text-muted-foreground">{destination.compatible + destination.reviewRequired}</span>
    </button>)}</div>}
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{c.programs} <span className="text-sm font-medium text-muted-foreground">({filtered.length})</span></h3>
        {hasFilters && <Button type="button" size="sm" className="h-auto whitespace-normal text-xs" variant="link" disabled={loading} onClick={clearFilters}>{t("programs.clearFilters")}</Button>}
      </div>
      <div className="relative">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" aria-hidden />
        <Input type="search" id="match-search" className="min-h-11 ps-9" maxLength={120} disabled={loading}
          aria-label={t("programs.searchPlaceholder")} placeholder={t("programs.searchPlaceholder")} value={query}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
          onChange={event => { setQuery(event.target.value); changeFilters(); }} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(["language", "field"] as const).map(key => {
          const isLanguage = key === "language";
          return <div key={key} className="min-w-0 space-y-1">
            <Label htmlFor={`match-${key}`}>{isLanguage ? t("programs.filterLanguage") : t("programs.filterField")}</Label>
            <Select disabled={loading} value={(isLanguage ? teachingLanguage : field) || "__all__"}
              onValueChange={value => { (isLanguage ? setTeachingLanguage : setField)(value === "__all__" ? "" : value); changeFilters(); }}>
              <SelectTrigger className="w-full min-h-11 [&>span]:truncate" id={`match-${key}`}><SelectValue /></SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                <SelectItem value="__all__">{isLanguage ? t("programs.allLanguages") : t("programs.allFields")}</SelectItem>
                {(isLanguage ? options.languages : options.fields).map(label => <SelectItem key={label} value={label}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>;
        })}
      </div>
    </div>
    {!!result.meta.nextAfterId && !!hasFilters && !allResults &&
      <Button type="button" className="w-full min-h-11" disabled={loading} onClick={()=>void findMatches(undefined,false,true)}>
        {language==="tr"?"Tüm uygun programlarda ara":"Search all eligible programs"}</Button>}
    <div ref={listRef} className="space-y-2 overflow-y-auto overscroll-contain pe-1" style={{maxHeight:"min(42dvh, 420px)"}}>
      {filtered.length === 0 ? <p className="rounded-xl border p-4 text-sm text-muted-foreground">{hasFilters ? t("programs.noResults") : c.noResults}</p> : filtered.slice(0, limit).map(program => <div key={program.id} className={`rounded-xl border p-3 ${profile.selectedProgramId === program.id ? "border-primary bg-primary/5" : ""}`}>
          <div className="flex items-start justify-between gap-3"><div className="min-w-0 [overflow-wrap:anywhere]"><p className="font-semibold text-sm">{program.name}</p><p className="text-xs text-muted-foreground">{program.universityName} · {program.country}</p>
            <p className="text-xs mt-1 text-muted-foreground">{[program.language, program.field].filter(Boolean).join(" · ")}</p></div>
            <Button type="button" size="sm" variant={profile.selectedProgramId === program.id ? "default" : "outline"} disabled={loading} onClick={() => void findMatches(program.id)}>{profile.selectedProgramId === program.id ? c.selected : c.select}</Button></div>
          <p className={`text-xs mt-2 flex items-center gap-1 ${program.status === "compatible" ? "text-emerald-700" : "text-amber-700"}`}><CheckCircle2 className="h-3.5 w-3.5" />{program.academicStatus==="not_met" ? c.mismatch : program.status === "compatible" ? c.compatible : c.review}</p>
        </div>)}
      {(filtered.length > limit || result.meta.nextAfterId != null) && <Button variant="outline" className="w-full min-h-11" type="button" disabled={loading}
        onClick={() => { if (filtered.length <= limit) void findMatches(undefined, true); setLimit(current => current + 20); }}>{t("workPipelines.showMore")}</Button>}
    </div>
    {error&&<p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    {loading&&<p role="status" className="text-sm text-muted-foreground flex gap-2"><Loader2 className="h-4 w-4 animate-spin"/>{c.searching}</p>}
    <Button className="w-full min-h-11 gap-2" type="button" disabled={loading} variant="outline" onClick={() => { clearFilters(); setResult(null); }}><ArrowLeft className="h-4 w-4" />{c.back}</Button>
  </div>;

  return <div className="space-y-5">
    <div><h2 className="text-2xl font-display font-bold">{c.title}</h2><p className="text-sm text-muted-foreground mt-1">{c.intro}</p></div>
    <div className="h-1.5 rounded-full bg-muted"><div className="h-full w-1/3 rounded-full bg-primary" /></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="min-w-0 sm:col-span-2"><Label htmlFor="study-nationality" id="study-nationality-label">{c.nationality}</Label><Select value={profile.nationalityCode ?? ""} onValueChange={nationalityCode => setProfile(current => ({ ...current, nationalityCode }))}><SelectTrigger id="study-nationality" aria-labelledby="study-nationality-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.nationality} /></SelectTrigger><SelectContent>{countries.map(country => <SelectItem key={country.code} value={country.code}>{country.name}</SelectItem>)}</SelectContent></Select></div>
      <div className="min-w-0"><Label htmlFor="study-education" id="study-education-label">{c.education}</Label><Select value={profile.completedEducationLevel ?? ""} onValueChange={completedEducationLevel => setProfile(current => ({ ...current, completedEducationLevel }))}><SelectTrigger id="study-education" aria-labelledby="study-education-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.select} /></SelectTrigger><SelectContent><SelectItem value="high_school">{translateUi(uiLanguage, "High school")}</SelectItem><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem></SelectContent></Select></div>
      <div className="min-w-0"><Label htmlFor="study-target" id="study-target-label">{c.target}</Label><Select value={profile.targetEducationLevel ?? ""} onValueChange={targetEducationLevel => setProfile(current => ({ ...current, targetEducationLevel }))}><SelectTrigger id="study-target" aria-labelledby="study-target-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.select} /></SelectTrigger><SelectContent><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem><SelectItem value="doctorate">{translateUi(uiLanguage, "Doctorate")}</SelectItem><SelectItem value="diploma">{translateUi(uiLanguage, "Diploma")}</SelectItem></SelectContent></Select></div>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2 [&_select]:min-h-11 [&_input]:min-h-11"><legend className="text-sm font-medium">{c.grade}</legend><GradeValueInput value={profile.gradeValue} scale={profile.gradeScale} onChange={(gradeValue,gradeScale)=>setProfile(current=>({...current,gradeValue:gradeValue??undefined,gradeScale:gradeScale??undefined}))}/></fieldset>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2 [&_select]:min-h-11 [&_input]:min-h-11"><legend className="text-sm font-medium">{c.language}</legend><ExamPairInput notTaken={{label:c.notTaken,selected:noExam,onChange:setNoExam}} test={profile.languageTest} overall={profile.languageOverall} onChange={next=>setProfile(current=>({...current,languageTest:next.test||undefined,languageOverall:Number.isFinite(next.overall)?next.overall:undefined}))}/></fieldset>
    </div>
    {error && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    <Button type="button" size="lg" className="h-auto min-h-11 w-full whitespace-normal py-2" disabled={!canSearch || loading} onClick={()=>void findMatches()}>{loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Search className="h-4 w-4 mr-2" />}{loading ? c.searching : c.find}</Button>
    <p className="text-xs text-muted-foreground text-center">{c.disclaimer}</p>
  </div>;
}
