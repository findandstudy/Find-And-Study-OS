import { safeOutboundRequest } from "./safeOutboundRequest";
import { JSDOM } from 'jsdom';
import { createHash } from 'node:crypto';
import { BLOG_NON_CHAPTER, blogPresentation, readBlogEditorial, type BlogEditorial } from "@workspace/api-zod";

export const BLOG_AI_LIMITS = {
  maxSources: 4,
  maxSourceBytes: 1024 * 1024,
  maxSourceText: 32_000,
  maxNotes: 20_000,
  maxInstructions: 4_000,
} as const;

export type BlogAiSource = {
  url: string;
  title: string;
  description: string;
  imageUrl: string | null;
  text: string;
  warning?: string;
  retrievedAt?: string;
  textHash?: string;
};

export type BlogAiDraft = {
  editorial: BlogEditorial;
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
  metaTitle: string;
  metaDescription: string;
  ogTitle: string;
  ogDescription: string;
  twitterTitle: string;
  twitterDescription: string;
  categorySlug: string;
  tagSlugs: string[];
};

function decodeHtml(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 32);
    if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10) || 32);
    return named[lower] ?? " ";
  });
}

function meta(html: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:name|property)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["']${escaped}["'][^>]*>`, "i"),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) return decodeHtml(match[1]).replace(/\s+/g, " ").trim().slice(0, 500);
  }
  return "";
}

