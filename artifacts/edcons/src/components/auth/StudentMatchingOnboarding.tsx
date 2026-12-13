import { GradeValueInput } from "@/components/GpaInput";
import { ExamPairInput } from "@/components/ExamScoreInput";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CountryFlag } from "@/components/CountryFlag";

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
type ProgramMatch = {
  id: number; name: string; universityName: string; country: string; countryCode?: string | null;
  degree?: string | null; field?: string | null; status: "compatible" | "review_required";
  academicStatus?: "met" | "not_met" | "review_required";
  reasons: Array<{ code: string; outcome: string; detail?: string }>;
};
type MatchResponse = {
  destinations: Array<{ code: string; name: string; compatible: number; reviewRequired: number }>;
  programs: ProgramMatch[];
  preview?: { hash: string; body: { selected: ProgramMatch; assessment: { academicStatus: string; decision: string; reasons: ProgramMatch["reasons"] }; alternatives: Array<{ program: ProgramMatch & { fee?: number|null; currency?: string|null; feeType?: string|null; city?: string|null }; location: "same_city"|"same_country"; priceComparison: "comparable"|"separate" }>; authorizationEffect: "NONE" } }|null;
  meta: { compatible: number; reviewRequired: number; excluded: number; truncated: boolean; alternativeSearchLimited?: boolean };
};

const copy = {
  en: {
    title: "Tell us about your study goal", intro: "We will show real catalogue options before you create an account.",
    nationality: "Nationality", education: "Completed education", target: "Target level", gradeScale: "Grade system",
    grade: "Your grade", language: "Language test", score: "Overall score", notTaken: "Not taken yet",
    find: "Find matching options", searching: "Checking the catalogue…", destinations: "Available destinations",
    programs: "Suggested programs", compatible: "Known requirements match", review: "Some requirements need checking",
    mismatch: "Your declared information does not meet these academic requirements. An adviser can review your interest; this is not an eligible application or an admission decision.",
    alternatives: "Alternatives matching known requirements", noAlternatives: "No verified alternative was found in the checked catalogue. An adviser needs to review the available options.", sameCity: "Same city", sameCountry: "Same country", comparable: "Same currency and fee period", separate: "Fee shown separately; not price-ranked", preview: "Selection preview", previewError: "The selection could not be checked. Please try again.", limited: "The checked catalogue is limited; these results are not exhaustive.",
    noResults: "No explainable match was found. Change an answer or continue for adviser support.",
    back: "Change answers", continue: "Continue to create account", select: "Choose", selected: "Selected",
    disclaimer: "Suggestions are not an admission guarantee. Declared grades and scores must be verified during application.",
  },
  tr: {
    title: "Eğitim hedefini tanıyalım", intro: "Hesap açmadan önce gerçek katalogdan seçenekleri göstereceğiz.",
    nationality: "Uyruk", education: "Tamamlanan eğitim", target: "Hedef seviye", gradeScale: "Not sistemi",
    grade: "Notun", language: "Dil sınavı", score: "Genel puan", notTaken: "Henüz girmedim",
    find: "Uygun seçenekleri bul", searching: "Katalog kontrol ediliyor…", destinations: "Uygun destinasyonlar",
    programs: "Önerilen programlar", compatible: "Bilinen koşullar uyumlu", review: "Bazı koşullar kontrol edilmeli",
    mismatch: "Beyan ettiğin bilgiler bu akademik koşulları karşılamıyor. Danışman ilgilendiğin programı inceleyebilir; bu sonuç uygun başvuru veya kabul kararı değildir.",
    alternatives: "Bilinen koşulları karşılayan alternatifler", noAlternatives: "Kontrol edilen katalogda doğrulanmış alternatif bulunamadı. Danışmanın seçenekleri incelemesi gerekiyor.", sameCity: "Aynı şehir", sameCountry: "Aynı ülke", comparable: "Aynı para birimi ve ücret dönemi", separate: "Ücreti ayrı gösterilir; fiyat sırasına katılmaz", preview: "Seçim önizlemesi", previewError: "Seçim kontrol edilemedi. Tekrar dene.", limited: "Kontrol edilen katalog sınırlıdır; sonuçlar bütün seçenekleri kapsamaz.",
    noResults: "Açıklanabilir bir eşleşme bulunamadı. Cevabını değiştir veya danışman desteği için devam et.",
    back: "Cevapları değiştir", continue: "Hesap oluşturmaya devam et", select: "Seç", selected: "Seçildi",
    disclaimer: "Öneriler kabul garantisi değildir. Beyan edilen not ve puanlar başvuruda doğrulanmalıdır.",
  },
} as const;

