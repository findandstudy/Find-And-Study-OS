import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpDown, Loader2, Search } from "lucide-react";
import { registrationSchoolField } from "@workspace/api-zod/student-registration";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { translateUi } from "@/lib/ui-localization";
import { RegistrationCard, ProgramDetail, ProgramCosts, University } from "./RegistrationProgram";
import { ActiveFilters, FilterPanel } from "./RegistrationFilters";
import { browseParams, emptyFilters, filterCount, filterOptions, filterPrograms, invalidPrice, requestPrograms,
  type Filters, type MatchResponse, type ProgramMatch } from "./registrationPrograms";
import type { StudentMatchingProfile } from "./StudentMatchingOnboarding";
import type { RegistrationDraft, SuggestedIdentity } from "./registrationDraft";

const RegistrationDocuments=lazy(()=>import("./RegistrationDocuments"));
type Props={
  initial:MatchResponse;
  profile:StudentMatchingProfile;
  draft:RegistrationDraft|null;
  onStep:(step:number)=>void;
  onBack:()=>void;
  onChangeChoice:()=>void;
  onComplete:(profile:StudentMatchingProfile,draft:RegistrationDraft,identity:SuggestedIdentity,program:ProgramMatch)=>void;
};

function useProgramList(initial:MatchResponse,profile:StudentMatchingProfile) {
  const [filters,setFilters]=useState<Filters>(emptyFilters);
  const [page,setPage]=useState(initial);
  const [limit,setLimit]=useState(12);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState(false);
  const [retry,setRetry]=useState(0);
  const [offset,setOffset]=useState(0);
  const remote=initial.meta.nextOffset!=null && (filterCount(filters)>0 || filters.sort!=="university" || offset>0);
  const options=useMemo(()=>filterOptions(initial,filters),[initial,filters]);

  useEffect(()=>{
    if (!remote || invalidPrice(filters)) return;
    const controller=new AbortController();
    let current=true;
    let timeout:ReturnType<typeof setTimeout>;
    // Coalesce typing and rapid filter changes. A cancelled request must never
    // overwrite newer filters, including when it fails after a successful retry.
    const timer=setTimeout(async()=>{
      timeout=setTimeout(()=>controller.abort(),15000);
      try {
        const data=await requestPrograms(browseParams(profile,filters,offset),controller.signal);
        if(!current) return;
        if(data.meta.nextOffset!=null && data.meta.nextOffset<=offset) throw new Error("INVALID_CURSOR");
        setPage(previous=>{
          if(!offset) return data;
          const merged=new Map(previous.programs.map(p=>[p.id,p]));
          for(const row of data.programs) merged.set(row.id,row);
          return {...data,programs:[...merged.values()]};
        });
      } catch {
        if(current) setError(true);
      } finally {
        clearTimeout(timeout);
        if(current) setLoading(false);
      }
    },offset?0:450);
    return ()=>{current=false;clearTimeout(timer);clearTimeout(timeout);controller.abort();};
  },[remote,filters,offset,profile,retry]);

  function change(next:Filters) {
    setFilters(next);
    setLimit(12);setOffset(0);setPage(initial);setError(false);
    setLoading(!invalidPrice(next) && initial.meta.nextOffset!=null && (filterCount(next)>0 || next.sort!=="university"));
  }
  function update(patch:Partial<Filters>) {
    const next={...filters,...patch};
    change(next);
  }
  const programs=useMemo(()=>{
    if(invalidPrice(filters)||(!offset && (loading||error))) return [];
    return remote?page.programs:filterPrograms(initial.programs,filters);
  },[initial,filters,remote,offset,loading,error,page]);
  const hasNext=page.meta.nextOffset!=null;
  const count=hasNext ? options.count : programs.length;
  function more(){
    if(programs.length<=limit && hasNext) {
      setOffset(page.meta.nextOffset!);setLoading(true);
    }
    setLimit(l=>l+12);
  }
  return {filters,update,clear:()=>change({...emptyFilters,sort:filters.sort}), options,loading,error,
    reload:()=>{setLoading(true);setError(false);setRetry(v=>v+1);},
    programs:programs.slice(0,limit), count, loaded:programs.length, more,
    canLoad:hasNext||programs.length>limit, limited:!!initial.facets?.partial || (!initial.facets && initial.meta.truncated)};
}

