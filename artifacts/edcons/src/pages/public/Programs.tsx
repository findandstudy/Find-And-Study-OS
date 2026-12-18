import { useApplicantNationality } from "@/hooks/use-applicant-nationality";
import "./programDirectory.css";
import { lazy, Suspense, useState, useEffect, useCallback, useRef, useMemo, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useI18n } from "@/hooks/use-i18n";
import { useSeo } from "@/hooks/use-seo";
import { useJsonLd, SITE_URL, SITE_NAME } from "@/hooks/use-json-ld";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PublicProgramFilters } from "./PublicProgramFilters";
import { PublicProgramCard } from "./PublicProgramCard";
import { PublicProgramProposalActions } from "./PublicProgramProposalActions";
import { ManagedPublicPage } from "./ManagedPublicPage";
import { CmsBlock } from "./PublicPage";
import { useTemplatePage, useTemplatePageSeo } from "./useTemplatePage";
import type { ImportedProgramProfile } from "@/lib/website/importedPublicPage";
import importedProgrammeFilters from "@/lib/website/importedProgrammeFilters.json";
import { customFetch } from "@workspace/api-client-react";
import {
  Search, MapPin, BookOpen, GraduationCap, Globe2, Clock, DollarSign, Users,
  Languages, ChevronLeft, ChevronRight, X,
  SlidersHorizontal, Building2, Award,
} from "lucide-react";

const PublicProgramDetailDialog = lazy(() => import("./PublicProgramDetailDialog")
  .then(module => ({ default: module.PublicProgramDetailDialog })));
const PublicProgramApplicationDialog = lazy(() => import("./PublicProgramApplicationDialog"));
const PUBLIC_PROGRAM_PAGE_SIZE = 12;

