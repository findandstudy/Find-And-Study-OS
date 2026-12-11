/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

export const WEBSITE_SOURCE_BLOCK = "source_article";

export const WEBSITE_SOURCE_TEMPLATES = [
  { id: "source-guide", en: "Guide", tr: "Rehber", schema: "Article" },
  { id: "source-article", en: "Blog article", tr: "Blog makalesi", schema: "BlogPosting" },
  { id: "source-service", en: "Service page", tr: "Hizmet sayfası", schema: "Service" },
  { id: "source-programs", en: "Programme catalogue", tr: "Program kataloğu", catalogue: "programs" },
  { id: "source-universities", en: "University catalogue", tr: "Üniversite kataloğu", catalogue: "universities" },
  { id: "source-destinations", en: "Country catalogue", tr: "Ülke kataloğu", catalogue: "destinations" },
  { id: "source-cities", en: "City catalogue", tr: "Şehir kataloğu", catalogue: "cities" },
] as const;

export function findWebsiteSourceTemplate(value: unknown) {
  return WEBSITE_SOURCE_TEMPLATES.find(template => template.id === value);
}

export const WEBSITE_SOURCE_TEXT_LIMIT = 12_000;
export const WEBSITE_SOURCE_URL_LIMIT = 1_000;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, limit: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim().slice(0, limit) : "";
}

const entities: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};

export function escapeSourcePageText(value: string): string {
  return value.replace(/[&<>"']/g, character => entities[character]);
}

export function renderWebsiteSourceHeading(value: unknown): string {
  const content = record(value);
  const title = text(content.title, 500);
  const subtitle = text(content.subtitle, 600);
  return '<section class="public-page-header"><h1>' + escapeSourcePageText(title) + '</h1>'
    + (subtitle ? '<p class="website-source-subtitle">' + escapeSourcePageText(subtitle) + '</p>' : '') + '</section>';
}

export function websiteSourceUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > WEBSITE_SOURCE_URL_LIMIT || /[\u0000-\u001f\u007f\\]/u.test(value)) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || [...url.searchParams.keys()].some(key => /(?:^|[_-])(?:token|signature|secret|password|api[_-]?key|sig)(?:$|[_-])/iu.test(key))) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function sourceAccessDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : "";
}

function readWebsiteSourceContent(value: unknown) {
  const content = record(value);
  const sources = Array.isArray(content.sources) ? content.sources.slice(0, 4).flatMap(item => {
    const source = record(item);
    const url = websiteSourceUrl(source.url);
    if (!url) return [];
    return [{ url, title: text(source.title, 180) || new URL(url).hostname, accessedOn: sourceAccessDate(source.accessedOn) }];
  }) : [];
  const sections = Array.isArray(content.sections) ? content.sections.slice(0, 12).flatMap(item => {
    const section = record(item);
    const body = text(section.body, 1_800);
    return body ? [{ heading: text(section.heading, 180), body }] : [];
  }) : [];
  return {
    title: text(content.title, 160), answer: text(content.answer, 600),
    sourcesTitle: text(content.sourcesTitle, 100), accessedLabel: text(content.accessedLabel, 100),
    sources, sections,
  };
}

/** Render the same escaped answer, body and citations in preview, first HTML and React. */
export function renderWebsiteSourceContent(value: unknown): string {
  const { title, answer, sourcesTitle, accessedLabel, sources, sections } = readWebsiteSourceContent(value);
  const escape = escapeSourcePageText;
  if (!answer && sources.length === 0 && sections.length === 0) return "";
  const answerMarkup = answer || sources.length ? [
    '<section class="imported-evidence" data-website-source-evidence>',
    title && answer ? "<h2>" + escape(title) + "</h2>" : "",
    answer ? "<p>" + escape(answer) + "</p>" : "",
    sources.length && sourcesTitle
      ? (answer ? "<h3>" + escape(sourcesTitle) + "</h3>" : "<h2>" + escape(sourcesTitle) + "</h2>") : "",
    sources.length ? "<ul>" + sources.map(source => {
      const date = source.accessedOn;
      return '<li><a href="' + escape(source.url) + '">' + escape(source.title) + "</a>"
        + (date ? '<span class="imported-evidence-meta"> · ' + escape(accessedLabel)
          + ' <time datetime="' + date + '">' + date + "</time></span>" : "") + "</li>";
    }).join("") + "</ul>" : "",
    "</section>",
  ].join("") : "";
  const body = sections.map(section => (section.heading ? "<h2>" + escape(section.heading) + "</h2>" : "")
    + "<p>" + escape(section.body) + "</p>").join("");
  return '<div class="mx-auto max-w-4xl px-4 py-8">' + answerMarkup
    + (body ? '<article class="prose prose-slate max-w-none dark:prose-invert">' + body + "</article>" : "") + "</div>";
}

