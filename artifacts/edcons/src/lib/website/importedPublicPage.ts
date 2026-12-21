import { BLOG_NON_CHAPTER, blogChapterLinks } from "@workspace/api-zod/blog-reading-tools";
import { isValidLanguage, type Language } from "@/lib/i18n/index";

export type ImportedPageLanguage = Language | "az";
export type ImportedPageLanguages = Partial<Record<ImportedPageLanguage, string>>;

export function readImportedReadingSlots() {
  const root = document.querySelector<HTMLElement>("#root[data-imported-reading-layout]");
  const header = root?.querySelector<HTMLElement>("[data-imported-reading-header]");
  const footer = root?.querySelector<HTMLElement>("[data-imported-reading-footer]");
  const worksheet = root?.querySelector<HTMLElement>("[data-imported-reading-worksheet]");
  return header && footer && worksheet ? { header, footer, worksheet } : null;
}

const archivedKinds = ["university", "program", "destination", "city", "blog", "blog-index", "guide", "service", "page"] as const;
type ArchivedKind = (typeof archivedKinds)[number];
const seoIssueCodes = [
  "missing-title", "shared-title", "missing-description", "shared-description",
  "main-heading", "canonical", "language-links", "empty-content", "shared-content",
] as const;
export type ImportedSeoIssue = (typeof seoIssueCodes)[number];
export type ImportedDirectoryEntry = {
  path: string;
  title: string;
  locale: ImportedPageLanguage;
  kind: ArchivedKind;
  originalPath?: string;
  seoIssues?: ImportedSeoIssue[];
};

export function isStagingPublicSite() {
  return typeof window !== "undefined" && window.location.hostname === "staging.findandstudy.com";
}

export type ImportedUniversityProfile = {
  name: string;
  overview: string[];
  campus?: string;
  education?: string;
  catalogueKey?: string;
  showOverview?: boolean;
};

type ImportedCatalogueTopic = { title: string; body: string; href?: string };

export type ImportedCatalogueCopy = {
  title: string;
  overview: string[];
  topics: ImportedCatalogueTopic[];
};

export type ImportedLocationProfile = ImportedCatalogueCopy & { catalogueKey: string };

export type ImportedProgramProfile = ImportedCatalogueCopy & {
  collection: "associate" | "bachelor" | "masters" | "doctorate" | "medicine";
};

export type ImportedEditorialLink = {
  title: string;
  path: string;
  excerpt?: string;
  image?: string;
};

export type ImportedBlogIndex = {
  posts: ImportedEditorialLink[];
  pages: ImportedEditorialLink[];
  intro?: string[];
};

export type ImportedServiceProfile = {
  slug: string;
  links: ImportedEditorialLink[];
  intro?: string[];
};

export type ImportedArticleReading = {
  intro: string;
  contentsLabel: string;
  sections: { id: string; title: string }[];
  outline?: { id: string; title: string }[];
};

export type ImportedPublicPage = {
  path: string;
  locale: ImportedPageLanguage;
  kind: ArchivedKind | "directory";
  heading: string;
  description: string;
  contentHtml: string;
  programmeEvidenceHtml?: string;
  cover?: { src: string; alt: string };
  action?: { href: string; label: string };
  alternates: ImportedPageLanguages;
  university?: ImportedUniversityProfile;
  location?: ImportedLocationProfile;
  program?: ImportedProgramProfile;
  blogIndex?: ImportedBlogIndex;
  articleDirectory?: string;
  service?: ImportedServiceProfile;
  priorityArticle?: ImportedArticleReading;
  directory?: ImportedDirectoryEntry[];
  originalPath?: string;
  seo?: { issues: ImportedSeoIssue[]; title: string; canonical: string; words: number };
};

function isPageLanguage(locale: unknown): locale is ImportedPageLanguage {
  return typeof locale === "string" && (locale === "az" || isValidLanguage(locale));
}

function isLocalPath(value: unknown): value is string {
  return typeof value === "string" && /^\/(?!\/)/.test(value) && !/[\\\u0000-\u001f\u007f]/.test(value);
}

function isDocumentPath(value: unknown): value is string {
  return isLocalPath(value) && value.length <= 4_096 && !/[?#]/.test(value);
}

function readSeoIssues(value: unknown): ImportedSeoIssue[] | undefined {
  if (!Array.isArray(value) || value.length > seoIssueCodes.length
    || !value.every((issue) => seoIssueCodes.includes(issue)) || new Set(value).size !== value.length) return undefined;
  return value;
}

const archivedMedia = /^\/legacy-site\/media\/[a-f0-9]{64}$/;

function readDirectory(value: unknown): ImportedDirectoryEntry[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 5_000) return undefined;
  const seen = new Set<string>();
  const entries: ImportedDirectoryEntry[] = [];
  for (const entry of value) {
    if (!entry || !isDocumentPath(entry.path)
      || seen.has(entry.path) || !archivedKinds.includes(entry.kind) || !isPageLanguage(entry.locale)
      || typeof entry.title !== "string" || !entry.title.trim() || Array.from(entry.title).length > 200) return undefined;
    seen.add(entry.path);
    entries.push({
      kind: entry.kind, title: entry.title, locale: entry.locale, path: entry.path,
      originalPath: isDocumentPath(entry.originalPath) ? entry.originalPath : undefined,
      seoIssues: readSeoIssues(entry.seoIssues),
    });
  }
  return entries;
}

