import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { customFetch } from "@workspace/api-client-react";
import { contentNetworkTitles, safeContentPath, type ContentLink } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";

export function ContentLinks() {
  const {lang}=useI18n(); const [path]=useLocation();
  const [state,setState]=useState<{path:string;locale:string;links:ContentLink[]}>(()=>{
    try{return JSON.parse(document.getElementById('public-content-links')?.textContent??'null')??{path:'',locale:'',links:[]};}catch{return {path:'',locale:'',links:[]};}
  });
  useEffect(()=>{
    const controller=new AbortController();
    customFetch<{links:ContentLink[]}>(`/api/public/web/content-links?locale=${encodeURIComponent(lang)}&path=${encodeURIComponent(path)}`,{signal:controller.signal,cache:'no-store'})
      .then(value=>setState({path,locale:lang,links:value.links})).catch(()=>{if(!controller.signal.aborted)setState({path,locale:lang,links:[]});});
    return ()=>controller.abort();
  },[path,lang]);
  const links=state.path===path&&state.locale===lang?state.links.filter(link=>safeContentPath(link.canonicalPath,lang)):[];
  if(!links.length)return null;
  return <section data-content-links className="mx-auto my-8 w-full max-w-7xl px-4 sm:px-6">
    <h2 className="text-2xl font-bold text-foreground">{contentNetworkTitles[lang]}</h2>
    <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{links.map(link=><Link key={link.canonicalPath} href={link.canonicalPath} className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-card p-5 font-semibold text-foreground transition-colors hover:border-primary hover:text-primary"><span>{link.title}</span><span aria-hidden="true">→</span></Link>)}</div>
  </section>;
}