function htmlTitle(html: string): string {
  return decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function blogSourceText(html: string, preserveSectionHeadings = false): string {
  const document=new JSDOM(html).window.document;
  const main=document.querySelector('main')??document.querySelector('article')??document.body;
  main.querySelectorAll('nav,header,footer,aside,script,style,noscript,svg,template').forEach(node=>node.remove());
  html=preserveSectionHeadings ? main.innerHTML.replace(/<h[2-6]\b[^>]*>/gi, "\n## ") : main.innerHTML;
  return decodeHtml(html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi, " | ")
    .replace(/<\/(p|div|section|article|li|h[1-6]|caption|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, BLOG_AI_LIMITS.maxSourceText);
}

function safePublicImage(raw: string, baseUrl: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, baseUrl);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

export async function readBlogAiSource(rawUrl: string, options?: { preserveSectionHeadings?: boolean }): Promise<BlogAiSource> {
  const response = await safeOutboundRequest(rawUrl, {
    method: "GET",
    headers: { Accept: "text/html,text/plain;q=0.9" },
    timeoutMs: 8_000,
    maxBytes: BLOG_AI_LIMITS.maxSourceBytes,
    maxRedirects: 2,
    allowedProtocols: ["https:"],
    allowedPorts: [443],
  });
  if (!response.ok) throw new Error(`source_http_${response.status}`);
  const contentType = response.headers["content-type"]?.toLowerCase() ?? "";
  if (!contentType.includes("text/html") && !contentType.includes("text/plain")) throw new Error("source_content_type_not_supported");
  const raw = response.body.toString("utf8");
  const isHtml = contentType.includes("text/html") || /<html[\s>]/i.test(raw);
  const title = isHtml ? meta(raw, "og:title") || htmlTitle(raw) : new URL(response.url).hostname;
  const description = isHtml ? meta(raw, "og:description") || meta(raw, "description") : "";
  const text=isHtml ? blogSourceText(raw, options?.preserveSectionHeadings) : raw.trim().slice(0, BLOG_AI_LIMITS.maxSourceText);
  return {
    url: response.url,
    title,
    description,
    imageUrl: isHtml ? safePublicImage(meta(raw, "og:image"), response.url) : null,
    text,
    retrievedAt:new Date().toISOString(),
    textHash:createHash('sha256').update(text).digest('hex'),
  };
}
export async function readBlogAiSources(urls: string[]): Promise<BlogAiSource[]> {
  const unique = [...new Set(urls.map(value => value.trim()).filter(Boolean))].slice(0, BLOG_AI_LIMITS.maxSources);
  return Promise.all(unique.map(async url => {
    try { return await readBlogAiSource(url, { preserveSectionHeadings: true }); }
    catch (error) {
      return { url, title: "", description: "", imageUrl: null, text: "", warning: error instanceof Error ? error.message : "source_unavailable" };
    }
  }));
}

function cleanString(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function safeBlogSlug(value: unknown, fallback: string): string {
  const supplied = cleanString(value, 160).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const fromFallback = fallback.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (supplied || fromFallback || "generated-article").slice(0, 120).replace(/-+$/g, "");
}

/** Model-generated internal anchors are references, never URL authority. */
export function bindBlogInternalLinks(body:string,allowedPaths:readonly string[]):string{
  const document=new JSDOM(body).window.document;
  const allowed=new Set(allowedPaths);
  const linked=new Set<string>();
  for(const anchor of document.querySelectorAll('a[href]')){
    const href=anchor.getAttribute('href')??'';
    let internal=href.startsWith('/');
    try{const url=new URL(href);if(['findandstudy.com','www.findandstudy.com','staging.findandstudy.com'].includes(url.hostname)){internal=true;if(!url.search&&!url.hash)anchor.setAttribute('href',url.pathname);}}catch{/* Relative links are checked below. */}
    if(internal){const path=anchor.getAttribute('href')??'';if(!allowed.has(path)||linked.has(path))anchor.replaceWith(...anchor.childNodes);else linked.add(path);}
  }
  return document.body.innerHTML;
}

/** Source identity comes from the successful fetch, never a URL invented by a model. */
export function bindBlogEvidenceLinks(body:string,sources:readonly string[]):string{
  const document=new JSDOM(body).window.document;
  const allowed=new Set(sources);
  for(const anchor of document.querySelectorAll('a[href]')){
    const href=anchor.getAttribute('href')??'';
    if(href.startsWith('/')&&!href.startsWith('//'))continue;
    if(!allowed.has(href))anchor.replaceWith(...anchor.childNodes);
  }
  return document.body.innerHTML;
}

export function blogLinkedReferences(body:string,candidates:readonly import('@workspace/api-zod').ContentLink[]):import('@workspace/api-zod').ContentReference[]{
  const document=new JSDOM(body).window.document;
  const paths=new Set([...document.querySelectorAll('a[href]')].map(anchor=>anchor.getAttribute('href')));
  return candidates.filter(candidate=>paths.has(candidate.canonicalPath)).map(({kind,id})=>({kind,id})).slice(0,8);
}

export function blogLinkBindings(body:string,candidates:readonly import('@workspace/api-zod').ContentLink[]){
  const refs=blogLinkedReferences(body,candidates);
  return refs.flatMap(ref=>{const target=candidates.find(item=>item.kind===ref.kind&&item.id===ref.id);return target?[{...ref,path:target.canonicalPath}]:[];});
}

/** Resolve persisted URL bindings against today's published, same-language nodes.
 * Unpublished targets become plain text. Legacy ID-bearing URLs also survive slug changes. */
export function resolveBlogBodyLinks(body:string,bindings:NonNullable<import('@workspace/api-zod').BlogEditorial['linkBindings']>,candidates:readonly import('@workspace/api-zod').ContentNode[],locale:string):string{
  const document=new JSDOM(body).window.document;
  const segments:Record<string,string>={guides:'article',countries:'destination',destinations:'destination',cities:'city',universities:'university',programs:'program'};
  for(const anchor of document.querySelectorAll('a[href]')){
    const raw=anchor.getAttribute('href')??'';
    let path=raw;
    try{const url=new URL(raw);if(!['findandstudy.com','www.findandstudy.com','staging.findandstudy.com'].includes(url.hostname))continue;path=url.pathname;}catch{/* Relative path. */}
    const match=path.match(/^\/[a-z]{2,3}\/(guides|countries|destinations|cities|universities|programs)\/([a-z0-9-]+)$/);
    if(!match)continue;
    const bound=bindings.find(item=>item.path===path);
    const legacyId=Number(match[2]!.match(/-(\d+)$/)?.[1]);
    const target=candidates.find(item=>item.locale===locale&&(bound?item.kind===bound.kind&&item.id===bound.id:legacyId?item.kind===segments[match[1]!]&&item.id===legacyId:item.canonicalPath===path.replace(/^\/[a-z]{2,3}\//,`/${locale}/`)));
    if(target)anchor.setAttribute('href',target.canonicalPath);else anchor.replaceWith(...anchor.childNodes);
  }
  return document.body.innerHTML;
}

export function parseBlogAiDraft(raw: string, allowedCategories: string[], allowedTags: string[]): BlogAiDraft {
  const withoutFence = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  let value: Record<string, unknown>;
  try { value = JSON.parse(withoutFence) as Record<string, unknown>; }
  catch { throw new Error("AI_BLOG_RESPONSE_INVALID_JSON"); }
  const title = cleanString(value.title, 180);
  const bodyHtml = cleanString(value.bodyHtml, 80_000);
  if (title.length < 4 || bodyHtml.length < 300) throw new Error("AI_BLOG_RESPONSE_INCOMPLETE");
  if (/<\s*(script|style|iframe|form|object|embed|link|meta)\b/i.test(bodyHtml) || /\son[a-z]+\s*=/i.test(bodyHtml)) {
    throw new Error("AI_BLOG_RESPONSE_UNSAFE_HTML");
  }
  const categorySlug = cleanString(value.categorySlug, 120);
  const tagSlugs = Array.isArray(value.tagSlugs)
    ? [...new Set(value.tagSlugs.map(item => cleanString(item, 120)).filter(item => allowedTags.includes(item)))].slice(0, 8)
    : [];
  const excerpt = cleanString(value.excerpt, 320);
  const metaTitle = cleanString(value.metaTitle, 60) || title.slice(0, 60);
  const metaDescription = cleanString(value.metaDescription, 160) || excerpt.slice(0, 160);
  const editorial = readBlogEditorial(value.editorial);
  const { window } = new JSDOM(blogPresentation(bodyHtml).body);
  const label = (text: string) => text.trim().replace(/\s+/g, " ").normalize("NFKC").toLowerCase();
  const reviewer = label(editorial?.reviewerName ?? "");
  for (const heading of window.document.body.querySelectorAll("h2, h3")) {
    const attribution = (reviewer && label(heading.textContent ?? "") === reviewer) || heading.closest("blockquote, cite");
    if (!attribution && (heading.tagName !== "H2" || !heading.closest(BLOG_NON_CHAPTER))) continue;
    const replacement = window.document.createElement(attribution ? "p" : "h3");
    for (const attribute of heading.attributes) replacement.setAttribute(attribute.name, attribute.value);
    replacement.append(...heading.childNodes);
    heading.replaceWith(replacement);
  }
  const body = window.document.body.innerHTML;
  window.close();
  return {
    editorial,
    title,
    slug: safeBlogSlug(value.slug, title),
    excerpt,
    bodyHtml: body,
    metaTitle,
    metaDescription,
    ogTitle: cleanString(value.ogTitle, 180) || metaTitle,
    ogDescription: cleanString(value.ogDescription, 300) || metaDescription,
    twitterTitle: cleanString(value.twitterTitle, 180) || metaTitle,
    twitterDescription: cleanString(value.twitterDescription, 300) || metaDescription,
    categorySlug: allowedCategories.includes(categorySlug) ? categorySlug : "",
    tagSlugs,
  };
}