function useDebounce(value: string, delay: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export interface Program {
  id: number;
  name: string;
  description: string | null;
  degree: string | null;
  field: string | null;
  language: string | null;
  duration: string | null;
  tuitionFee: number | null;
  currency: string | null;
  discountedFee: number | null;
  scholarship: number | null;
  intakes: string | null;
  requirements: string | null;
  applicationFee: number | null;
  enrollmentFee: number | null;
  advancedFee: number | null;
  depositFee: number | null;
  refundProcess: string | null;
  languageFee: number | null;
  feeType: string | null;
  universityName: string;
  universityCountry: string | null;
  universityType: string | null;
  universityCity: string | null;
  universityLogoUrl: string | null;
  universityWebsite: string | null;
  universityDescription: string | null;
  universityRanking: string | null;
  universityQsRanking: string | null;
  universityTimesRanking: string | null;
  universityAddress: string | null;
  canonicalPath: string;
  universityPath: string;
}

interface Filters {
  countries: string[];
  cities: string[];
  universityTypes: string[];
  universities: { id: number; name: string }[];
  degrees: string[];
  languages: string[];
  fields: string[];
  feeRange: { min: number; max: number } | null;
}

function initialQueryValues(key: string): string[] {
  if (typeof window === "undefined") return [];
  return (new URLSearchParams(window.location.search).get(key) || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 20);
}

const COUNTRY_ALIASES = [
  ["Turkey", "Türkiye", "Turkiye", "TR"],
  ["United Kingdom", "UK", "GB"],
  ["United Arab Emirates", "UAE", "AE"],
] as const;

function countryKey(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

function canonicalCountrySelection(value: string, options: string[]): string | null {
  const exact = options.find(option => countryKey(option) === countryKey(value));
  if (exact) return exact;
  const aliases = COUNTRY_ALIASES.find(group => group.some(alias => countryKey(alias) === countryKey(value)));
  return aliases ? options.find(option => aliases.some(alias => countryKey(alias) === countryKey(option))) ?? null : null;
}

const archivedProgramCountry = [importedProgrammeFilters.country];
const archivedProgramLevels = importedProgrammeFilters.levels;

function archiveCopyMarkup(profile: ImportedProgramProfile): string {
  const text = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  return [
    ...profile.overview.map(paragraph => `<p>${text(paragraph)}</p>`),
    ...profile.topics.map(item => item.href
      ? `<p><a href="${text(item.href)}">${text(item.title)}</a></p>`
      : `<h2>${text(item.title)}</h2><p>${text(item.body)}</p>`),
  ].join("");
}

export default function Programs() {
  return <ProgramCatalogue />;
}

export function ProgramCatalogue({ archive, archiveEvidence }: { archive?: ImportedProgramProfile; archiveEvidence?: ReactNode }) {
  const applicantNationality = useApplicantNationality();
  const nationalityContextReady = applicantNationality.context.isSuccess;
  const nationalitySearchParams = applicantNationality.ready ? applicantNationality.params : "";
  const { t, lang } = useI18n();
  const managedPage = useTemplatePage("programs", lang);
  useSeo({ title: managedPage?.meta.title || t("seo.programsTitle"), description: managedPage?.meta.description || t("seo.programsDesc"), lang,
    noindex: managedPage ? !managedPage.meta.indexable : false, alternates: managedPage?.meta.alternatePaths, enabled: !archive });
  useTemplatePageSeo(archive ? null : managedPage);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [country, setCountry] = useState<string[]>(() => initialQueryValues("country"));
  const [city, setCity] = useState<string[]>(() => initialQueryValues("city"));
  const [universityType, setUniversityType] = useState<string[]>(() => initialQueryValues("universityType"));
  const [universityId, setUniversityId] = useState<string[]>(() => initialQueryValues("universityId"));
  const [level, setLevel] = useState<string[]>(() => initialQueryValues("level"));
  const [language, setLanguage] = useState<string[]>(() => initialQueryValues("language"));
  const [field, setField] = useState<string[]>(() => initialQueryValues("field"));
  const [feeMin, setFeeMin] = useState("");
  const [feeMax, setFeeMax] = useState("");
  const [fullProgramFee, setFullProgramFee] = useState(false);
  const archiveLevels = archive ? archivedProgramLevels[archive.collection] : undefined;
  const fixedLevel = archiveLevels?.length ? archiveLevels : undefined;
  const visibleCountry = archive ? archivedProgramCountry : country;
  const visibleLevel = fixedLevel ?? level;
  const publicCollection = archive?.collection === "medicine" ? importedProgrammeFilters.medicineCollection : undefined;
  const fixedKeys: Array<"country" | "level"> = archive ? (fixedLevel ? ["country", "level"] : ["country"]) : [];
  const [programResults, setPrograms] = useState<Program[]>([]);
  const [resultContext, setResultContext] = useState("");
  const programs = nationalityContextReady && resultContext === nationalitySearchParams ? programResults : [];
  const [proposalPrograms, setProposalPrograms] = useState<Map<number, Program>>(() => new Map());
  const [hasLoadedInitialPrograms, setHasLoadedInitialPrograms] = useState(false);

  useJsonLd([
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "@id": `${SITE_URL}/en/programs#webpage`,
      name: `Study Programs — ${SITE_NAME}`,
      url: `${SITE_URL}/en/programs`,
      description: "Browse thousands of undergraduate and postgraduate study programs at universities worldwide.",
      isPartOf: { "@id": `${SITE_URL}/#website` },
      breadcrumb: {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
          { "@type": "ListItem", position: 2, name: "Programs", item: `${SITE_URL}/en/programs` },
        ],
      },
    },
    ...(programs.length > 0
      ? [
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            "@id": `${SITE_URL}/en/programs#itemlist`,
            name: "Study Programs",
            url: `${SITE_URL}/en/programs`,
            numberOfItems: programs.length,
            itemListElement: programs.slice(0, 20).map((p, i) => ({
              "@type": "ListItem",
              position: i + 1,
              item: {
                "@type": "Course",
                "@id": `${SITE_URL}${p.canonicalPath}`,
                name: p.name,
                description: [p.field, p.degree, p.duration].filter(Boolean).join(" · ") || undefined,
                provider: {
                  "@type": "CollegeOrUniversity",
                  name: p.universityName,
                  ...(p.universityCountry ? { address: { "@type": "PostalAddress", addressCountry: p.universityCountry } } : {}),
                },
                ...(p.language ? { inLanguage: p.language } : {}),
                ...(p.duration ? { timeRequired: p.duration } : {}),
                ...(p.tuitionFee != null
                  ? {
                      offers: {
                        "@type": "Offer",
                        price: p.discountedFee ?? p.tuitionFee,
                        priceCurrency: p.currency || "USD",
                      },
                    }
                  : {}),
              },
            })),
          },
        ]
      : []),
  ], !archive);

  const [isLoading, setIsLoading] = useState(true);
  const [programsError, setProgramsError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [filters, setFilters] = useState<Filters>({ countries: [], cities: [], universityTypes: [], universities: [], degrees: [], languages: [], fields: [], feeRange: null });
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const visibleTotal = nationalityContextReady && resultContext === nationalitySearchParams && !isLoading && !programsError ? total : null;
  const [applyProgram, setApplyProgram] = useState<Program | null>(null);
  const [detailProgram, setDetailProgram] = useState<Program | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const debouncedFeeMin = useDebounce(feeMin, 500);
  const debouncedFeeMax = useDebounce(feeMax, 500);

  // Cascading facets — re-fetch /filters whenever a selection changes so each
  // dropdown reflects only options compatible with the user's other choices
  // (e.g. picking Country=Turkey narrows the City and University lists).
  const filterParams = useMemo(() => {
    const p = new URLSearchParams(nationalitySearchParams);
    p.set("scope", "public");
    if (publicCollection) p.set("publicCollection", publicCollection);
    if (debouncedSearch) p.set("search", debouncedSearch);
    if (visibleCountry.length) p.set("country", visibleCountry.join(","));
    if (city.length) p.set("city", city.join(","));
    if (universityType.length) p.set("universityType", universityType.join(","));
    if (universityId.length) p.set("universityId", universityId.join(","));
    if (visibleLevel.length) p.set("level", visibleLevel.join(","));
    if (language.length) p.set("language", language.join(","));
    if (field.length) p.set("field", field.join(","));
    if (debouncedFeeMin) p.set("feeMin", debouncedFeeMin);
    if (debouncedFeeMax) p.set("feeMax", debouncedFeeMax);
    if (fullProgramFee) p.set("feePeriod", "full-program");
    return p.toString();
  }, [debouncedSearch, visibleCountry, city, universityType, universityId, visibleLevel, language, field, debouncedFeeMin, debouncedFeeMax, fullProgramFee, nationalitySearchParams, publicCollection]);

  useEffect(() => {
    // Let the first result page settle before loading the seven cascading
    // facet groups. This keeps the initial programme cards and their database
    // query ahead of optional filter metadata without changing later filter
    // refresh behaviour.
    if (!hasLoadedInitialPrograms || !nationalityContextReady) return;
    const abort = new AbortController();
    customFetch<Filters>(`/api/course-finder/filters${filterParams ? `?${filterParams}` : ""}`, { method: "GET", signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setFilters(data); })
      .catch(() => {});
    return () => abort.abort();
  }, [filterParams, hasLoadedInitialPrograms, nationalityContextReady]);

  // Auto-prune selections that the new option list no longer contains, so a
  // stale pick (e.g. City=Istanbul after switching Country to Germany) does
  // not silently filter all results to zero. We must NOT short-circuit on
  // empty option arrays — that's exactly when stale selections are most
  // dangerous. `feeRange` is null only in the pre-fetch initial state, so
  // we use it as a loaded-flag instead.
  useEffect(() => {
    if (filters.feeRange === null) return;
    const validCity = new Set(filters.cities);
    const validType = new Set(filters.universityTypes);
    const validUni = new Set(filters.universities.map(u => String(u.id)));
    const validLevel = new Set(filters.degrees.map(d => d.toLowerCase()));
    const validLang = new Set(filters.languages.map(l => l.toLowerCase()));
    const validField = new Set(filters.fields.map(f => f.toLowerCase()));
    setCountry(prev => {
      const n = prev.flatMap(value => {
        const canonical = canonicalCountrySelection(value, filters.countries);
        return canonical ? [canonical] : [];
      });
      return n.length === prev.length && n.every((value, index) => value === prev[index]) ? prev : n;
    });
    setCity(prev => { const n = prev.filter(v => validCity.has(v)); return n.length === prev.length ? prev : n; });
    setUniversityType(prev => { const n = prev.filter(v => validType.has(v)); return n.length === prev.length ? prev : n; });
    setUniversityId(prev => { const n = prev.filter(v => validUni.has(v)); return n.length === prev.length ? prev : n; });
    setLevel(prev => { const n = prev.filter(v => validLevel.has(v.toLowerCase())); return n.length === prev.length ? prev : n; });
    setLanguage(prev => { const n = prev.filter(v => validLang.has(v.toLowerCase())); return n.length === prev.length ? prev : n; });
    setField(prev => { const n = prev.filter(v => validField.has(v.toLowerCase())); return n.length === prev.length ? prev : n; });
  }, [filters]);

  const fetchPrograms = useCallback(async (signal: AbortSignal) => {
    setProgramsError(false);
    if (!nationalityContextReady) { setIsLoading(false); setPrograms([]); return; }
    setIsLoading(true);
    try {
      const params = new URLSearchParams(filterParams);
      params.set("page", String(page)); params.set("limit", String(PUBLIC_PROGRAM_PAGE_SIZE));
      params.set("locale", lang);
      const requestedProgramId = initialQueryValues("programId")[0];
      if (requestedProgramId && /^\d{1,10}$/.test(requestedProgramId)) {
        params.set("programId", requestedProgramId);
      }
      const resp = await customFetch<{ data: Program[]; meta: { total: number; page: number; totalPages: number } }>(
        `/api/course-finder?${params.toString()}`,
        { method: "GET", signal }
      );
      if (signal.aborted) return;
      setResultContext(nationalitySearchParams);
      setPrograms(resp.data || []);
      if (requestedProgramId && resp.data?.length === 1) {
        setApplyProgram((current) => current || resp.data[0]);
      }
      setTotal(resp.meta?.total || 0);
      setTotalPages(resp.meta?.totalPages || 1);
    } catch {
      if (signal.aborted) return;
      setPrograms([]);
      setProgramsError(true);
    } finally {
      if (signal.aborted) return;
      setIsLoading(false);
      setHasLoadedInitialPrograms(true);
    }
  }, [page, filterParams, lang, nationalityContextReady, nationalitySearchParams]);

  useEffect(() => { const abort = new AbortController(); void fetchPrograms(abort.signal); return () => abort.abort(); }, [fetchPrograms, retryCount]);
  useEffect(() => { setPage(1); setProposalPrograms(new Map()); setApplyProgram(null); setDetailProgram(null); }, [nationalitySearchParams]);
  useEffect(() => { setPage(1); }, [debouncedSearch, country, city, universityType, universityId, level, language, field, debouncedFeeMin, debouncedFeeMax]);

  function clearAllFilters() {
    setCountry([]);
    setCity([]);
    setUniversityType([]);
    setUniversityId([]);
    setLevel([]);
    setLanguage([]);
    setField([]);
    setFeeMin("");
    setFullProgramFee(false);
    setFeeMax("");
    setSearch("");
  }

  const pageNumbers = (() => {
    const pages: (number | "...")[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (page > 3) pages.push("...");
      for (let i = Math.max(2, page - 1); i <= Math.min(totalPages - 1, page + 1); i++) pages.push(i);
      if (page < totalPages - 2) pages.push("...");
      pages.push(totalPages);
    }
    return pages;
  })();

  const programDirectory = (
    <>
      <div className="programs-directory"><section id="program-directory" aria-label={t("nav.programs")} className="programs-directory-search scroll-mt-28">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <PublicProgramFilters
            wrapLabels
            applicantNationality={applicantNationality}
            filters={filters}
            selection={{ country: visibleCountry, city, universityType, universityId, level: visibleLevel, language, field, feeMin, feeMax }}
            lockedLocationKeys={fixedKeys}
            onSelect={(key, values) => ({ country: setCountry, city: setCity, universityType: setUniversityType, universityId: setUniversityId, level: setLevel, language: setLanguage, field: setField })[key](values)}
            fullProgramFee={fullProgramFee} onFullProgramFeeChange={setFullProgramFee}
            onFeeChange={(key, value) => key === "feeMin" ? setFeeMin(value) : setFeeMax(value)}
            search={search} onSearchChange={setSearch} onClear={clearAllFilters} total={visibleTotal}
          />
        </div>
      </section>
      <section className="programs-directory-results" aria-busy={isLoading}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {visibleTotal !== null && <div
            className="programs-results-summary">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                <BookOpen className="w-4 h-4 text-primary" />
              </div>
              <p className="text-muted-foreground" role="status" aria-live="polite">
                {t("programs.showingResults", { count: String(visibleTotal) })}
              </p>
            </div>
          </div>}

          {applicantNationality.ready && ((!isLoading && programs.length > 0) || proposalPrograms.size > 0) ? (
            <div className="mb-5 flex flex-wrap justify-end">
              <PublicProgramProposalActions results={isLoading ? [] : programs} selected={proposalPrograms} />
            </div>
          ) : null}

          {!nationalityContextReady ? (
            <div className="rounded-2xl border bg-card p-8 text-center text-muted-foreground">
              <p role="status">{t(applicantNationality.context.isError ? "applicantSearch.error" : "common.loading")}</p>
              {applicantNationality.context.isError && <Button variant="outline" className="mt-3" onClick={() => void applicantNationality.context.refetch()}>{t("common.retry")}</Button>}
            </div>
          ) : programsError ? (
            <div className="rounded-2xl border bg-card p-8 text-center">
              <p role="alert" className="mb-3 text-muted-foreground">{t("common.error")}</p>
              <Button variant="outline" onClick={() => setRetryCount(count => count + 1)}>{t("common.retry")}</Button>
            </div>
          ) : (isLoading || resultContext !== nationalitySearchParams) ? (
            <div className="programs-results-grid">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="rounded-2xl overflow-hidden border border-border/30 bg-card">
                  <div className="h-20 bg-gradient-to-r from-secondary via-secondary/50 to-secondary animate-pulse relative overflow-hidden">
                    <div className="absolute inset-0 -translate-x-full animate-[shimmer_2s_infinite] bg-gradient-to-r from-transparent via-white/30 to-transparent" />
                  </div>
                  <div className="p-5 space-y-3">
                    <div className="h-5 bg-secondary rounded-lg w-4/5 animate-pulse" />
                    <div className="h-4 bg-secondary rounded-lg w-3/5 animate-pulse" />
                    <div className="grid grid-cols-2 gap-2 mt-4">
                      <div className="h-4 bg-secondary rounded-lg animate-pulse" />
                      <div className="h-4 bg-secondary rounded-lg animate-pulse" />
                    </div>
                    <div className="h-10 bg-secondary rounded-xl mt-4 animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : programs.length === 0 ? (
            <div
              className="text-center py-24 bg-gradient-to-br from-primary/[0.03] via-accent/[0.03] to-primary/[0.03] rounded-3xl border border-border/30">
              <div className="w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-6">
                <Globe2 className="w-10 h-10 text-primary/40" />
              </div>
              <h3 className="text-xl font-bold font-display text-foreground mb-2">{t("programs.noResults")}</h3>
              <p className="text-muted-foreground mb-6">{t("programs.noResultsDesc")}</p>
              <Button variant="outline" onClick={clearAllFilters} className="rounded-full px-6">
                <X className="w-4 h-4 mr-2" /> {t("programs.clearFilters")}
              </Button>
            </div>
          ) : (
            <>
              <div className="programs-results-grid">
                {programs.map((prog, i) => <PublicProgramCard key={prog.id} program={prog} index={i}
                  selectedForProposal={proposalPrograms.has(prog.id)}
                  onToggleProposalSelection={applicantNationality.ready ? () => setProposalPrograms(current => {
                    const next = new Map(current);
                    if (next.has(prog.id)) next.delete(prog.id);
                    else next.set(prog.id, prog);
                    return next;
                  }) : undefined}
                  onDetails={() => setDetailProgram(prog)} onApply={() => setApplyProgram(prog)} />)}
              </div>

              {totalPages > 1 && (
                <div className="programs-results-pagination flex items-center justify-center gap-1.5 mt-12">
                  <Button variant="outline" size="icon" disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="rounded-full w-10 h-10" aria-label={t("programs.prevPage")}>
                    <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  </Button>
                  {pageNumbers.map((p, idx) => (
                    p === "..." ? (
                      <span key={`dots-${idx}`} className="px-2 text-muted-foreground" aria-hidden="true">...</span>
                    ) : (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setPage(p as number)}
                        aria-label={t("programs.goToPage", { page: String(p) })}
                        aria-current={page === p ? "page" : undefined}
                        className={`w-10 h-10 rounded-full text-sm font-semibold transition-all duration-200 ${
                          page === p
                            ? "bg-primary text-primary-foreground shadow-md shadow-primary/25"
                            : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                        }`}>
                        {p}
                      </button>
                    )
                  ))}
                  <Button variant="outline" size="icon" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="rounded-full w-10 h-10" aria-label={t("programs.nextPage")}>
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
    </>
  );

  return (
    <>
      <ManagedPublicPage template="programs" lang={lang} page={managedPage} slotBlockType="catalog_grid"
        titleOverride={archive?.title} slotContent={archive ? <>{archiveEvidence}{programDirectory}
          <CmsBlock block={{ blockType: "rich_text", content: { content: archiveCopyMarkup(archive) }, settings: {}, sortOrder: 0 }} index={0} />
        </> : programDirectory} />
      {applyProgram && nationalityContextReady ? (
        <Suspense fallback={null}>
          <PublicProgramApplicationDialog
            open
            onClose={() => setApplyProgram(null)}
            program={applyProgram}
            initialNationality={applicantNationality.context.data?.countries.find(country => country.code === applicantNationality.code)?.name}
          />
        </Suspense>
      ) : null}
      {detailProgram ? (
        <Suspense fallback={null}>
          <PublicProgramDetailDialog open onClose={() => setDetailProgram(null)} program={detailProgram} />
        </Suspense>
      ) : null}
    </>
  );
}
