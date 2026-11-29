import { ContentLinks } from "@/components/public/ContentLinks";
import { blogPresentation, blogReadingTools, blogReadingLabels } from "@workspace/api-zod";
import { blogArticleStructuredData, type BlogEditorial } from "@workspace/api-zod";
import { PublicPageHeader } from "./PublicPageHeader";
import { useEffect, useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { ArrowLeft, ArrowRight, BookOpen, Calendar, Clock } from "lucide-react";
import { Link } from "wouter";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { SITE_NAME, SITE_URL, useJsonLd } from "@/hooks/use-json-ld";
import { useSeo } from "@/hooks/use-seo";
import type { Language } from "@/lib/i18n";
import { sanitizePublicHtmlContent } from "@/lib/publicHtmlSanitizer";
import "./guideEditorial.css";
import "./innerPagesVistara.css";

type GuideResponse = {
  data: {
    id: number;
    title: string;
    excerpt: string | null;
    body: string;
    editorial?: BlogEditorial;
    categories?: Array<{ name: string; canonicalPath: string }>;
    imageUrl?: string | null;
    authorName?: string | null;
    publishedAt: string;
    updatedAt: string;
    readTime: number | null;
  };
  related: Array<{
    id: number;
    title: string;
    excerpt: string | null;
    publishedAt: string;
    canonicalPath: string;
  }>;
  meta: {
    title: string;
    description: string;
    indexable: boolean;
    canonicalPath: string;
    alternatePaths: Partial<Record<Language, string>>;
    internalLinkPolicy: "PUBLISHED_INDEXABLE_ONLY" | "DISABLED_OR_EMPTY";
    robotsFollow?: boolean;
    ogTitle?: string | null;
    ogDescription?: string | null;
    ogImageUrl?: string | null;
    twitterTitle?: string | null;
    twitterDescription?: string | null;
    twitterImageUrl?: string | null;
  };
};

export default function GuideDetail({ routeKey }: { routeKey: string }) {
  const { t, lang, localePath } = useI18n();
  const copy = (key: string, fallback: string) => {
    const translated = t(key);
    return translated === key ? fallback : translated;
  };
  const [guide, setGuide] = useState<GuideResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller=new AbortController();
    setGuide(null);
    setLoading(true);
    setFailed(false);
    customFetch<GuideResponse>(
      `/api/public/web/guides/${encodeURIComponent(routeKey)}?locale=${encodeURIComponent(lang)}`,
      { method: "GET", cache: "no-store", signal:controller.signal },
    )
      .then(value=>{if(!controller.signal.aborted)setGuide(value);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  }, [lang, routeKey]);

  useSeo({
    title: guide?.meta.title || copy("blog.badge", "The Blog"),
    description: guide?.meta.description || t("seo.blogDesc"),
    canonical: guide ? `${SITE_URL}${guide.meta.canonicalPath}` : undefined,
    noindex: !guide?.meta.indexable,
    nofollow: guide?.meta.robotsFollow === false,
    ogType: "article",
    ogTitle: guide?.meta.ogTitle || undefined,
    ogDescription: guide?.meta.ogDescription || undefined,
    ogImage: guide?.meta.ogImageUrl || undefined,
    twitterTitle: guide?.meta.twitterTitle || undefined,
    twitterDescription: guide?.meta.twitterDescription || undefined,
    twitterImage: guide?.meta.twitterImageUrl || undefined,
    lang,
    alternates: guide?.meta.alternatePaths,
  });

  useJsonLd(guide ? blogArticleStructuredData({ ...guide.data,
    siteUrl: SITE_URL, canonicalPath: guide.meta.canonicalPath, locale: lang,
    description: guide.meta.description }) : []);

  if (loading) {
    return <main className="mx-auto max-w-3xl px-4 py-28"><div className="h-10 w-3/4 animate-pulse rounded bg-secondary" /><div className="mt-8 h-72 animate-pulse rounded-2xl bg-secondary" /></main>;
  }
  if (failed || !guide) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-28 text-center">
        <BookOpen className="mx-auto h-14 w-14 text-muted-foreground/30" />
        <h1 className="mt-5 text-2xl font-bold">{copy("blog.noArticles", "No articles found")}</h1>
        <p className="mt-2 text-muted-foreground">{copy("blog.tryAdjusting", "Try adjusting your search or filters")}</p>
        <Button asChild variant="outline" className="mt-7 rounded-full">
          <Link href={localePath("/blog")}><ArrowLeft className="mr-2 h-4 w-4" />{copy("blog.badge", "The Blog")}</Link>
        </Button>
      </main>
    );
  }


  const reading=blogReadingTools(sanitizePublicHtmlContent(blogPresentation(guide.data.body,guide.data.editorial).body));
  const labels=blogReadingLabels[lang]!;
  const worksheet="/api/public/web/guides/"+encodeURIComponent(routeKey)+"/worksheet.csv?locale="+encodeURIComponent(lang);
  return (
    <main className="inner-guide-page">
      <PublicPageHeader title={guide.data.title} parents={[{title:copy("blog.badge","Blog"),url:localePath("/blog")}, ...(guide.data.categories ?? []).map(item => ({title:item.name,url:item.canonicalPath}))]}/>
      <div className="inner-guide-stage">
        {guide.data.imageUrl || guide.meta.ogImageUrl ? <figure className="inner-guide-cover"><img src={guide.data.imageUrl || guide.meta.ogImageUrl || ""} alt={guide.data.editorial?.imageAlt || guide.data.title} /></figure> : null}
        <article className="inner-guide-article">
          <div className="mb-5 flex flex-wrap gap-4 text-sm text-muted-foreground">
            {guide.data.authorName ? <span>{guide.data.authorName}</span> : null}
            <time dateTime={guide.data.publishedAt}>{new Date(guide.data.publishedAt).toLocaleDateString(lang)}</time>
            {guide.data.readTime ? <span>{guide.data.readTime} {t("blog.minRead")}</span> : null}
          </div>
          {guide.data.editorial?.shortAnswer ? <p className="mb-6 text-lg leading-8">{guide.data.editorial.shortAnswer}</p> : null}
          {!guide.data.editorial?.shortAnswer && guide.data.excerpt ? <p className="inner-guide-lead">{guide.data.excerpt}</p> : null}
          {reading.outline.length>=3 ? <nav aria-label={labels.contents} className="guide-contents mb-6 rounded-2xl border bg-secondary/30 p-5"><strong>{labels.contents}</strong><ul className="mt-3 grid gap-2 sm:grid-cols-2">{reading.outline.map(item=><li key={item.id}><a className="text-sm underline-offset-4 hover:text-primary hover:underline" href={'#'+item.id}>{item.title}</a></li>)}</ul></nav> : null}
          {reading.csv ? <a className="mb-6 inline-flex rounded-full border px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-secondary focus-visible:outline focus-visible:outline-2" href={worksheet} download>{labels.download}</a> : null}
          <div className="guide-html prose prose-slate max-w-none dark:prose-invert" dangerouslySetInnerHTML={{ __html: reading.body }} />
          {blogPresentation(guide.data.body, guide.data.editorial).faq.length ? <section className="mt-8 space-y-3">{blogPresentation(guide.data.body, guide.data.editorial).faq.map(item => <details key={item.question} className="rounded-xl border p-4"><summary className="cursor-pointer font-semibold">{item.question}</summary><p className="mt-3 whitespace-pre-line leading-7">{item.answer}</p></details>)}</section> : null}
          {blogPresentation(guide.data.body, guide.data.editorial).sourceUrls.length ? <ul className="mt-8 space-y-2">{blogPresentation(guide.data.body, guide.data.editorial).sourceUrls.map(url => <li key={url}><a href={url} rel="noopener noreferrer" className="break-all text-primary underline">{guide.data.editorial?.sourceLabels?.[url]||url}</a></li>)}</ul> : null}
          {guide.data.editorial?.reviewerName ? <p className="mt-6 text-sm text-muted-foreground">{guide.data.editorial.reviewerName}{guide.data.editorial.reviewedOn ? " · " + guide.data.editorial.reviewedOn : ""}</p> : null}
        </article>
        <ContentLinks />
        <Link href={localePath("/blog")} className="inner-guide-back"><ArrowLeft aria-hidden="true" />{copy("blog.badge", "The Blog")}</Link>
      </div>
    </main>
  );
}
