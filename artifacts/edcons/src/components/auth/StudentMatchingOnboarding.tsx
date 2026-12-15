import { useI18n } from "@/hooks/use-i18n";
import { GradeValueInput } from "@/components/GpaInput";
import { ExamPairInput } from "@/components/ExamScoreInput";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import type { RegistrationDraft, SuggestedIdentity } from "./registrationDraft";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { browseParams, emptyFilters, requestPrograms, type ProgramMatch, type MatchResponse } from "./registrationPrograms";
export type { ProgramMatch } from "./registrationPrograms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
const ProgramExplorer = lazy(()=>import("./ProgramExplorer"));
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
const copy = {
  en: {
    title: "Tell us about your study goal", intro: "We’ll use your answers to find programs that match your study goals.",
    nationality: "Nationality", education: "Completed education", target: "Target level", gradeScale: "Grade system",
    grade: "Your grade", language: "Language test", score: "Overall score", notTaken: "Not taken yet",
    find: "Find matching options", searching: "Checking the catalogue…", select: "Choose",
    disclaimer: "Suggestions are not an admission guarantee. Declared grades and scores must be verified during application.",
  },
  tr: {
    title: "Eğitim hedefini tanıyalım", intro: "Yanıtlarına göre eğitim hedefine uygun programları bulacağız.",
    nationality: "Uyruk", education: "Tamamlanan eğitim", target: "Hedef seviye", gradeScale: "Not sistemi",
    grade: "Notun", language: "Dil sınavı", score: "Genel puan", notTaken: "Henüz girmedim",
    find: "Uygun seçenekleri bul", searching: "Katalog kontrol ediliyor…", select: "Seç",
    disclaimer: "Öneriler kabul garantisi değildir. Beyan edilen not ve puanlar başvuruda doğrulanmalıdır.",
  },
} as const;

export function StudentMatchingOnboarding({ language, onComplete, draft, onChangeChoice, onStep }: {
  onStep: (step:number)=>void;
  language: string;
  draft: RegistrationDraft|null;
  onChangeChoice: ()=>void;
  onComplete: (profile:StudentMatchingProfile,draft:RegistrationDraft,identity:SuggestedIdentity,program:ProgramMatch) => void;
}) {
  const { t } = useI18n();
  const [noExam,setNoExam]=useState(false);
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
  async function findMatches() {
    if (!canSearch || loading) return;
    const controller=new AbortController();
    activeRequest.current=controller;
    const timeout=setTimeout(()=>controller.abort(),15000);
    setLoading(true); setError("");
    try {
      const page=await requestPrograms(browseParams(profile,emptyFilters),controller.signal);
      if (activeRequest.current === controller) {
        setResult(page);
        onStep(3);
      }
    } catch {
      if (activeRequest.current===controller) setError(t("courseFinderPage.temporaryServiceUnavailable"));
    } finally {
      clearTimeout(timeout);
      if(activeRequest.current===controller){activeRequest.current=null;setLoading(false);}
    }
  }
  if(result) return <Suspense fallback={<p role="status">{t("common.loading")}</p>}>
    <ProgramExplorer initial={result} profile={profile} draft={draft} onComplete={onComplete} onStep={onStep}
      onChangeChoice={onChangeChoice} onBack={()=>{
        setResult(null); onChangeChoice(); onStep(2);
        window.scrollTo(0,0);
      }}/>
  </Suspense>;
  return <div className="space-y-5">
    <div><h2 className="text-2xl font-display font-bold">{c.title}</h2><p className="text-sm text-muted-foreground mt-1">{c.intro}</p></div>
    <div className="h-1.5 rounded-full bg-muted"><div className="h-full w-1/3 rounded-full bg-primary" /></div>
    <fieldset disabled={loading} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="min-w-0 sm:col-span-2"><Label htmlFor="study-nationality" id="study-nationality-label">{c.nationality}</Label><Select value={profile.nationalityCode ?? ""} onValueChange={nationalityCode => setProfile(current => ({ ...current, nationalityCode }))}><SelectTrigger id="study-nationality" aria-labelledby="study-nationality-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.nationality} /></SelectTrigger><SelectContent>{countries.map(country => <SelectItem key={country.code} value={country.code}>{country.name}</SelectItem>)}</SelectContent></Select></div>
      <div className="min-w-0"><Label htmlFor="study-education" id="study-education-label">{c.education}</Label><Select value={profile.completedEducationLevel ?? ""} onValueChange={completedEducationLevel => setProfile(current => ({ ...current, completedEducationLevel }))}><SelectTrigger id="study-education" aria-labelledby="study-education-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.select} /></SelectTrigger><SelectContent><SelectItem value="high_school">{translateUi(uiLanguage, "High school")}</SelectItem><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem></SelectContent></Select></div>
      <div className="min-w-0"><Label htmlFor="study-target" id="study-target-label">{c.target}</Label><Select value={profile.targetEducationLevel ?? ""} onValueChange={targetEducationLevel => setProfile(current => ({ ...current, targetEducationLevel }))}><SelectTrigger id="study-target" aria-labelledby="study-target-label" aria-required="true" className="mt-1 min-h-11"><SelectValue placeholder={c.select} /></SelectTrigger><SelectContent><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem><SelectItem value="doctorate">{translateUi(uiLanguage, "Doctorate")}</SelectItem><SelectItem value="diploma">{translateUi(uiLanguage, "Diploma")}</SelectItem></SelectContent></Select></div>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2 [&_select]:min-h-11 [&_input]:min-h-11"><legend className="text-sm font-medium">{c.grade}</legend><GradeValueInput value={profile.gradeValue} scale={profile.gradeScale} onChange={(gradeValue,gradeScale)=>setProfile(current=>({...current,gradeValue:gradeValue??undefined,gradeScale:gradeScale??undefined}))}/></fieldset>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2 [&_select]:min-h-11 [&_input]:min-h-11"><legend className="text-sm font-medium">{c.language}</legend><ExamPairInput notTaken={{label:c.notTaken,selected:noExam,onChange:setNoExam}} test={profile.languageTest} overall={profile.languageOverall} onChange={next=>setProfile(current=>({...current,languageTest:next.test||undefined,languageOverall:Number.isFinite(next.overall)?next.overall:undefined}))}/></fieldset>
    </fieldset>
    {error && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    <Button type="button" size="lg" className="h-auto min-h-11 w-full whitespace-normal py-2" disabled={!canSearch || loading} onClick={()=>void findMatches()}>{loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Search className="h-4 w-4 mr-2" />}{loading ? c.searching : c.find}</Button>
    <p className="text-xs text-muted-foreground text-center">{c.disclaimer}</p>
  </div>;
}
