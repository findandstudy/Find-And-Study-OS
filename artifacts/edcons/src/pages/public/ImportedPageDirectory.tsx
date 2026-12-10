import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LANGUAGE_META } from "@/lib/i18n/index";
import type { ImportedDirectoryEntry, ImportedPageLanguage, ImportedPublicPage } from "@/lib/website/importedPublicPage";
import { SeoReviewStatus, seoReviewAnchor } from "./ImportedPageSeo";
import { PublicPageHeader } from "./PublicPageHeader";

const categories = {
  university: { en: "Universities", tr: "Üniversiteler" },
  program: { en: "Programmes", tr: "Programlar" },
  destination: { en: "Countries", tr: "Ülkeler" },
  city: { en: "Cities", tr: "Şehirler" },
  blog: { en: "Blog and archives", tr: "Blog ve arşiv" },
  guide: { en: "Guides", tr: "Rehberler" },
  service: { en: "Services", tr: "Hizmetler" },
  page: { en: "Other pages", tr: "Diğer sayfalar" },
};

const labels = {
  en: {
    search: "Search pages", searchHint: "Title, original or new address",
    type: "Page type", allTypes: "All page types", language: "Page language", allLanguages: "All languages",
    result: "page found", results: "pages found", reset: "Clear filters",
    empty: "No pages match your filters.", previous: "Previous", next: "Next", page: "Page",
    seo: "SEO status", allSeo: "All SEO statuses", checks: "Checks passed", review: "Needs review",
  },
  tr: {
    search: "Sayfa ara", searchHint: "Başlık, eski veya yeni adres",
    type: "Sayfa türü", allTypes: "Tüm sayfa türleri", language: "Sayfa dili", allLanguages: "Tüm diller",
    result: "sayfa bulundu", results: "sayfa bulundu", reset: "Filtreleri temizle",
    empty: "Filtrelere uyan sayfa bulunamadı.", previous: "Önceki", next: "Sonraki", page: "Sayfa",
    seo: "SEO durumu", allSeo: "Tüm SEO durumları", checks: "Kontroller geçti", review: "İnceleme gerekli",
  },
};

const pageSize = 24;
const emptyFilters = { query: "", category: "", language: "", seo: "", page: 1 };

function languageName(language: ImportedPageLanguage) {
  return language === "az" ? "Azərbaycan dili" : LANGUAGE_META[language].nativeName;
}

function decodePath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function normalizeSearch(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/g, "i");
}

function searchTerms(value: string) {
  let query = value.trim();
  if (/^https?:\/\//i.test(query)) {
    try {
      query = new URL(query).pathname;
    } catch {
      // A partial URL can still be searched as text.
    }
  }
  return normalizeSearch(decodePath(query)).split(/\s+/);
}

