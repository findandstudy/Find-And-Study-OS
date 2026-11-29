import { useEffect, useRef, useState } from "react";
import type { BlogEditorial } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

export function BlogEditorialFields({ value, onChange }: {
  value: BlogEditorial; onChange: (value: BlogEditorial) => void;
}) {
  const { t } = useI18n();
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
    <div className="grid gap-4 sm:grid-cols-2">
      {field("focusKeyword", t("blogSeo.focusKeyword"))}
      {field("relatedKeywords", t("blogSeo.relatedKeywords"))}
    </div>
    {field("shortAnswer", t("blogSeo.shortAnswer"), true)}
    {field("imageAlt", t("blogSeo.imageAlt"))}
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