function readEditorialLinks(value: unknown, limit: number): ImportedEditorialLink[] {
  if (!Array.isArray(value) || value.length > limit) return [];
  return value.flatMap((item): ImportedEditorialLink[] => {
    if (!item || !isLocalPath(item.path) || typeof item.title !== "string" || !item.title || item.title.length > 200) return [];
    return [{
      path: item.path,
      title: item.title,
      excerpt: typeof item.excerpt === "string" ? item.excerpt.slice(0, 500) : undefined,
      image: typeof item.image === "string" && archivedMedia.test(item.image) ? item.image : undefined,
    }];
  });
}

function readArchiveIntro(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3
    || !value.every((line) => typeof line === "string" && line.trim() && line.length <= 1_800)) return undefined;
  return value;
}

function readArticleReading(value: unknown): ImportedArticleReading | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { intro, contentsLabel, sections } = value as Record<string, unknown>;
  if (typeof intro !== "string" || intro.length > 1_800 || typeof contentsLabel !== "string"
    || !contentsLabel.trim() || contentsLabel.length > 60 || !Array.isArray(sections) || sections.length > 40) return undefined;
  const items = sections.flatMap((section): ImportedArticleReading["sections"] => {
    if (!section || typeof section.id !== "string" || !/^[\p{L}\p{N}_:.-]{1,120}$/u.test(section.id)
      || typeof section.title !== "string" || !section.title.trim() || Array.from(section.title).length > 200) return [];
    return [{ id: section.id, title: section.title }];
  });
  if (items.length !== sections.length || new Set(items.map(item => item.id)).size !== items.length) return undefined;
  return { intro, contentsLabel, sections: items };
}

// Four archival editions use H2 for every card. The reviewed order applies
// only to these editions and their current eighteen-heading structure.
const CAMPUS_ARCHIVE_PATHS = new Set([
  "/kampus-elcisi/", "/ar/kampus-elcisi/", "/fr/kampus-elcisi/", "/ru/kampus-elcisi/",
]);

export function articleChapterOutline(content: ParentNode, archivePath?: string, excludeTitles: readonly string[] = []) {
  const headings = Array.from(content.querySelectorAll<HTMLHeadingElement>("h2"));
  let candidates = headings;
  if (archivePath && CAMPUS_ARCHIVE_PATHS.has(archivePath)) {
    candidates = headings.length === 18 ? [2, 3, 11, 14, 15, 16].map(position => headings[position - 1]!) : [];
  }
  return blogChapterLinks(candidates
    .filter(heading => !heading.closest(BLOG_NON_CHAPTER))
    .map(heading => ({ id: heading.id, title: heading.textContent ?? "" })), excludeTitles);
}

function readReadingOutline(content: Element) {
  const grid = content.closest(".priority-article-grid[data-reading-outline-reviewed]");
  if (!grid) return articleChapterOutline(content);
  const headingIds = new Set(Array.from(content.querySelectorAll("h2[id], h3[id]"), heading => heading.id));
  const links = grid.querySelectorAll(":scope > aside .priority-article-outline a[href^='#']");
  return blogChapterLinks(Array.from(links, link => ({
    id: link.getAttribute("href")?.slice(1) ?? "",
    title: (link.textContent ?? "").trim(),
  })).filter(topic => headingIds.has(topic.id)));
}

function readUniversityProfile(value: unknown, name: string): ImportedUniversityProfile | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { overview, campus, education, catalogueKey, showOverview } = value as Record<string, unknown>;
  const paragraph = (text: unknown): text is string => typeof text === "string" && text.length <= 2_000;
  if (!Array.isArray(overview) || overview.length > 3 || !overview.every(paragraph)) return undefined;
  return {
    name,
    overview,
    showOverview: showOverview === true && overview.length > 0,
    campus: paragraph(campus) ? campus : undefined,
    education: paragraph(education) ? education : undefined,
    catalogueKey: typeof catalogueKey === "string" && /^[a-z0-9-]{1,150}-[1-9][0-9]{0,9}$/.test(catalogueKey)
      ? catalogueKey : undefined,
  };
}

