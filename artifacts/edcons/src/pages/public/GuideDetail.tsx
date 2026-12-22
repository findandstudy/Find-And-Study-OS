import { ContentLinks } from "@/components/public/ContentLinks";
import { blogPresentation, blogReadingTools, blogReadingLabels } from "@workspace/api-zod";
import { blogArticleStructuredData, type BlogEditorial } from "@workspace/api-zod";
import { PublicPageHeader } from "./PublicPageHeader";
import { useEffect, useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { ArrowLeft, ArrowUpRight, BookOpen, Download } from "lucide-react";
import { Link } from "wouter";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { SITE_NAME, SITE_URL, useJsonLd } from "@/hooks/use-json-ld";
import { useSeo } from "@/hooks/use-seo";
import type { Language } from "@/lib/i18n";
import { sanitizePublicHtmlContent } from "@/lib/publicHtmlSanitizer";
import { articleChapterOutline } from "@/lib/website/importedPublicPage";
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

type GuideArticleData = Pick<GuideResponse["data"], "title" | "body" | "excerpt" | "editorial" | "categories" | "authorName" | "imageUrl" | "readTime"> & {
  imageAlt?: string;
  publishedAt?: string;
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


  const worksheet="/api/public/web/guides/"+encodeURIComponent(routeKey)+"/worksheet.csv?locale="+encodeURIComponent(lang);
  return <GuideArticle article={{ ...guide.data, imageUrl: guide.data.imageUrl || guide.meta.ogImageUrl }}
    worksheetHref={worksheet} />;
}

export function GuideArticle({ article, worksheetHref, archive }: {
  article: GuideArticleData;
  worksheetHref?: string;
  archive?: { path: string; action?: { href: string; label: string }; directory?: string };
}) {
  const { t, lang, localePath } = useI18n();
  const blogLabel = t("blog.badge") === "blog.badge" ? "Blog" : t("blog.badge");
  const directory = archive?.directory ?? localePath("/blog");
  const presentation = blogPresentation(article.body, article.editorial);
  const reading = blogReadingTools(sanitizePublicHtmlContent(presentation.body), Boolean(archive));
  const outline = articleChapterOutline(new DOMParser().parseFromString(reading.body, "text/html"), archive?.path,
    [article.authorName ?? "", article.editorial?.reviewerName ?? ""]);
  const labels = blogReadingLabels[lang] ?? blogReadingLabels.en!;
  const hasDetails = article.authorName || article.publishedAt || article.readTime;
  const hasIntroduction = Boolean(hasDetails || article.editorial?.shortAnswer || article.excerpt);
  const csvHref = reading.csv && (worksheetHref ?? (archive ? `data:text/csv;charset=utf-8,${encodeURIComponent(reading.csv)}` : undefined));
  const cover = article.imageUrl ? <figure className="inner-guide-cover">
    <img src={article.imageUrl} alt={article.imageAlt || article.editorial?.imageAlt || article.title} width={1200} height={675} fetchPriority="high" />
  </figure> : null;
  const introduction = <>
    {hasDetails ? <div className="guide-story-meta">
      {article.authorName ? <span>{article.authorName}</span> : null}
      {article.publishedAt ? <time dateTime={article.publishedAt}>{new Date(article.publishedAt).toLocaleDateString(lang)}</time> : null}
      {article.readTime ? <span>{article.readTime} {t("blog.minRead")}</span> : null}
    </div> : null}
    {article.editorial?.shortAnswer || article.excerpt ? <p className="guide-story-deck">{article.editorial?.shortAnswer || article.excerpt}</p> : null}
  </>;
  const chapterLinks = <ul>{outline.map(item => <li key={item.id}>
    <a href={`#${item.id}`}>{item.title}</a>
  </li>)}</ul>;
  return (
    <main className={archive ? "inner-guide-page" : "inner-guide-page guide-story"}>
      <PublicPageHeader title={article.title} parents={[{ title: blogLabel, url: directory },
        ...(article.categories ?? []).map(item => ({ title: item.name, url: item.canonicalPath }))]} />
      <div className="inner-guide-stage">
        {archive ? cover : (hasIntroduction || cover) ?
          <div className={cover && hasIntroduction ? "guide-story-overview guide-story-overview--media" : "guide-story-overview"}>
            {hasIntroduction ? <div>{introduction}</div> : null}
            {cover}
          </div> : null}
        <div className={!archive && outline.length ? "guide-story-layout" : undefined}>
          {!archive && outline.length ? <nav aria-label={labels.contents} className="guide-contents guide-story-rail">
            <strong>{labels.contents}</strong>{chapterLinks}
          </nav> : null}
        <article className="inner-guide-article">
          {archive ? introduction : null}
          {outline.length ? <details className={archive ? "guide-contents guide-story-index guide-story-index--archive" : "guide-contents guide-story-index"}>
            <summary>{labels.contents}</summary>{chapterLinks}
          </details> : null}
          {csvHref ? <a className="guide-story-worksheet" href={csvHref} download={archive ? "guide-worksheet.csv" : true}><Download size={17} aria-hidden="true" />{labels.download}</a> : null}
          <div className="guide-html prose prose-slate max-w-none dark:prose-invert" dangerouslySetInnerHTML={{ __html: reading.body }} />
          {presentation.faq.length ? <section className="mt-8 space-y-3">{presentation.faq.map(item => <details key={item.question} className="rounded-xl border p-4"><summary className="cursor-pointer font-semibold">{item.question}</summary><p className="mt-3 whitespace-pre-line leading-7">{item.answer}</p></details>)}</section> : null}
          {presentation.sourceUrls.length ? <ul className="guide-story-sources">{presentation.sourceUrls.map(url => <li key={url}><a href={url} rel="noopener noreferrer">{article.editorial?.sourceLabels?.[url] || url}</a></li>)}</ul> : null}
          {article.editorial?.reviewerName ? <p className="mt-6 text-sm text-muted-foreground">{article.editorial.reviewerName}{article.editorial.reviewedOn ? " · " + article.editorial.reviewedOn : ""}</p> : null}
          {archive?.action ? <Button asChild className="mt-8 rounded-full"><a href={archive.action.href}>{archive.action.label}<ArrowUpRight aria-hidden="true" /></a></Button> : null}
        </article>
        </div>
        {archive ? <a href={directory} className="inner-guide-back"><ArrowLeft aria-hidden="true" />{blogLabel}</a> : <>
          <ContentLinks />
          <Link href={directory} className="inner-guide-back"><ArrowLeft aria-hidden="true" />{blogLabel}</Link>
        </>}
      </div>
    </main>
  );
}
