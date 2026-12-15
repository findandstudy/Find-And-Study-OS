import { useEffect, useState } from "react";
import { Check, ChevronDown, Globe2, SlidersHorizontal, X } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle, SheetTrigger, SheetClose } from "@/components/ui/sheet";
import { CountryFlag } from "@/components/CountryFlag";
import { type Filters, type filterOptions, filterCount, hasPrice, invalidPrice } from "./registrationPrograms";

type Props = {
  filters:Filters;
  options:ReturnType<typeof filterOptions>;
  update:(patch:Partial<Filters>)=>void;
  clear:()=>void;
};

function Picker({id,label,all,value,items,onChange}:{
  id:string;label:string;all:string;value:string;items:[string,string][];onChange:(value:string)=>void;
}) {
  const {dir}=useI18n();
  return <div className="min-w-0 space-y-1.5">
    <Label htmlFor={id}>{label}</Label>
    <Select dir={dir} value={value ? "v:"+value : "all"} onValueChange={v=>onChange(v==="all"?"":v.slice(2))}>
      <SelectTrigger className="min-h-11 bg-background" id={id}><SelectValue /></SelectTrigger>
      <SelectContent position="popper" className="max-h-72 registration-filter-options">
        <SelectItem value="all">{all}</SelectItem>
        {items.map(([key,text])=><SelectItem key={key} className="whitespace-normal [overflow-wrap:anywhere]" value={"v:"+key}>{text}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

function Controls({filters:f,options:o,update}:Props) {
  const {t,lang}=useI18n();
  const countryOptions=o.countries;
  return <div className="min-w-0 space-y-5">
    <div className="space-y-4">
      <Picker id="match-language" value={f.language} label={t("programs.filterLanguage")} all={t("programs.allLanguages")}
        items={o.languages.map(l=>[l,l])} onChange={language=>update({language})}/>
      <Picker id="match-field" value={f.field} label={t("programs.filterField")} all={t("programs.allFields")}
        items={o.fields.map(v=>[v,v])} onChange={field=>update({field})}/>
    </div>
    <fieldset className="min-w-0 border-y py-3">
      <legend className="flex items-center gap-2 bg-card pe-2 text-sm font-semibold">
        <Globe2 className="size-4 text-primary" aria-hidden/>{t("registrationBrowse.destinations")}
      </legend>
      <div className="registration-country-list space-y-0.5 overflow-y-auto overscroll-contain pe-1">
        {countryOptions.map(({name,code,count})=>{
          const selected=f.countries.includes(code);
          return <button key={code} type="button" aria-pressed={selected} disabled={!selected && f.countries.length>=20}
            onClick={()=>update({countries:selected?f.countries.filter(c=>c!==code):[...f.countries,code]})}
            className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:opacity-50 ${selected?"bg-primary/10 font-semibold text-primary":""}`}>
            <span className={`grid size-4 shrink-0 place-items-center rounded border ${selected?"border-primary bg-primary text-primary-foreground":"border-input"}`}>{selected&&<Check className="size-3"/>}</span>
            <CountryFlag code={code} size="sm" alt="" hideOnError/><span className="flex-1 [overflow-wrap:anywhere]">{name}</span>
            <span className="text-xs tabular-nums text-muted-foreground">{count.toLocaleString(lang)}</span>
          </button>;
        })}
        {!countryOptions.length && <p className="text-sm text-muted-foreground">{t("programs.noResultsDesc")}</p>}
      </div>
    </fieldset>
    <Picker id="match-university" value={f.university} label={t("programs.filterUniversity")} all={t("programs.allUniversities")}
      items={o.schools.map(u=>[String(u.id),u.name])} onChange={university=>update({university})}/>
    {!!o.currencies.length && <details className="group border-t pt-4" open={hasPrice(f)||undefined}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold">
        {t("programs.filterTuitionFee")}<ChevronDown className="size-4 group-open:rotate-180"/>
      </summary>
      <div className="mt-3 grid min-w-0 grid-cols-2 gap-2">
        <select id="match-currency" className="select-frame col-span-2 min-h-11 w-full px-3 text-sm"
          aria-label={t("catalogPage.currency")} value={f.currency}
          onChange={e=>update({currency:e.target.value,min:"",max:""})}>
          <option value="">{t("common.all")}</option>
          {o.currencies.map(code=><option key={code}>{code}</option>)}
        </select>
        {(["min","max"] as const).map(key=><Input type="number" key={key} min={0} max={100000000} step="any"
          placeholder={t(key==="min"?"programs.feeMin":"programs.feeMax")} aria-label={t(key==="min"?"programs.feeMin":"programs.feeMax")}
          value={f[key]} aria-invalid={invalidPrice(f)} className="min-h-11 min-w-0" disabled={!f.currency}
          onChange={e=>update({[key]:e.target.value})}/>)}
        {invalidPrice(f)&&<p role="alert" className="col-span-2 text-sm text-destructive">{t("registrationBrowse.invalidRange")}</p>}
      </div>
    </details>}
  </div>;
}

export function FilterPanel(props:Props) {
  const {t,dir}=useI18n();
  const [open,setOpen]=useState(false);
  const count=filterCount(props.filters);
  useEffect(()=>{
    const desktop=window.matchMedia("(min-width: 64rem)");
    const close=()=>{if(desktop.matches) setOpen(false);};
    desktop.addEventListener("change",close);
    return ()=>desktop.removeEventListener("change",close);
  },[]);
  const title=<><SlidersHorizontal className="size-4 shrink-0 text-primary"/>{t("workPipelines.filters")}</>;
  return <>
    <aside className="registration-filters min-w-0 rounded-2xl border bg-card p-5 shadow-sm">
      <h2 className="mb-5 flex items-center gap-2 font-semibold">{title}</h2>
      {!open && <Controls {...props}/>}
    </aside>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild><Button variant="outline" type="button" id="match-filters" className="min-h-11 min-w-0 gap-2 whitespace-normal border-border bg-card px-2 sm:min-h-12 lg:hidden">
        {title}{count>0&&<span className="rounded-full bg-primary px-2 text-xs text-primary-foreground">{count}</span>}
      </Button></SheetTrigger>
      <SheetContent dir={dir} side="bottom" className="flex registration-filter-sheet flex-col rounded-t-2xl bg-card p-5 sm:max-w-lg">
        <SheetTitle className="flex items-center gap-2 px-4">{title}</SheetTitle>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-1 pb-2">{open&&<Controls {...props}/>}</div>
        <div className="flex shrink-0 items-center gap-2 border-t pt-3 registration-filter-footer">
          <Button variant="ghost" type="button" className="min-h-11 flex-1 whitespace-normal" onClick={props.clear}>{t("programs.clearFilters")}</Button>
          <SheetClose asChild><Button type="button" disabled={invalidPrice(props.filters)} className="min-h-11 flex-1">{t("common.done")}</Button></SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  </>;
}

export function ActiveFilters({filters:f,update,options:o}:Props) {
  const {t}=useI18n();
  function chip(text:string,key:string,patch:Partial<Filters>) {
    return text && <button type="button" key={key} aria-label={t("common.remove")+" "+text} onClick={()=>update(patch)}
      className="inline-flex min-h-8 max-w-full items-center gap-2 rounded-full border border-primary/15 bg-primary/5 px-3 py-1 text-start text-xs font-medium text-primary hover:bg-primary/10">
      <span className="truncate">{text}</span><X className="size-3.5 shrink-0" aria-hidden/>
    </button>;
  }
  return <div className="registration-current flex min-w-0 flex-wrap items-center gap-2">
    {f.countries.map(code=>chip(o.countries.find(c=>c.code===code)?.name??code,code,{countries:f.countries.filter(c=>c!==code)}))}
    {chip(f.language,"language",{language:""})}
    {chip(f.field,"field",{field:""})}
    {chip(o.schools.find(u=>u.id===+f.university)?.name??"","school",{university:""})}
    {hasPrice(f)&&chip([f.currency,f.min||f.max?(f.min||"0")+" – "+(f.max||"∞"):""].join(" "),"price",{currency:"",min:"",max:""})}
  </div>;
}
