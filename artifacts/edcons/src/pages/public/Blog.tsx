import { blogCategoryPath, type BlogCategoryNode } from "@workspace/api-zod";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Link } from "wouter";
import { ArrowRight, BookOpen, Calendar, Clock, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/hooks/use-i18n";
import { useJsonLd, SITE_NAME, SITE_URL } from "@/hooks/use-json-ld";
import { useSeo } from "@/hooks/use-seo";
import type { ImportedBlogIndex } from "@/lib/website/importedPublicPage";
import { ManagedPublicPage } from "./ManagedPublicPage";
import { useTemplatePage, useTemplatePageSeo } from "./useTemplatePage";

type Guide = {
  readTime?: number;
  id: number;
  title: string;
  category?: string | null;
  excerpt?: string | null;
  summary?: string | null;
  featuredImageUrl?: string | null;
  publishedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  canonicalPath: string;
};

export default function Blog() {
  return <BlogDirectory />;
}

export function BlogDirectory({ archive }: { archive?: ImportedBlogIndex & { heading: string } }) {
  const { t, lang } = useI18n();
  const copy = (key: string, fallback: string) => {
    const translated = t(key);
    return translated === key ? fallback : translated;
  };
  const page = useTemplatePage("blog", lang);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(() => archive ? "All" : new URLSearchParams(window.location.search).get("category") || "All");
  const { data: postsResponse, isLoading } = useQuery<{ data?: Guide[] }>({
    queryKey: ["public-web-guides", lang, category],
    queryFn: () => customFetch(`/api/public/web/guides?locale=${encodeURIComponent(lang)}&limit=24${category === "All" ? "" : "&category=" + encodeURIComponent(category)}`, { cache: "no-store" }),
    enabled: !archive,
  });
  const posts: Guide[] = archive ? archive.posts.map((post, index) => ({
    id: index, title: post.title, excerpt: post.excerpt, featuredImageUrl: post.image, canonicalPath: post.path,
  })) : Array.isArray(postsResponse?.data) ? postsResponse.data : [];
  const { data: categoryRows = [] } = useQuery<BlogCategoryNode[]>({
    queryKey: ["public-blog-categories"], queryFn: () => customFetch("/api/public/web/blog-categories"),
    enabled: !archive,
  });
  const categories = [["All", copy("blog.all", "All")], ...categoryRows.map(item => [item.slug, blogCategoryPath(categoryRows, item.id)])];
  const filtered = posts.filter(post => !search || post.title.toLowerCase().includes(search.toLowerCase()));

  useSeo({ title: page?.meta.title || t("seo.blogTitle"), description: page?.meta.description || t("seo.blogDesc"), lang,
    noindex: page ? !page.meta.indexable : false, alternates: page?.meta.alternatePaths, enabled: !archive });
  useTemplatePageSeo(archive ? null : page);
  useJsonLd({
    "@context": "https://schema.org",
    "@type": "Blog",
    "@id": `${SITE_URL}/${lang}/blog#blog`,
    name: `${SITE_NAME} Blog`,
    url: `${SITE_URL}/${lang}/blog`,
    description: "International education guides, application advice, scholarship information, and student stories.",
  }, !archive);

  const ArticleLink = archive ? "a" : Link;

  const liveBlog = <section id="articles" className="inner-blog-directory scroll-mt-28 py-14">
    <div className="inner-blog-layout mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
      <div className="inner-blog-results">
        {archive?.intro?.length ? (
          <div className="mb-8 space-y-3 text-base leading-relaxed text-foreground">
            {archive.intro.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
          </div>
        ) : null}
        {isLoading ? <div className="inner-blog-grid grid gap-8 md:grid-cols-2">{Array.from({ length: 6 }, (_, index) => <div key={index} className="h-80 animate-pulse rounded-3xl bg-secondary" />)}</div>
          : filtered.length === 0 ? <div className="py-24 text-center"><BookOpen className="mx-auto mb-4 h-16 w-16 text-muted-foreground/30" /><h2 className="text-xl font-bold">{copy("blog.noArticles", "No articles found")}</h2><p className="mt-2 text-muted-foreground">{copy("blog.tryAdjusting", "Try adjusting your search or filters")}</p></div>
          : <div className="inner-blog-grid grid gap-8 md:grid-cols-2">{filtered.map(post => <article key={post.id} className="inner-blog-card group flex flex-col overflow-hidden rounded-[1.75rem] border border-border/50 bg-card shadow-lg shadow-slate-950/5 transition duration-300 hover:-translate-y-1 hover:shadow-xl">
            <div className="inner-blog-card-media relative h-48 overflow-hidden bg-gradient-to-br from-accent/20 via-primary/10 to-accent/5">
              {post.featuredImageUrl ? <img src={post.featuredImageUrl} alt="" className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-105" loading="lazy" /> : <BookOpen className="absolute inset-0 m-auto h-16 w-16 text-accent/30" />}
              {post.category ? <Badge className="absolute start-4 top-4 bg-accent text-white">{post.category}</Badge> : null}
            </div>
            <div className="inner-blog-card-copy flex flex-1 flex-col p-6">
              {!archive || post.publishedAt || post.readTime ? <div className="mb-3 flex flex-wrap gap-4 text-xs text-muted-foreground">
                {post.publishedAt ? <span className="flex items-center gap-1"><Calendar className="h-3 w-3" />{new Date(post.publishedAt).toLocaleDateString(lang, { month: "short", day: "numeric", year: "numeric" })}</span> : null}
                {!archive || post.readTime ? <span className="flex items-center gap-1"><Clock className="h-3 w-3" />{post.readTime ?? "—"} {t("blog.minRead")}</span> : null}
              </div> : null}
              <h2 className="font-display text-xl font-bold leading-snug transition-colors group-hover:text-primary"><ArticleLink href={post.canonicalPath}>{post.title}</ArticleLink></h2>
              {post.excerpt ? <p className="mt-3 line-clamp-3 text-sm text-muted-foreground">{post.excerpt}</p> : null}
              <ArticleLink href={post.canonicalPath} aria-label={`${t("blog.readMore")} — ${post.title}`} className="inner-blog-read-more mt-auto inline-flex items-center gap-2 pt-6 text-sm font-semibold text-primary">{t("blog.readMore")} <ArrowRight className="h-4 w-4" /></ArticleLink>
            </div>
          </article>)}</div>}
        {archive?.pages.length ? <nav aria-label={copy("common.pagination", "Pagination")} className="mt-8 flex flex-wrap gap-3">
          {archive.pages.map(link => <a key={link.path} className="rounded-full border px-4 py-2 text-sm font-semibold hover:bg-secondary" href={link.path}>{link.title}</a>)}
        </nav> : null}
      </div>
      <aside className="inner-blog-sidebar" aria-label={copy("blog.filterByCategory", "Filter by category")}>
        <div className="inner-blog-search rounded-[1.5rem] border bg-card/90 p-3 shadow-lg shadow-slate-950/5">
          <div className="relative"><Search className="absolute start-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input id="blog-search" value={search} onChange={event => setSearch(event.target.value)} placeholder={copy("blog.searchPlaceholder", "Search articles...")} aria-label={copy("blog.searchPlaceholder", "Search articles...")} className="h-12 rounded-xl border-0 ps-12 shadow-none" /></div>
        </div>
        {!archive ? <div className="inner-blog-categories" role="group" aria-label={copy("blog.filterByCategory", "Filter by category")}>
          <h2>{copy("blog.filterByCategory", "Filter by category")}</h2>
          {categories.map(([key, label]) => <button key={key} type="button" onClick={() => { setCategory(key); const next = new URL(window.location.href); key === "All" ? next.searchParams.delete("category") : next.searchParams.set("category", key); window.history.replaceState({}, "", next); }} aria-pressed={category === key}>{label}<span aria-hidden="true">›</span></button>)}
        </div> : null}
      </aside>
    </div>
  </section>;

  return <ManagedPublicPage template="blog" lang={lang} page={page} slotBlockType="carousel_box" slotContent={liveBlog} titleOverride={archive?.heading} />;
}