export function websiteSourceSchema(input: {
  template: unknown;
  canonicalUrl: string;
  title: string;
  description: string;
  publisher: { name: string; url: string };
  publishedAt?: string;
  locale: string;
  blocks: ReadonlyArray<{ blockType: string; content: unknown; isVisible?: boolean }>;
}) {
  const template = findWebsiteSourceTemplate(input.template);
  if (!template) return null;
  const evidence = input.blocks.find(block => block.blockType === WEBSITE_SOURCE_BLOCK && block.isVisible !== false);
  const { answer, sources } = readWebsiteSourceContent(evidence?.content);
  const citation = [...new Set(sources.map(source => source.url))];
  const pageId = input.canonicalUrl + "#webpage";
  if ("catalogue" in template) return { pageType: "CollectionPage", pageId, citation, mainEntity: null };
  const organisation = {
    "@type": "EducationalOrganization", "@id": input.publisher.url + "/#organization",
    name: input.publisher.name, url: input.publisher.url,
  };
  const isService = template.schema === "Service";
  const mainEntity = {
    "@type": template.schema,
    "@id": input.canonicalUrl + (isService ? "#service" : "#article"),
    url: input.canonicalUrl,
    description: answer || input.description,
    ...(isService ? { name: input.title, provider: organisation } : {
      headline: input.title, inLanguage: input.locale, publisher: organisation,
      mainEntityOfPage: { "@id": pageId },
      ...(input.publishedAt ? { datePublished: input.publishedAt } : {}),
      ...(citation.length ? { citation } : {}),
    }),
  };
  return { pageType: "WebPage", pageId, citation, mainEntity };
}

export function websiteSiteSchemaNodes(siteUrl: string, organization: Record<string, unknown>) {
  const { "@context": _context, ...organizationNode } = organization;
  return [organizationNode, {
    "@type": "WebSite", "@id": siteUrl + "/#website",
    name: organizationNode.name, url: siteUrl, publisher: { "@id": organizationNode["@id"] },
  }];
}

export function websiteBreadcrumbNode(pageUrl: string, trail: ReadonlyArray<{ name: string; url: string }>) {
  return {
    "@type": "BreadcrumbList", "@id": pageUrl + "#breadcrumb",
    itemListElement: trail.map((item, index) => ({
      "@type": "ListItem", position: index + 1, name: item.name, item: item.url,
    })),
  };
}

export function websiteFaqNode(pageUrl: string, items: ReadonlyArray<{ question: string; answer: string }>) {
  const questions = items.filter(item => item.question.trim() && item.answer.trim()).slice(0, 12);
  return questions.length ? {
    "@type": "FAQPage", "@id": pageUrl + "#faq",
    mainEntity: questions.map(item => ({
      "@type": "Question", name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  } : null;
}

export function websitePageStructuredData(input: Parameters<typeof websiteSourceSchema>[0] & {
  pageType?: string;
  organization: Record<string, unknown>;
}) {
  const { canonicalUrl, title, description, locale, publisher, publishedAt, organization } = input;
  const source = websiteSourceSchema(input);
  const blocks = input.blocks.filter(block => block.isVisible !== false);
  const homeUrl = publisher.url + "/" + locale;
  const breadcrumb = canonicalUrl === homeUrl ? null : websiteBreadcrumbNode(canonicalUrl, [
    { name: publisher.name, url: homeUrl }, { name: title, url: canonicalUrl },
  ]);
  const lists = blocks.flatMap(block => {
    const content = record(block.content);
    if (block.blockType !== "catalog_grid" || !Array.isArray(content.items)) return [];
    const items = content.items.slice(0, 12).flatMap(value => {
      const item = record(value);
      const name = text(item.title, 500);
      const path = typeof item.canonicalPath === "string" ? item.canonicalPath : "";
      return name && /^\/(?!\/)[^\\\s?#]+$/u.test(path) ? [{ url: publisher.url + path, name }] : [];
    });
    if (!items.length) return [];
    return [{
      "@type": "ItemList", name: text(content.title, 500) || title, numberOfItems: items.length,
      itemListElement: items.map((item, index) => ({ "@type": "ListItem", position: index + 1, ...item })),
    }];
  });
  const faq = websiteFaqNode(canonicalUrl, blocks.flatMap(block => {
    const content = record(block.content);
    if (block.blockType !== "faq" || !Array.isArray(content.items)) return [];
    return content.items.slice(0, 50).map(value => {
      const item = record(value);
      return { question: text(item.question, 500), answer: text(item.answer, 4_000) };
    });
  }));
  const webPage = {
    "@type": source?.pageType ?? input.pageType ?? "WebPage", "@id": canonicalUrl + "#webpage",
    name: title, description, url: canonicalUrl, inLanguage: locale,
    isPartOf: { "@id": publisher.url + "/#website" },
    ...(publishedAt ? { datePublished: publishedAt } : {}),
    ...(source?.citation.length ? { citation: source.citation } : {}),
    ...(source?.mainEntity ? { mainEntity: { "@id": source.mainEntity["@id"] } } : {}),
    ...(breadcrumb ? { breadcrumb: { "@id": breadcrumb["@id"] } } : {}),
    ...(faq ? { hasPart: { "@id": faq["@id"] } } : {}),
  };
  return {
    "@context": "https://schema.org",
    "@graph": [
      webPage, ...(source?.mainEntity ? [source.mainEntity] : []), ...lists,
      ...(breadcrumb ? [breadcrumb] : []), ...(faq ? [faq] : []),
      ...websiteSiteSchemaNodes(publisher.url, organization),
    ],
  };
}