export function StudentMatchingOnboarding({ language, onComplete }: {
  language: string;
  onComplete: (profile: StudentMatchingProfile) => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const c = language === "tr" ? copy.tr : copy.en;
  const [countries, setCountries] = useState<Country[]>([]);
  const [profile, setProfile] = useState<StudentMatchingProfile>({ preferredCountryCodes: [], preferredFields: [] });
  const [result, setResult] = useState<MatchResponse | null>(null);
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
  const selectedProgram = useMemo(() => result?.programs.find(program => program.id === profile.selectedProgramId), [result, profile.selectedProgramId]);

  async function findMatches(selectedProgramId?: number) {
    if (!canSearch) return;
    activeRequest.current?.abort();
    const controller=new AbortController();activeRequest.current=controller;
    const timeout=setTimeout(()=>controller.abort(),15000);
    setLoading(true); setError("");
    try {
      const response = await fetch(`${BASE_URL}/api/public/student-registration/matches`, {
        method: "POST", signal:controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({...profile,selectedProgramId}),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || "Matching failed");
      if(activeRequest.current!==controller)return;
      setResult(payload);
      setProfile(current=>({...current,selectedProgramId}));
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

  if (result) return <div className="space-y-5" aria-live="polite">
    <div><h2 className="text-2xl font-display font-bold">{c.destinations}</h2><p className="text-sm text-muted-foreground mt-1">{c.disclaimer}</p>{result.meta.truncated&&<p className="mt-2 text-xs text-muted-foreground">{c.limited}</p>}</div>
    {result.destinations.length > 0 && <div className="flex flex-wrap gap-2">{result.destinations.map(destination => <button type="button" key={destination.code}
      aria-pressed={profile.preferredCountryCodes.includes(destination.code)}
      disabled={loading} onClick={() => setProfile(current => ({ ...current, selectedProgramId:undefined, preferredCountryCodes: current.preferredCountryCodes.includes(destination.code) ? current.preferredCountryCodes.filter(item => item !== destination.code) : [destination.code] }))}
      className={`rounded-xl border px-3 py-2 text-sm flex items-center gap-2 ${profile.preferredCountryCodes.includes(destination.code) ? "border-primary bg-primary/10" : "hover:bg-muted"}`}>
      <CountryFlag code={destination.code} size="sm" /> {destination.name} <span className="text-xs text-muted-foreground">{destination.compatible + destination.reviewRequired}</span>
    </button>)}</div>}
    <div className="space-y-2 max-h-[310px] overflow-y-auto pr-1">
      <h3 className="font-semibold">{c.programs}</h3>
      {(() => {
        const visiblePrograms = result.programs.filter(program => profile.preferredCountryCodes.length === 0 || (program.countryCode && profile.preferredCountryCodes.includes(program.countryCode))).slice(0, 20);
        return visiblePrograms.length === 0 ? <p className="rounded-xl border p-4 text-sm text-muted-foreground">{c.noResults}</p> : visiblePrograms.map(program => <div key={program.id} className={`rounded-xl border p-3 ${profile.selectedProgramId === program.id ? "border-primary bg-primary/5" : ""}`}>
          <div className="flex items-start justify-between gap-3"><div><p className="font-semibold text-sm">{program.name}</p><p className="text-xs text-muted-foreground">{program.universityName} · {program.country}</p></div>
            <Button type="button" size="sm" variant={profile.selectedProgramId === program.id ? "default" : "outline"} disabled={loading} onClick={() => void findMatches(program.id)}>{profile.selectedProgramId === program.id ? c.selected : c.select}</Button></div>
          <p className={`text-xs mt-2 flex items-center gap-1 ${program.status === "compatible" ? "text-emerald-700" : "text-amber-700"}`}><CheckCircle2 className="h-3.5 w-3.5" />{program.academicStatus==="not_met" ? c.mismatch : program.status === "compatible" ? c.compatible : c.review}</p>
        </div>);
      })()}
    </div>
    {error&&<p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    {loading&&<p role="status" className="text-sm text-muted-foreground flex gap-2"><Loader2 className="h-4 w-4 animate-spin"/>{c.searching}</p>}
    {profile.selectedProgramId&&result.preview?.body.selected.id===profile.selectedProgramId&&<section aria-label={c.preview} className="space-y-3 rounded-xl border p-4">
      <h3 className="font-semibold">{c.preview}: {result.preview.body.selected.name}</h3>
      <p className="text-sm text-muted-foreground">{result.preview.body.assessment.academicStatus==="not_met"?c.mismatch:result.preview.body.assessment.decision==="compatible"?c.compatible:c.review}</p>
      {result.preview.body.assessment.reasons.some(reason=>reason.outcome!=="pass")&&<ul className="list-disc ps-4 space-y-1 text-sm text-muted-foreground">{[...new Set(result.preview.body.assessment.reasons.filter(reason=>reason.outcome!=="pass").map(reason=>reasonText(reason.code)))].map(text=><li key={text}>{text}</li>)}</ul>}
      <h4 className="text-sm font-semibold">{c.alternatives}</h4>
      {!result.preview.body.alternatives.length?<p className="text-sm text-muted-foreground">{c.noAlternatives}</p>:result.preview.body.alternatives.slice(0,6).map(item=><div key={item.program.id} className="rounded-lg border p-3 space-y-1 text-sm">
        <p className="font-semibold">{item.program.name}</p><p>{item.program.universityName} · {item.program.city}</p>
        <p className="text-xs text-muted-foreground">{item.location==="same_city"?c.sameCity:c.sameCountry} · {item.priceComparison==="comparable"?c.comparable:c.separate}</p>
        {typeof item.program.fee==="number"&&Number.isFinite(item.program.fee)&&<p>{item.program.fee.toLocaleString()} {item.program.currency} · {item.program.feeType}</p>}
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={()=>void findMatches(item.program.id)}>{c.select}</Button>
      </div>)}
      {result.meta.alternativeSearchLimited&&<p className="text-xs text-muted-foreground">{c.limited}</p>}
    </section>}
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><Button className="min-w-0 h-auto min-h-9 py-2 whitespace-normal" type="button" disabled={loading} variant="outline" onClick={() => { setResult(null); setProfile(current => ({ ...current, selectedProgramId: undefined, preferredCountryCodes: [] })); }}><ArrowLeft className="h-4 w-4 mr-2" />{c.back}</Button>
      <Button className="min-w-0 h-auto min-h-9 py-2 whitespace-normal" type="button" disabled={loading||!!error||!!profile.selectedProgramId&&result.preview?.body.selected.id!==profile.selectedProgramId} onClick={() => onComplete(profile)}>{c.continue}<ArrowRight className="h-4 w-4 ml-2" /></Button></div>
    {selectedProgram && <p className="sr-only">{selectedProgram.name} {c.selected}</p>}
  </div>;

  return <div className="space-y-5">
    <div><h2 className="text-2xl font-display font-bold">{c.title}</h2><p className="text-sm text-muted-foreground mt-1">{c.intro}</p></div>
    <div className="h-1.5 rounded-full bg-muted"><div className="h-full w-1/2 rounded-full bg-primary" /></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="min-w-0 sm:col-span-2"><Label htmlFor="study-nationality" id="study-nationality-label">{c.nationality}</Label><Select value={profile.nationalityCode ?? ""} onValueChange={nationalityCode => setProfile(current => ({ ...current, nationalityCode }))}><SelectTrigger id="study-nationality" aria-labelledby="study-nationality-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.nationality} /></SelectTrigger><SelectContent>{countries.map(country => <SelectItem key={country.code} value={country.code}>{country.name}</SelectItem>)}</SelectContent></Select></div>
      <div className="min-w-0"><Label htmlFor="study-education" id="study-education-label">{c.education}</Label><Select value={profile.completedEducationLevel ?? ""} onValueChange={completedEducationLevel => setProfile(current => ({ ...current, completedEducationLevel }))}><SelectTrigger id="study-education" aria-labelledby="study-education-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.select} /></SelectTrigger><SelectContent><SelectItem value="high_school">{translateUi(uiLanguage, "High school")}</SelectItem><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem></SelectContent></Select></div>
      <div className="min-w-0"><Label htmlFor="study-target" id="study-target-label">{c.target}</Label><Select value={profile.targetEducationLevel ?? ""} onValueChange={targetEducationLevel => setProfile(current => ({ ...current, targetEducationLevel }))}><SelectTrigger id="study-target" aria-labelledby="study-target-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.select} /></SelectTrigger><SelectContent><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem><SelectItem value="doctorate">{translateUi(uiLanguage, "Doctorate")}</SelectItem><SelectItem value="diploma">{translateUi(uiLanguage, "Diploma")}</SelectItem></SelectContent></Select></div>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2 [&_select]:min-h-11 [&_input]:min-h-11"><legend className="text-sm font-medium">{c.grade}</legend><GradeValueInput value={profile.gradeValue} scale={profile.gradeScale} onChange={(gradeValue,gradeScale)=>setProfile(current=>({...current,gradeValue:gradeValue??undefined,gradeScale:gradeScale??undefined}))}/></fieldset>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2 [&_select]:min-h-11 [&_input]:min-h-11"><legend className="text-sm font-medium">{c.language}</legend><ExamPairInput test={profile.languageTest} overall={profile.languageOverall} onChange={next=>setProfile(current=>({...current,languageTest:next.test||undefined,languageOverall:Number.isFinite(next.overall)?next.overall:undefined}))}/></fieldset>
    </div>
    {error && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    <Button type="button" size="lg" className="h-auto min-h-11 w-full whitespace-normal py-2" disabled={!canSearch || loading} onClick={()=>void findMatches()}>{loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Search className="h-4 w-4 mr-2" />}{loading ? c.searching : c.find}</Button>
    <p className="text-xs text-muted-foreground text-center">{c.disclaimer}</p>
  </div>;
}