export default function ProgramExplorer({initial,profile,draft,onStep,onChangeChoice,onComplete,onBack}:Props) {
  const {t,lang}=useI18n();
  const list=useProgramList(initial,profile);
  const {filters,options,update,clear}=list;
  const [detail,setDetail]=useState<MatchResponse|null>(null);
  const [info,setInfo]=useState(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState(false);
  const [documents,setDocuments]=useState(false);
  const [documentProgram,setDocumentProgram]=useState<ProgramMatch|null>(null);
  const previous=useRef({top:0,id:""});
  const active=useRef<AbortController|null>(null);
  const title=useRef<HTMLDivElement>(null);
  const preview=detail?.preview?.body;
  const selected=preview?.selected;
  const p=selected && {...selected,...detail?.details};
  const disabled=loading||list.loading;
  const invalid=invalidPrice(filters);
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  useEffect(()=>{
    onStep(documents?4:3);
    if(!selected && previous.current.id){
      const {id,top}=previous.current;
      previous.current={top:0,id:""};
      (document.getElementById(id)??title.current)?.focus({preventScroll:true});
      window.scrollTo(0,top);
    } else {
      title.current?.focus({preventScroll:true});
      window.scrollTo(0,0);
    }
  },[selected?.id,documents,onStep]);

  async function open(id:number,mode:"info"|"choose") {
    if(disabled) return;
    if(!preview) previous.current={top:window.scrollY,id:"program-"+mode+"-"+id};
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;
    const timeout=setTimeout(()=>controller.abort(),15000);
    setLoading(true);setError(false);
    try {
      const response=await requestPrograms({...profile,preferredCountryCodes:filters.countries,selectedProgramId:id,previewOnly:true},controller.signal);
      if(active.current!==controller) return;
      if(response.preview?.body.selected.id!==id || response.details?.id!==id) throw new Error("INVALID_SELECTION");
      setDetail(response);setInfo(mode==="info");
    } catch { if(active.current===controller) setError(true); }
    finally {
      clearTimeout(timeout);
      if(active.current===controller){active.current=null;setLoading(false);}
    }
  }

  function goToDocuments() {
    if(!p || preview?.assessment.academicStatus==="not_met" || loading) return;
    if(documentProgram?.id!==p.id) onChangeChoice();
    setDocumentProgram(p);setDocuments(true);
  }

  const controls={filters,options,update,clear};
  const noCount=invalid||list.error||(list.loading && !list.loaded);
  return <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
    <div ref={title} tabIndex={-1} className="outline-none">
      <Button type="button" disabled={loading} variant="link" className="gap-2 p-0" onClick={()=>{
        setError(false);
        if(documents) setDocuments(false);
        else if(preview) setDetail(null);
        else onBack();
      }}><ArrowLeft className="size-4 rtl:rotate-180"/>{t(documents?"programs.programDetails":preview?"registrationBrowse.back":"registrationBrowse.edit")}</Button>
    </div>
    {error && <div role="alert" className="sticky top-2 z-10 rounded-xl border bg-card p-4 text-sm text-destructive shadow-sm">{t("courseFinderPage.temporaryServiceUnavailable")}</div>}
    {loading && <div role="status" className="fixed inset-x-0 bottom-6 z-20 mx-auto flex w-fit items-center gap-2 rounded-full border bg-card px-5 py-3 shadow-lg">
      <Loader2 className="size-4 animate-spin"/>{t("common.loading")}
    </div>}
    {p && preview ? !documents && <ProgramDetail key={p.id} p={p} preview={preview} info={info} limited={!!detail?.meta.alternativeSearchLimited}
      loading={loading} onOpen={open} onDocuments={goToDocuments}/> :
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="flex flex-wrap items-center gap-3 font-display text-2xl font-bold tracking-tight sm:text-3xl">{t("registrationBrowse.programs")}
            {!noCount && <span aria-live="polite" className="rounded-lg bg-primary/10 px-3 py-1 text-base font-semibold tabular-nums text-primary">
              {(list.count??list.loaded).toLocaleString(lang)}{list.count==null?"+":""}
            </span>}
          </h1>
          {filterCount(filters)>0 && <Button type="button" variant="link" onClick={clear} className="h-auto px-0">{t("programs.clearFilters")}</Button>}
        </div>
        <p className="text-sm text-muted-foreground">{t("registrationBrowse.disclaimer")}</p>
        {list.limited && <p className="text-xs text-muted-foreground">{t("registrationBrowse.limited")}</p>}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute start-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground"/>
            <Input type="search" id="match-search" className="h-12 bg-card ps-12" maxLength={120}
              aria-label={t("programs.searchPlaceholder")} placeholder={t("programs.searchPlaceholder")} value={filters.query}
              onChange={e=>update({query:e.target.value})}/>
          </div>
          <label className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl border bg-card px-3 text-sm shadow-sm">
            <ArrowUpDown className="size-4 text-primary"/>
            <select aria-label={translateUi(lang,"Sort programs")} value={filters.sort} onChange={e=>update({sort:e.target.value==="program"?"program":"university"})}
              className="min-h-10 min-w-0 flex-1 bg-card text-sm">
              <option value="university">{t("common.university")} · A–Z</option>
              <option value="program">{t("common.program")} · A–Z</option>
            </select>
          </label>
        </div>
        <ActiveFilters {...controls}/>
        <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[16.5rem_minmax(0,1fr)] xl:grid-cols-[18rem_minmax(0,1fr)]">
          <FilterPanel {...controls}/>
          <div className="min-w-0 space-y-5" aria-busy={list.loading}>
            <div data-testid="program-grid" className="grid min-w-0 gap-4 sm:grid-cols-2 min-[1380px]:grid-cols-3">
              {list.programs.map(program=><RegistrationCard key={program.id} p={program} onOpen={open} disabled={disabled}/>)}
            </div>
            {invalid ? <p role="status">{t("registrationBrowse.invalidRange")}</p> :
              list.error ? <div className="space-y-3 rounded-xl border bg-card p-6 text-center">
                <p role="alert">{t("courseFinderPage.temporaryServiceUnavailable")}</p>
                <Button type="button" variant="outline" onClick={list.reload}>{t("common.retry")}</Button>
              </div> :
              list.loading ? <div role="status" className="flex items-center justify-center gap-2 p-8">
                <Loader2 className="size-4 animate-spin"/>{t("common.loading")}</div> : <>
                {!list.loaded && !list.canLoad && <div className="space-y-2 rounded-2xl border bg-card px-4 py-12 text-center">
                  <h2 className="text-lg font-semibold">{t("programs.noResults")}</h2>
                  <p className="text-muted-foreground">{t("programs.noResultsDesc")}</p>
                </div>}
                {list.canLoad && <Button type="button" className="min-h-11 w-full bg-card" variant="outline" onClick={list.more} disabled={disabled}>{t("workPipelines.showMore")}</Button>}
              </>}
          </div>
        </div>
      </div>}
    {documentProgram && <div hidden={!documents}>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <aside className="min-w-0 space-y-4 rounded-2xl border bg-card p-5 shadow-sm lg:sticky lg:top-5">
          <University p={documentProgram}/>
          <h2 className="text-xl font-bold">{documentProgram.name}</h2>
          <ProgramCosts p={documentProgram}/>
        </aside>
        <Suspense fallback={<p role="status">{t("common.loading")}</p>}>
          <RegistrationDocuments key={documentProgram.id} programId={documentProgram.id} initial={draft}
            school={registrationSchoolField(profile)} disabled={loading || !documents}
            onContinue={(next,identity)=>{
              if(documents && selected?.id===documentProgram.id && next.programId===selected.id)
                onComplete({...profile,preferredCountryCodes:filters.countries,selectedProgramId:selected.id},next,identity,documentProgram);
            }}/>
        </Suspense>
      </div>
    </div>}
  </div>;
}
