import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LANGUAGE_META } from "@/lib/i18n/index";
import type { ImportedDirectoryEntry, ImportedPageLanguage, ImportedPublicPage } from "@/lib/website/importedPublicPage";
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
    intro: "Find universities, programmes and practical guides for your next step.",
    featured: "Start with these guides",
  },
  tr: {
    search: "Sayfa ara", searchHint: "Başlık, eski veya yeni adres",
    type: "Sayfa türü", allTypes: "Tüm sayfa türleri", language: "Sayfa dili", allLanguages: "Tüm diller",
    result: "sayfa bulundu", results: "sayfa bulundu", reset: "Filtreleri temizle",
    empty: "Filtrelere uyan sayfa bulunamadı.", previous: "Önceki", next: "Sonraki", page: "Sayfa",
    intro: "Üniversiteleri, programları ve başvuru sürecinde işinize yarayacak rehberleri keşfedin.",
    featured: "Öne çıkan rehberler",
  },
};

const pageSize = 24;
const emptyFilters = { query: "", category: "", language: "", page: 1 };
const featuredPaths = {
  en: ["/yos-eng/", "/en/student-visa-and-acceptance-letter/", "/cheapest-universities-in-turkey/"],
  tr: ["/tr/kampus-elcisi/", "/tr/student-visa-and-acceptance-letter/",
    "/istanbul-aydin-universitesi-2026-2027-uluslararasi-ogrenci-basvuru-rehberi/"],
};
const featuredImages = [
  "/images/about-reference/about-image.jpg",
  "/images/student-services/translation-notary.png",
  "/images/about-reference/about-image-1.jpg",
];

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
    searchText: normalizeSearch(`${entry.title} ${decodePath(entry.path)} ${decodePath(entry.originalPath ?? "")}`),
  })), [entries]);
  const [filters, setFilters] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const category = params.get("type") ?? "";
    const language = params.get("lang") ?? "";
    const number = Number(params.get("page"));
    return {
      query: (params.get("q") ?? "").slice(0, 300),
      category: Object.hasOwn(categories, category) ? category : "",
      language: languages.some((code) => code === language) ? language : "",
      page: Number.isSafeInteger(number) && number > 0 ? number : 1,
    };
  });
  const filtered = useMemo(() => {
    const terms = searchTerms(filters.query);
    return rows.filter((entry) =>
      (!filters.category || filters.category === entry.category)
      && (!filters.language || filters.language === entry.locale)
      && terms.every((term) => entry.searchText.includes(term)));
  }, [rows, filters.query, filters.category, filters.language]);
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(filters.page, lastPage);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const hasFilters = Boolean(filters.query || filters.category || filters.language);
  const featured = featuredPaths[locale].flatMap((path, index) => {
    const entry = rows.find(row => row.path === path || row.originalPath === path);
    return entry ? [{ entry, image: featuredImages[index] }] : [];
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({
      q: filters.query, type: filters.category, lang: filters.language,
      page: currentPage > 1 ? String(currentPage) : "",
    })) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    url.searchParams.delete("seo");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [filters.query, filters.category, filters.language, currentPage]);

  function changeFilter(key: "query" | "category" | "language", value: string) {
    setFilters((current) => ({ ...current, [key]: value, page: 1 }));
  }

  function changePage(number: number) {
    setFilters((current) => ({ ...current, page: number }));
    resultsHeading.current?.focus({ preventScroll: true });
    resultsHeading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }

  const selectClass = "select-frame h-10 w-full";
  return (
    <div className="imported-directory-page">
      <PublicPageHeader title={page.heading} backgroundImage="/images/about-reference/page-banner-reading-v1.webp" />
      <section className="imported-directory" aria-labelledby="directory-results">
        <p className="imported-directory-description">{copy.intro}</p>
        <div className="imported-directory-filters" role="search" aria-label={copy.search}>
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
        </div>
        {!hasFilters && currentPage === 1 && featured.length > 0 && (
          <section className="imported-directory-featured" aria-labelledby="directory-featured">
            <h2 id="directory-featured">{copy.featured}</h2>
            <ul>
              {featured.map(({ entry, image }) => (
                <li key={entry.path}>
                  <a href={entry.path}>
                    <img src={image} alt="" width="420" height="190" loading="lazy" decoding="async" />
                    <span lang={entry.locale} dir="auto">{entry.title}</span>
                    <ArrowUpRight aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="directory-results" ref={resultsHeading} tabIndex={-1} className="scroll-mt-24 font-semibold">
            <span role="status">{filtered.length.toLocaleString(locale)} {filtered.length === 1 ? copy.result : copy.results}</span>
          </h2>
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={() => setFilters(emptyFilters)}>{copy.reset}</Button>
          )}
        </div>
        {visible.length === 0 ? (
          <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">{copy.empty}</p>
        ) : (
          <ul className="imported-directory-cards">
            {visible.map((entry) => (
              <li key={entry.path} className="imported-directory-card">
                <a href={entry.path} className="imported-directory-card-link">
                  <span className="imported-directory-card-meta">{categories[entry.category][locale]} · {languageName(entry.locale)}</span>
                  <span lang={entry.locale} dir="auto" className="imported-directory-card-title">{entry.title}</span>
                  <ArrowUpRight className="imported-directory-card-arrow" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        )}
        {lastPage > 1 && (
          <nav aria-label={copy.page} className="imported-directory-pagination">
            <Button variant="outline" disabled={currentPage === 1} onClick={() => changePage(currentPage - 1)}>{copy.previous}</Button>
            <span className="text-center text-sm text-muted-foreground">{copy.page} {currentPage} / {lastPage}</span>
            <Button variant="outline" disabled={currentPage === lastPage} onClick={() => changePage(currentPage + 1)}>{copy.next}</Button>
          </nav>
        )}
      </section>
    </div>
  );
}
