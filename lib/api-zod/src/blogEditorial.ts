import { z } from "zod/v4";
import { contentReferenceSchema } from "./contentNetwork";

export type BlogCategoryNode = { id: number; parentId?: number | null; name: string; slug: string };

export function blogCategoryTrail<T extends BlogCategoryNode>(categories: readonly T[], id: number | null | undefined): T[] {
  const byId = new Map(categories.map(category => [category.id, category]));
  const trail: T[] = [];
  const visited = new Set<number>();
  let current = id ? byId.get(id) : undefined;
  while (current) {
    if (visited.has(current.id)) return [];
    visited.add(current.id);
    trail.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return trail;
}

export function blogCategoryPath(categories: readonly BlogCategoryNode[], id: number): string {
  return blogCategoryTrail(categories, id).map(category => category.name).join(" / ");
}

export const blogEditorialSchema = z.object({
  relatedEntities: z.array(contentReferenceSchema).max(8).optional(),
  linkBindings: z.array(contentReferenceSchema.extend({path:z.string().max(2048).regex(/^\/[a-z]{2,3}\/(?:guides|countries|destinations|cities|universities|programs)\/[a-z0-9-]+$/)})).max(16).optional(),
  excludedEntities: z.array(contentReferenceSchema).max(30).optional(),
  automaticLinks: z.boolean().optional(),
  authorType: z.enum(["Organization", "Person"]).optional(),
  authorName: z.string().trim().max(150).optional(),
  authorUrl: z.url({protocol:/^https$/}).max(2048).optional(),
  sourceLabels: z.record(z.string(), z.string().trim().max(300)).refine(value=>Object.keys(value).length<=20).optional(),
  sourceEvidence: z.array(z.object({url:z.url({protocol:/^https$/}).max(2048),retrievedAt:z.iso.datetime(),textHash:z.string().regex(/^[a-f0-9]{64}$/)})).max(4).optional(),
  translationSourceHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  focusKeyword: z.string().trim().max(150).optional(),
  relatedKeywords: z.string().trim().max(1000).optional(),
  shortAnswer: z.string().trim().max(2000).optional(),
  articleType: z.enum(["Article", "BlogPosting"]).optional(),
  imageAlt: z.string().trim().max(300).optional(),
  reviewerName: z.string().trim().max(150).optional(),
  reviewedOn: z.iso.date().optional(),
  sourceUrls: z.array(z.url({ protocol: /^https$/ }).max(2048)).max(20).optional(),
  faq: z.array(z.object({
    question: z.string().trim().min(1).max(300),
    answer: z.string().trim().min(1).max(2000),
  })).max(12).optional(),
});
export type BlogEditorial = z.infer<typeof blogEditorialSchema>;

// Unknown legacy SEO fields remain on the original content object. Only this
// bounded projection is used for public editorial additions.
export function readBlogEditorial(value: unknown): BlogEditorial {
  const result = blogEditorialSchema.safeParse(value);
  return result.success ? result.data : {};
}

/** Share stable identities across translations, never untranslated prose/FAQ or review claims. */
export function readLocalizedBlogEditorial(source:unknown,localized:unknown):BlogEditorial{
  const base=readBlogEditorial(source),local=readBlogEditorial(localized);
  const {relatedEntities,excludedEntities,automaticLinks,linkBindings,authorType,authorName,authorUrl}=base;
  return {...{relatedEntities,excludedEntities,automaticLinks,linkBindings,authorType,authorName,authorUrl},...local};
}

export function blogArticleStructuredData(input: {
  siteUrl: string; canonicalPath: string; locale: string; title: string; description: string;
  publishedAt?: string; updatedAt?: string; imageUrl?: string | null; authorName?: string | null;
  categories?: Array<{ name: string; canonicalPath: string }>; editorial?: BlogEditorial;
}) {
  const url = input.siteUrl + input.canonicalPath;
  const editorial = input.editorial ?? {};
  const trail = [
    { name: "Blog", canonicalPath: `/${input.locale}/blog` },
    ...(input.categories ?? []),
    { name: input.title, canonicalPath: input.canonicalPath },
  ];
  return {
    "@context": "https://schema.org",
    "@graph": [{
      "@type": editorial.articleType ?? "Article", "@id": url + "#article",
      headline: input.title, description: input.description, url,
      mainEntityOfPage: { "@id": url + "#webpage" },
      ...(editorial.shortAnswer ? {abstract:editorial.shortAnswer} : {}),
      datePublished: input.publishedAt, dateModified: input.updatedAt, inLanguage: input.locale,
      ...(input.imageUrl ? { image: [input.imageUrl.startsWith("/") ? input.siteUrl + input.imageUrl : input.imageUrl] } : {}),
      author: { "@type": editorial.authorType ?? "Organization", name: editorial.authorName || (editorial.authorType === "Person" ? input.authorName : "Find And Study") || "Find And Study", ...(editorial.authorUrl || editorial.authorType !== 'Person' ? {url:editorial.authorUrl||input.siteUrl}: {}) },
      ...(editorial.focusKeyword || editorial.relatedKeywords
        ? { keywords: [editorial.focusKeyword, editorial.relatedKeywords].filter(Boolean).join(", ") } : {}),
      ...(input.categories?.length ? { articleSection: input.categories.map(category => category.name) } : {}),
      ...(editorial.sourceUrls?.length ? { citation: editorial.sourceUrls } : {}),
      publisher: { "@type": "Organization", name: "Find And Study", url: input.siteUrl },
    }, {
      "@type": "WebPage", "@id": url + "#webpage", url, name: input.title,
      breadcrumb: { "@id": url + "#breadcrumb" },
    }, {
      "@type": "BreadcrumbList", "@id": url + "#breadcrumb",
      itemListElement: trail.map((item, index) => ({
        "@type": "ListItem", position: index + 1, name: item.name, item: input.siteUrl + item.canonicalPath,
      })),
    }],
  };
}

// Shared by server HTML, client rendering and listing/detail read-time projections.
export function blogPresentation(html: string, editorial: BlogEditorial = {}) {
  const body = html.replace(/^(\s*(?:<article\b[^>]*>\s*)?)(?:<p\b[^>]*>\s*(?:<strong\b[^>]*>)?\s*(?:Draft planning guide|Draft article|AI-generated draft|Draft)\s*(?:<\/strong>)?\s*<\/p>)\s*/i, "$1");
  const plain = (value: string) => value.replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|amp|quot|apos|#\d+);/gi, " ").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const bodyText = plain(body);
  const faq = (editorial.faq ?? []).filter(item => !(bodyText.includes(plain(item.question)) && bodyText.includes(plain(item.answer))));
  const referenceLists = [...body.matchAll(/<(?:ul|ol)\b[^>]*>[\s\S]*?<\/(?:ul|ol)>/gi)].map(match => match[0]).join(" ");
  const linked = new Set([...referenceLists.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]!.replace(/&amp;/g, "&")));
  const sourceUrls = [...new Set(editorial.sourceUrls ?? [])].filter(url => !linked.has(url));
  const visibleText = [bodyText, plain(editorial.shortAnswer ?? ""), ...faq.map(item => plain(item.question + " " + item.answer))].join(" ");
  return { body, faq, sourceUrls, readTime: Math.max(1, Math.ceil(visibleText.split(/\s+/).filter(Boolean).length / 200)) };
}
