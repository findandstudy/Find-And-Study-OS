import { useEffect, useRef, useState } from "react";
import { contentNetworkTitles, contentKey, blogReadingLabels, type ContentNode, type BlogEditorial } from "@workspace/api-zod";
import { customFetch } from "@workspace/api-client-react";
import { useI18n } from "@/hooks/use-i18n";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

export function BlogEditorialFields({ value, onChange,locale,postId }: {
  value: BlogEditorial; onChange: (value: BlogEditorial) => void; locale?:string;postId?:number;
}) {
  const { t,lang } = useI18n();
  const [candidates,setCandidates]=useState<ContentNode[]>([]);
  const [search,setSearch]=useState('');
  const [stale,setStale]=useState<string[]>([]);
  useEffect(()=>{const controller=new AbortController();setStale([]);if(postId)customFetch<{translations:Record<string,string>}>(`/api/website/blog-posts/${postId}/editorial-health`,{signal:controller.signal}).then(result=>{if(!controller.signal.aborted)setStale(Object.keys(result.translations).filter(key=>result.translations[key]==='stale'));}).catch(()=>{});return()=>controller.abort();},[postId]);
  useEffect(()=>{const controller=new AbortController();customFetch<{nodes:ContentNode[]}>(`/api/website/content-link-candidates?locale=${encodeURIComponent(locale??lang)}`,{signal:controller.signal}).then(value=>setCandidates(value.nodes)).catch(()=>setCandidates([]));return ()=>controller.abort();},[locale,lang]);
  const sourceValue = (value.sourceUrls ?? []).join("\n");
  const [sourceText, setSourceText] = useState(sourceValue);
  const lastSourceValue = useRef(sourceValue);
  useEffect(() => {
    if (sourceValue !== lastSourceValue.current) {
      lastSourceValue.current = sourceValue;
      setSourceText(sourceValue);
    }
  }, [sourceValue]);
  const update = (patch: Partial<BlogEditorial>) => onChange({ ...value, ...patch });
  const field = (key: "focusKeyword" | "relatedKeywords" | "shortAnswer" | "imageAlt" | "reviewerName",
    label: string, multiline = false) => <div className="space-y-1.5" key={key}>
      <Label htmlFor={"blog-" + key}>{label}</Label>
      {multiline ? <Textarea id={"blog-" + key} value={value[key] ?? ""} onChange={e => update({ [key]: e.target.value })} />
        : <Input id={"blog-" + key} value={value[key] ?? ""} onChange={e => update({ [key]: e.target.value })} />}
    </div>;
  return <section className="space-y-4 rounded-xl border p-4">
    <h4 className="font-semibold">{t("blogSeo.editorial")}</h4>
    {stale.length>0?<p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{blogReadingLabels[lang]!.translationStale} ({stale.join(', ')})</p>:null}
    {value.sourceEvidence?.length?<ul className="space-y-1 text-xs text-muted-foreground">{value.sourceEvidence.map(source=><li key={source.url}>{value.sourceLabels?.[source.url]||new URL(source.url).hostname} · {blogReadingLabels[lang]!.sourceSnapshot}: {new Date(source.retrievedAt).toLocaleDateString(lang)}</li>)}</ul>:null}
    <div className="grid gap-4 sm:grid-cols-2">
      {field("focusKeyword", t("blogSeo.focusKeyword"))}
      {field("relatedKeywords", t("blogSeo.relatedKeywords"))}
    </div>
    {field("shortAnswer", t("blogSeo.shortAnswer"), true)}
    {field("imageAlt", t("blogSeo.imageAlt"))}
    <div className="grid gap-3 sm:grid-cols-2">
      <Label>{t('blogSeo.authorType')}<select className="mt-2 w-full rounded-lg border bg-background p-2" value={value.authorType??'Organization'} onChange={e=>update({authorType:e.target.value as 'Organization'|'Person'})}><option value="Organization">{t('blogSeo.organization')}</option><option value="Person">{t('blogSeo.person')}</option></select></Label>
      <Label>{t('blogSeo.authorName')}<Input value={value.authorName??'Find And Study'} onChange={e=>update({authorName:e.target.value})}/></Label>
      <Label>{t('blogSeo.authorUrl')}<Input type="url" value={value.authorUrl??''} onChange={e=>update({authorUrl:e.target.value||undefined})}/></Label>
    </div>
    <fieldset className="space-y-3 rounded-xl border p-4">
      <legend className="px-2 font-semibold">{contentNetworkTitles[lang]}</legend>
      <label className="flex items-center gap-2"><input type="checkbox" checked={value.automaticLinks!==false} onChange={e=>update({automaticLinks:e.target.checked})}/>{t('blogSeo.automaticLinks')}</label>
      <Input aria-label={t('common.search')} placeholder={t('common.search')} value={search} onChange={e=>setSearch(e.target.value)}/>
      <div className="max-h-52 space-y-2 overflow-y-auto">{candidates.filter(item=>item.title.toLocaleLowerCase().includes(search.toLocaleLowerCase())).slice(0,80).map(item=>{
        const selected=value.relatedEntities?.some(ref=>contentKey(ref)===contentKey(item))??false;
        return <label key={contentKey(item)} className="flex items-start gap-2 text-sm"><input type="checkbox" checked={selected} disabled={!selected&&(value.relatedEntities?.length??0)>=8} onChange={e=>{const ref={kind:item.kind,id:item.id};update({relatedEntities:e.target.checked?[...(value.relatedEntities??[]),ref]:(value.relatedEntities??[]).filter(r=>contentKey(r)!==contentKey(item)),excludedEntities:e.target.checked?(value.excludedEntities??[]).filter(r=>contentKey(r)!==contentKey(item)):[...(value.excludedEntities??[]).filter(r=>contentKey(r)!==contentKey(item)),ref].slice(0,30)});}}/><span>{item.title}</span></label>;
      })}</div>
    </fieldset>
    <div className="space-y-1.5"><Label htmlFor="blog-article-type">{t("blogSeo.articleType")}</Label>
      <select id="blog-article-type" className="w-full rounded-lg border bg-background p-2" value={value.articleType ?? "Article"}
        onChange={e => update({ articleType: e.target.value as "Article" | "BlogPosting" })}>
        <option value="Article">Article</option><option value="BlogPosting">BlogPosting</option>
      </select>
    </div>
    <div className="grid gap-4 sm:grid-cols-2">
      {field("reviewerName", t("blogSeo.reviewer"))}
      <div className="space-y-1.5"><Label htmlFor="blog-reviewed">{t("blogSeo.reviewedOn")}</Label>
        <Input id="blog-reviewed" type="date" max={new Date().toISOString().slice(0, 10)} value={value.reviewedOn ?? ""}
          onChange={e => update({ reviewedOn: e.target.value || undefined })} /></div>
    </div>
    <div className="space-y-1.5"><Label htmlFor="blog-sources">{t("blogSeo.sources")}</Label>
      <Textarea id="blog-sources" dir="ltr" value={sourceText}
        onChange={e => {
          const raw = e.target.value;
          const sourceUrls = raw.split("\n").map(line => line.trim()).filter(Boolean);
          lastSourceValue.current = sourceUrls.join("\n");
          setSourceText(raw);
          update({ sourceUrls });
        }} /></div>
    <div className="flex items-center justify-between"><h5 className="font-medium">{t("blogSeo.faq")}</h5>
      <Button type="button" size="sm" variant="outline" disabled={(value.faq?.length ?? 0) >= 12}
        onClick={() => update({ faq: [...(value.faq ?? []), { question: "", answer: "" }] })}>{t("common.add")}</Button></div>
    {(value.faq ?? []).map((item, index) => <div key={index} className="space-y-2 rounded-lg border p-3">
      <Label htmlFor={"blog-question-" + index}>{t("blogSeo.question")}</Label>
      <Input id={"blog-question-" + index} value={item.question} onChange={e => update({
        faq: value.faq!.map((row, i) => i === index ? { ...row, question: e.target.value } : row),
      })} />
      <Label htmlFor={"blog-answer-" + index}>{t("blogSeo.answer")}</Label>
      <Textarea id={"blog-answer-" + index} value={item.answer} onChange={e => update({
        faq: value.faq!.map((row, i) => i === index ? { ...row, answer: e.target.value } : row),
      })} />
      <Button type="button" size="sm" variant="ghost" onClick={() => update({ faq: value.faq!.filter((_, i) => i !== index) })}>{t("common.remove")}</Button>
    </div>)}
    <p className="text-xs text-muted-foreground">{t("blogSeo.previewHint")}</p>
  </section>;
}
