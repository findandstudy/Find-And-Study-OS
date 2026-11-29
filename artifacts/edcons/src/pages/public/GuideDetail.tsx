import { blogPresentation, blogReadingTools, blogReadingLabels } from "@workspace/api-zod";
import { blogArticleStructuredData, type BlogEditorial } from "@workspace/api-zod";
import { PublicPageHeader } from "./PublicPageHeader";
import { ContentLinks } from "@/components/public/ContentLinks";
import { useEffect, useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { ArrowLeft, BookOpen, Calendar, Clock } from "lucide-react";
import { Link } from "wouter";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { SITE_NAME, SITE_URL, useJsonLd } from "@/hooks/use-json-ld";
import { useSeo } from "@/hooks/use-seo";
import type { Language } from "@/lib/i18n";
import { sanitizePublicHtmlContent } from "@/lib/publicHtmlSanitizer";
import "./guideEditorial.css";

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
  const [guide, setGuide] = useState<GuideResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setGuide(null);
    setLoading(true);
    setFailed(false);
    customFetch<GuideResponse>(
      `/api/public/web/guides/${encodeURIComponent(routeKey)}?locale=${encodeURIComponent(lang)}`,
      { method: "GET", cache: "no-store", signal: controller.signal },
    )
      .then(value => { if (!controller.signal.aborted) setGuide(value); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [lang, routeKey]);

  useSeo({
    title: guide?.meta.title || t("blog.badge"),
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
        <h1 className="mt-5 text-2xl font-bold">{t("blog.noArticles")}</h1>
        <p className="mt-2 text-muted-foreground">{t("blog.tryAdjusting")}</p>
        <Button asChild variant="outline" className="mt-7 rounded-full">
          <Link href={localePath("/blog")}><ArrowLeft className="mr-2 h-4 w-4" />{t("blog.badge")}</Link>
        </Button>
      </main>
    );
  }

  const presentation=blogPresentation(guide.data.body,guide.data.editorial);
  const reading=blogReadingTools(sanitizePublicHtmlContent(presentation.body));
  const labels=blogReadingLabels[lang]!;
  const worksheet=`/api/public/web/guides/${encodeURIComponent(routeKey)}/worksheet.csv?locale=${encodeURIComponent(lang)}`;
  return (
    <><PublicPageHeader title={guide.data.title} parents={[{title:t("nav.blog"),url:localePath("/blog")}, ...(guide.data.categories ?? []).map(category => ({title:category.name,url:category.canonicalPath}))]}/><main className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <Link href={localePath("/blog")} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary">
        <ArrowLeft className="h-4 w-4" />{t("blog.badge")}
      </Link>
      <article className="mt-8">
        <header>
          {guide.data.imageUrl ? <img src={guide.data.imageUrl} alt={guide.data.editorial?.imageAlt || guide.data.title} className="mb-6 w-full rounded-2xl" /> : null}
          {guide.data.authorName ? <p className="text-sm text-muted-foreground">{guide.data.authorName}</p> : null}
          <div className="mt-5 flex flex-wrap items-center gap-5 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-2"><Calendar className="h-4 w-4" />{new Date(guide.data.publishedAt).toLocaleDateString(lang)}</span>
            {guide.data.readTime ? <span className="inline-flex items-center gap-2"><Clock className="h-4 w-4" />{guide.data.readTime} {t("blog.minRead")}</span> : null}
          </div>
          {!guide.data.editorial?.shortAnswer && guide.data.excerpt ? <p className="mt-7 text-xl leading-8 text-muted-foreground">{guide.data.excerpt}</p> : null}
        </header>
        {guide.data.editorial?.shortAnswer ? <p className="mt-7 text-lg leading-8">{guide.data.editorial.shortAnswer}</p> : null}
        {reading.outline.length>=3 ? <nav aria-label={labels.contents} className="guide-contents mt-7 rounded-2xl border bg-secondary/30 p-5"><strong>{labels.contents}</strong><ul className="mt-3 grid gap-2 sm:grid-cols-2">{reading.outline.map(item=><li key={item.id}><a className="text-sm underline-offset-4 hover:text-primary hover:underline" href={'#'+item.id}>{item.title}</a></li>)}</ul></nav> : null}
        {reading.csv ? <a className="mt-5 inline-flex rounded-full border px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-secondary focus-visible:outline focus-visible:outline-2" href={worksheet} download>{labels.download}</a> : null}
        <div
          className="guide-html prose prose-slate mt-10 max-w-none dark:prose-invert"
          dangerouslySetInnerHTML={{ __html: reading.body }}
        />
        {blogPresentation(guide.data.body, guide.data.editorial).faq.length ? <section className="mt-10 space-y-3">{blogPresentation(guide.data.body, guide.data.editorial).faq.map(item => <details key={item.question} className="rounded-xl border p-4"><summary className="cursor-pointer font-semibold">{item.question}</summary><p className="mt-3 whitespace-pre-line leading-7">{item.answer}</p></details>)}</section> : null}
        {blogPresentation(guide.data.body, guide.data.editorial).sourceUrls.length ? <ul className="mt-8 space-y-2">{blogPresentation(guide.data.body, guide.data.editorial).sourceUrls.map(url => <li key={url}><a href={url} rel="noopener noreferrer" className="break-all text-primary underline">{guide.data.editorial?.sourceLabels?.[url]||url}</a></li>)}</ul> : null}
        {guide.data.editorial?.reviewerName ? <p className="mt-6 text-sm text-muted-foreground">{guide.data.editorial.reviewerName}{guide.data.editorial.reviewedOn ? " · " + guide.data.editorial.reviewedOn : ""}</p> : null}
      </article>
      <ContentLinks />
    </main></>
  );
}