export default function ImportedPageDirectory({ page, entries }: {
  page: ImportedPublicPage;
  entries: ImportedDirectoryEntry[];
}) {
  const locale = page.locale === "tr" ? "tr" : "en";
  const copy = labels[locale];
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const languages = useMemo(() => [...new Set(entries.map((entry) => entry.locale))].sort(), [entries]);
  const rows = useMemo(() => entries.map((entry) => ({
    ...entry,
    category: entry.kind === "blog-index" ? "blog" as const : entry.kind,
    displayPath: decodePath(entry.path),
    searchText: normalizeSearch(`${entry.title} ${decodePath(entry.path)} ${decodePath(entry.originalPath ?? "")}`),
  })), [entries]);
  const [filters, setFilters] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const category = params.get("type") ?? "";
    const language = params.get("lang") ?? "";
    const seo = params.get("seo");
    const number = Number(params.get("page"));
    return {
      query: (params.get("q") ?? "").slice(0, 300),
      category: Object.hasOwn(categories, category) ? category : "",
      language: languages.some((code) => code === language) ? language : "",
      seo: seo === "pass" || seo === "review" ? seo : "",
      page: Number.isSafeInteger(number) && number > 0 ? number : 1,
    };
  });
  const filtered = useMemo(() => {
    const terms = searchTerms(filters.query);
    return rows.filter((entry) =>
      (!filters.category || filters.category === entry.category)
      && (!filters.language || filters.language === entry.locale)
      && (!filters.seo || (entry.seoIssues && filters.seo === (entry.seoIssues.length ? "review" : "pass")))
      && terms.every((term) => entry.searchText.includes(term)));
  }, [rows, filters.query, filters.category, filters.language, filters.seo]);
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(filters.page, lastPage);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({
      q: filters.query, type: filters.category, lang: filters.language, seo: filters.seo,
      page: currentPage > 1 ? String(currentPage) : "",
    })) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [filters.query, filters.category, filters.language, filters.seo, currentPage]);

  function changeFilter(key: "query" | "category" | "language" | "seo", value: string) {
    setFilters((current) => ({ ...current, [key]: value, page: 1 }));
  }

  function changePage(number: number) {
    setFilters((current) => ({ ...current, page: number }));
    resultsHeading.current?.focus();
  }

  const selectClass = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
  return (
    <>
      <PublicPageHeader title={page.heading} />
      <section className="mx-auto w-full max-w-6xl space-y-5 px-4 py-8 sm:px-6 sm:py-10" aria-labelledby="directory-results">
        <p className="text-muted-foreground">{page.description}</p>
        <div className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-[2fr_1fr_1fr_1fr]">
          <label className="space-y-1.5 text-sm font-medium sm:col-span-2 lg:col-span-1">
            <span>{copy.search}</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute start-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <Input type="search" className="h-10 bg-background ps-9" maxLength={300}
                placeholder={copy.searchHint} value={filters.query} onChange={(event) => changeFilter("query", event.target.value)} />
            </span>
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            <span>{copy.type}</span>
            <select className={selectClass} value={filters.category} onChange={(event) => changeFilter("category", event.target.value)}>
              <option value="">{copy.allTypes}</option>
              {Object.entries(categories).map(([key, name]) => <option key={key} value={key}>{name[locale]}</option>)}
            </select>
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            <span>{copy.language}</span>
            <select className={selectClass} value={filters.language} onChange={(event) => changeFilter("language", event.target.value)}>
              <option value="">{copy.allLanguages}</option>
              {languages.map((language) => <option key={language} value={language}>{languageName(language)}</option>)}
            </select>
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            <span>{copy.seo}</span>
            <select className={selectClass} value={filters.seo} onChange={(event) => changeFilter("seo", event.target.value)}>
              <option value="">{copy.allSeo}</option>
              <option value="pass">{copy.checks}</option>
              <option value="review">{copy.review}</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="directory-results" ref={resultsHeading} tabIndex={-1} className="scroll-mt-24 font-semibold">
            <span role="status">{filtered.length.toLocaleString(locale)} {filtered.length === 1 ? copy.result : copy.results}</span>
          </h2>
          {(filters.query || filters.category || filters.language || filters.seo) && (
            <Button variant="ghost" size="sm" onClick={() => setFilters(emptyFilters)}>{copy.reset}</Button>
          )}
        </div>
        {visible.length === 0 ? (
          <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">{copy.empty}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {visible.map((entry) => (
              <li key={entry.path} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                <a href={entry.path} className="group flex min-w-0 flex-[1_1_22rem] items-center justify-between gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="min-w-0">
                    <span lang={entry.locale} dir="auto" className="block break-words font-medium group-hover:text-primary">{entry.title}</span>
                    <span dir="ltr" className="block truncate text-xs text-muted-foreground">{entry.displayPath}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                    <span className="hidden text-end sm:block">{categories[entry.category][locale]} · {languageName(entry.locale)}</span>
                    <ArrowUpRight className="h-4 w-4 group-hover:text-primary" aria-hidden="true" />
                  </span>
                </a>
                {entry.seoIssues && (
                  <a href={`${entry.path}#${seoReviewAnchor}`}
                    aria-label={`${entry.title} · ${copy.seo} · ${entry.seoIssues.length ? copy.review : copy.checks}`}
                    className="inline-flex shrink-0 items-center gap-2 rounded-md text-xs text-muted-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span aria-hidden="true">SEO</span>
                    <SeoReviewStatus issues={entry.seoIssues} locale={locale} />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
        {lastPage > 1 && (
          <nav aria-label={copy.page} className="flex items-center justify-between gap-3">
            <Button variant="outline" disabled={currentPage === 1} onClick={() => changePage(currentPage - 1)}>{copy.previous}</Button>
            <span className="text-center text-sm text-muted-foreground">{copy.page} {currentPage} / {lastPage}</span>
            <Button variant="outline" disabled={currentPage === lastPage} onClick={() => changePage(currentPage + 1)}>{copy.next}</Button>
          </nav>
        )}
      </section>
    </>
  );
}