function readCatalogueCopy(value: Record<string, unknown>, title: string): ImportedCatalogueCopy | undefined {
  const { overview, topics } = value;
  const paragraph = (text: unknown): text is string => typeof text === "string" && text.length <= 2_000;
  if (!Array.isArray(overview) || overview.length > 5 || !overview.every(paragraph)
    || !Array.isArray(topics) || topics.length > 24) return undefined;
  const items = topics.flatMap((topic): ImportedCatalogueTopic[] => {
    if (!topic || typeof topic.title !== "string" || topic.title.length > 200 || !paragraph(topic.body)) return [];
    const href = typeof topic.href === "string" && /^\/legacy-site\/media\/[a-f0-9]{64}$/.test(topic.href)
      ? topic.href : undefined;
    return [{ title: topic.title, body: topic.body, href }];
  });
  return { title, overview, topics: items };
}

export function readImportedPublicPage(): ImportedPublicPage | null {
  if (!isStagingPublicSite()) return null;
  const marker = document.getElementById("staging-imported-page");
  const main = document.querySelector("#root [data-imported-content]");
  const heading = document.querySelector("#root h1")?.textContent?.trim();
  if (!marker?.textContent || !main || !heading) return null;

  try {
    const data = JSON.parse(marker.textContent);
    const path = window.location.pathname.split("/").map(part => encodeURIComponent(decodeURIComponent(part))).join("/");
    if (data?.version !== 1 || data.path !== path || !isPageLanguage(data.locale)
      || (data.kind !== "directory" && !archivedKinds.includes(data.kind))
      || typeof data.description !== "string") return null;

    const alternates: ImportedPageLanguages = {};
    for (const [locale, path] of Object.entries(data.alternates ?? {})) {
      if (isPageLanguage(locale) && isLocalPath(path)) alternates[locale] = path;
    }
    const cover = typeof data.cover?.alt === "string" && typeof data.cover?.src === "string"
      && archivedMedia.test(data.cover.src) ? data.cover : undefined;
    const action = typeof data.action?.label === "string" && isLocalPath(data.action?.href) ? data.action : undefined;
    const university = data.kind === "university" ? readUniversityProfile(data.university, heading) : undefined;
    const copy = data.catalogue && typeof data.catalogue === "object" ? readCatalogueCopy(data.catalogue, heading) : undefined;
    const catalogueKey = data.catalogue?.catalogueKey;
    const location = copy && (data.kind === "destination" || data.kind === "city")
      && typeof catalogueKey === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(catalogueKey) && catalogueKey.length <= 180
      ? { ...copy, catalogueKey } : undefined;
    const collection = data.catalogue?.collection;
    const program = copy && data.kind === "program"
      && ["associate", "bachelor", "masters", "doctorate", "medicine"].includes(collection)
      ? { ...copy, collection: collection as ImportedProgramProfile["collection"] } : undefined;
    const blogIndex = data.kind === "blog-index" && data.blogIndex ? {
      posts: readEditorialLinks(data.blogIndex.posts, 80),
      pages: readEditorialLinks(data.blogIndex.pages, 20),
      intro: readArchiveIntro(data.blogIndex.intro),
    } : undefined;
    const slug = data.service?.slug;
    const service = data.kind === "service" && typeof slug === "string" && /^[a-z]+(?:-[a-z]+){0,6}$/.test(slug)
      ? { slug, links: readEditorialLinks(data.service.links, 24), intro: readArchiveIntro(data.service.intro) } : undefined;
    const priorityArticle = ["guide", "blog", "service", "page"].includes(data.kind)
      ? readArticleReading(data.priorityArticle) : undefined;
    if (priorityArticle) priorityArticle.outline = readReadingOutline(main);
    const directory = data.kind === "directory" ? readDirectory(data.directory) : undefined;
    const seoIssues = readSeoIssues(data.seoIssues);
    const seo = seoIssues && Number.isSafeInteger(data.wordCount) && data.wordCount >= 0 ? {
      issues: seoIssues, words: data.wordCount, title: document.title,
      canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "",
    } : undefined;
    return {
      path,
      locale: isPageLanguage(data.displayLocale) ? data.displayLocale : data.locale,
      kind: data.kind,
      heading,
      description: data.description,
      contentHtml: main.innerHTML,
      programmeEvidenceHtml: data.kind === "program"
        ? document.querySelector("#root [data-imported-programme-evidence]")?.outerHTML
        : undefined,
      cover,
      action,
      alternates,
      university,
      location,
      program,
      blogIndex,
      articleDirectory: isLocalPath(data.articleDirectory) ? data.articleDirectory : undefined,
      service,
      priorityArticle,
      directory,
      originalPath: isDocumentPath(data.originalPath) ? data.originalPath : undefined,
      seo,
    };
  } catch {
    return null;
  }
}
