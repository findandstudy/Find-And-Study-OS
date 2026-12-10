import { translateUi } from "@/lib/ui-localization";
import { DetailLayout } from "./DetailLayout";
import { lazy, Suspense, useEffect, useContext, type CSSProperties } from "react";
import { DetailPreviewContext } from "./DetailPreviewContext";
import { Link, useLocation } from "wouter";
import { ArrowLeft, ArrowUpRight, MapPin, Building2, GraduationCap, Globe2 } from "lucide-react";

import { DetailBreadcrumbs, DetailCard, DetailFacts, DetailHeading } from "./DetailEditorial";
import { boundDetailContent, detailContentAddon, detailContentIntro, detailContentNavigation, detailContentSections, detailContentSummary, detailContentTitle, DetailHeroMedia, detailHeroSection, ImportedDetailOverview } from "./DetailContentSections";
import type { CityProgramCardData } from "./CityProgramCards";
import { DeferredBelowFold } from "./DeferredBelowFold";
import { cityHeroCopy, detailCopy, detailCountLabel, localizedCountryName, localizedLanguageNames, localizedUniversityType, localDetailPath } from "./detailPresentation";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { SITE_NAME, SITE_URL, useJsonLd } from "@/hooks/use-json-ld";
import { useSeo } from "@/hooks/use-seo";
import { detailContentPresentationOverrides, detailDisplayTerm, resolveDetailTemplateContent } from "@/lib/website/detailContentContract";
import type { ImportedLocationProfile } from "@/lib/website/importedPublicPage";
import { detailTemplateVariableValues } from "./detailTemplateVariables";
import { CityWeatherCard, type CityWeatherSnapshot } from "./CityWeatherCard";
import { localizedWeatherDescription, weatherCopy } from "./weatherPresentation";
import { usePublicDetailPayload } from "./publicDetailQuery";
import { languageCourseNavigationLabel } from "./LanguageCourseBanner";
import { DetailPageSkeleton } from "@/components/public/PublicAsyncFeedback";

type CityPayload = {
  editorial?: unknown;
  data: {
    id: number;
    name: string;
    country: string;
    countryCode: string;
    filterCountry?: string;
    filterCity?: string;
    countryPath?: string | null;
    cityPath?: string | null;
    description: string | null;
    universityCount: number;
    programCount: number;
    programLanguages: string[];
    transportModes?: string[];
    campusGeography?: string | null;
    weather?: CityWeatherSnapshot | null;
    externalFacts?: {
      climateSummary: string | null;
      climateAnnualAverageC: number | null;
      housingSummary: string | null;
      housingFormats: Array<{ name: string }>;
    } | null;
    universities: Array<{
      id: number;
      name: string;
      universityType: string | null;
      logoUrl: string | null;
      canonicalPath: string;
    }>;
    programs: CityProgramCardData[];
  };
  meta: {
    title: string;
    description: string;
    indexable: boolean;
    canonicalPath: string;
    alternatePaths: Record<string, string>;
    requestedPathIsCanonical: boolean;
  };
};

const DetailProgramBrowser = lazy(() => import("./UniversityProgramBrowser").then(module => ({ default: module.DetailProgramBrowser })));

export default function CityDetail({ routeKey, archive }: { routeKey: string; archive?: ImportedLocationProfile }) {
  const preview = useContext(DetailPreviewContext);
  const { t, lang, localePath } = useI18n();
  const [, setLocation] = useLocation();
  const detail = usePublicDetailPayload<CityPayload>({
    kind: "city",
    identity: routeKey,
    locale: lang,
    preview: Boolean(preview),
    previewPayload: preview?.payload as CityPayload | undefined,
  });
  const payload = detail.payload;
  const loading = detail.loading;
  const error = detail.error;
  const city = payload?.data;
  const boundEditorial = boundDetailContent(payload?.editorial, "city", city?.id, lang);
  const editorial = resolveDetailTemplateContent(boundEditorial, detailTemplateVariableValues("city", payload, lang, boundEditorial));
  const cityName = detailDisplayTerm(editorial, city?.name, city?.name ?? archive?.title ?? "");
  const countryName = detailDisplayTerm(editorial, city?.country, city ? localizedCountryName(city.country, city.countryCode, lang) : "");

  useSeo({
    title: editorial?.seo?.title || payload?.meta.title || t("countryDetail.studyDestination"),
    description: editorial?.seo?.description || payload?.meta.description || t("countryDetail.exploreOpportunities"),
    ogTitle: editorial?.seo?.ogTitle,
    ogDescription: editorial?.seo?.ogDescription,
    twitterTitle: editorial?.seo?.twitterTitle,
    twitterDescription: editorial?.seo?.twitterDescription,
    canonical: payload ? `${SITE_URL}${payload.meta.canonicalPath}` : undefined,
    noindex: error || !payload?.meta.indexable,
    enabled: !archive,
    lang,
    alternates: payload?.meta.alternatePaths,
  });
  useJsonLd(city && payload ? [
    {
      "@context": "https://schema.org",
      "@type": "City",
      "@id": `${SITE_URL}${payload.meta.canonicalPath}#city`,
      name: cityName,
      description: editorial?.seo?.description || payload.meta.description,
      url: `${SITE_URL}${payload.meta.canonicalPath}`,
      containedInPlace: { "@type": "Country", name: countryName },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE_NAME, item: SITE_URL },
        { "@type": "ListItem", position: 2, name: t("nav.countries"), item: `${SITE_URL}${localePath("/countries")}` },
        { "@type": "ListItem", position: 3, name: cityName, item: `${SITE_URL}${payload.meta.canonicalPath}` },
      ],
    },
  ] : [], !archive);

  useEffect(() => {
    if (!preview && !archive && payload && !payload.meta.requestedPathIsCanonical) {
      setLocation(payload.meta.canonicalPath, { replace: true });
    }
  }, [archive, payload, preview, setLocation]);

  if (loading) {
    return <DetailPageSkeleton label={t("common.loading")} />;
  }
  if ((error || !city || !payload) && !archive) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-32 text-center">
        <MapPin className="mx-auto mb-5 h-14 w-14 text-muted-foreground/40" />
        <h1 className="text-2xl font-bold">{t("countryDetail.notFound")}</h1>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          {error ? <Button type="button" onClick={() => void detail.retry()}>{t("common.retry")}</Button> : null}
          <Button asChild variant="outline" className="rounded-full"><Link href={localePath("/countries")}><ArrowLeft className="mr-2 h-4 w-4" />{t("countryDetail.backToDestinations")}</Link></Button>
        </div>
      </div>
    );
  }

  const copy = detailCopy(lang);
  const heroCopy = cityHeroCopy(lang);
  const weatherText = weatherCopy(lang);
  const heroSection = detailHeroSection(editorial);
  const hero = heroSection?.hero;
  const heroStyle = {
    ...(hero?.backgroundColor ? { "--detail-hero-background": hero.backgroundColor } : {}),
    ...(hero?.overlayColor ? { "--detail-hero-overlay-color": hero.overlayColor } : {}),
    ...(hero?.overlayOpacity !== undefined ? { "--detail-hero-overlay-opacity": String(hero.overlayOpacity / 100) } : {}),
    ...(hero?.textColor ? { "--detail-hero-text": hero.textColor } : {}),
    ...(hero?.accentColor ? { "--detail-hero-accent": hero.accentColor } : {}),
  } as CSSProperties;
  const editorialTitle = (key: string, fallback: string) => detailContentTitle(editorial, key, fallback);
  const localizedEditorialFact = (key: string, fallback: string, maxLength = 180) => detailContentSummary(editorial, key, fallback, maxLength);
  const heroFacts = [
    // Hero fact labels are compact UI chrome, not editorial headings. Reusing
    // AI-generated section titles here can turn the cover strip into several
    // lines of prose and break its grid after a regeneration.
    city?.programLanguages.length ? { title: hero?.programLanguagesLabel || heroCopy.education, body: localizedLanguageNames(city.programLanguages, lang) } : null,
    city?.weather || city?.externalFacts?.climateSummary
      ? { title: hero?.climateLabel || weatherText.section, body: city.weather ? `${Math.round(city.weather.temperatureC)}°C · ${localizedWeatherDescription(city.weather.conditionCode, city.weather.conditionGroup, lang)}` : localizedEditorialFact("climate", city.externalFacts!.climateSummary!) }
      : null,
    city?.transportModes?.length ? { title: hero?.transportLabel || heroCopy.transport, body: localizedEditorialFact("transport", city.transportModes.join(" · ")) } : null,
    city?.campusGeography ? { title: hero?.campusGeographyLabel || heroCopy.campus, body: localizedEditorialFact("campus", city.campusGeography, 96) } : null,
    city?.externalFacts?.housingSummary || city?.externalFacts?.housingFormats.length
      ? { title: hero?.housingLabel || heroCopy.housing, body: localizedEditorialFact("housing", city.externalFacts.housingSummary || city.externalFacts.housingFormats.map(item => item.name).join(" · "), 96) }
      : null,
  ].filter((fact): fact is { title: string; body: string } => Boolean(fact));
  const overviewDescription = city?.description?.trim();
  const archiveOverview = archive && (archive.overview.length > 0 || archive.topics.length > 0);
  const hasEditorialOverview = detailContentTitle(editorial, "overview", "") !== "";
  const countryPath = localDetailPath(city?.countryPath);
  const programsPath = city ? `${localePath("/programs")}?country=${encodeURIComponent(city.filterCountry || city.country)}&city=${encodeURIComponent(city.filterCity || city.name)}` : localePath("/programs");
  const universityCountLabel = detailCountLabel(hero?.universityCountLabel, copy.universityCount);
  const programCountLabel = detailCountLabel(hero?.programCountLabel, copy.programCount);
  return (
    <DetailLayout kind="city" sectionOrder={editorial?.sectionOrder} sectionPresentation={detailContentPresentationOverrides(editorial)}>
      <section data-detail-section="hero">
        <div className="detail-hero is-city" style={heroStyle}>
          <DetailHeroMedia content={editorial} />
          <div className="detail-wrap detail-hero-top">
            <DetailBreadcrumbs label={copy.catalogue} items={[{ label: t("nav.countries"), path: localePath("/countries") }, { label: countryName, path: countryPath }, { label: cityName }]} />
          </div>
          <div className="detail-wrap detail-hero-main detail-city-cover-inner">
            <div>
              <div className="detail-cover-label"><MapPin size={18} aria-hidden="true" /><span>{hero?.eyebrow || copy.city}</span></div>
              <h1>{heroSection?.title || cityName}</h1>
              {countryPath ? <Link className="detail-hero-link" href={countryPath}><Globe2 size={17} aria-hidden="true" />{countryName}<ArrowUpRight size={17} aria-hidden="true" /></Link> : countryName && <p className="detail-hero-lead">{countryName}</p>}
              {heroSection?.body && <p className="detail-hero-lead">{heroSection.body}</p>}
              <div className="detail-actions"><Link href={hero?.primaryCtaHref || programsPath}>{hero?.primaryCtaLabel || t("countryDetail.viewAllPrograms")}<ArrowUpRight size={17} aria-hidden="true" /></Link><Link className="is-secondary" href={hero?.secondaryCtaHref || localePath("/contact")}>{hero?.secondaryCtaLabel || t("countryDetail.talkToAdvisor")}</Link></div>
            </div>
          </div>
        </div>
        {city && <div className="detail-factbar detail-city-factbar"><div className="detail-wrap">
          <dl className="detail-city-coverstrip">
            <div><dt>{hero?.countryLabel || copy.country}</dt><dd>{countryName}</dd></div>
            <div><dt>{universityCountLabel}</dt><dd>{city.universityCount.toLocaleString(lang)}</dd></div>
            <div><dt>{programCountLabel}</dt><dd>{city.programCount.toLocaleString(lang)}</dd></div>
            {heroFacts.map((fact, index) => <div key={`${fact.title}-${index}`}><dt>{fact.title}</dt><dd>{fact.body}</dd></div>)}
          </dl>
        </div></div>}
      </section>
      <nav data-detail-section="navigation" className="detail-nav" aria-label={detailContentTitle(editorial, "navigation", cityName)}><div className="detail-wrap">
        {(archiveOverview || overviewDescription || hasEditorialOverview) && <a href="#overview">{copy.overview}</a>}<a href="#language-courses">{languageCourseNavigationLabel(lang)}</a>{city && <a href="#facts">{t("countryDetail.quickFacts")}</a>}
        {city?.weather && <a href="#weather">{translateUi(lang, "Weather", "Hava")}</a>}
        {city && city.universities.length > 0 && <a href="#universities">{t("countryDetail.universities")}</a>}
        {city && city.programCount > 0 && <a href="#programs">{t("countryDetail.programs")}</a>}
        {detailContentNavigation(editorial)}
      </div></nav>
      {(archiveOverview || overviewDescription || hasEditorialOverview) && <section data-detail-section="overview" id="overview" className="detail-section">
        {archive && archiveOverview ? <ImportedDetailOverview profile={archive} locale={lang} contactPath={localePath("/contact")} /> : <div className={hasEditorialOverview ? "detail-wrap" : "detail-wrap detail-split"}>
          {hasEditorialOverview ? detailContentAddon(editorial, "overview", lang, localePath("/contact")) : <>
            <DetailHeading number="01" eyebrow={copy.city} title={t("countryDetail.about", { name: cityName })} locale={lang} />
            {overviewDescription && <p className="detail-prose detail-snapshot">{overviewDescription}</p>}
          </>}
        </div>}
      </section>}
      {city && <section data-detail-section="facts" id="facts" className="detail-section is-sky">
        <div className="detail-wrap">
          <DetailHeading number="02" eyebrow={cityName} title={detailContentTitle(editorial, "facts", t("countryDetail.quickFacts"))} locale={lang} />
          {detailContentIntro(editorial, "facts")}
          <DetailFacts items={[{ label: copy.country, icon: <Globe2 size={19} />, value: countryPath ? <Link href={countryPath}>{countryName}</Link> : countryName }, { label: copy.universityCount, icon: <Building2 size={19} />, value: city.universityCount }, { label: copy.programCount, icon: <GraduationCap size={19} />, value: city.programCount }]} />
        </div>
      </section>}
      {city?.weather && <section data-detail-section="weather" id="weather" className="detail-section">
        <div className="detail-wrap">
          <DetailHeading number="03" eyebrow={cityName} title={editorialTitle("weather", weatherText.cityTitle)} locale={lang} />
          <CityWeatherCard cityName={cityName} locale={lang} weather={city.weather} />
        </div>
      </section>}
      {city && city.universities.length > 0 && <section data-detail-section="universities" id="universities" className="detail-section is-sand">
        <div className="detail-wrap">
          <DetailHeading number={city.weather ? "04" : "03"} eyebrow={copy.studyOptions} title={detailContentTitle(editorial, "universities", t("countryDetail.universitiesIn", { name: cityName }))} locale={lang} />
          {detailContentIntro(editorial, "universities")}
          <div className="detail-grid">{city.universities.map((university) => <DetailCard key={university.id} href={university.canonicalPath} eyebrow={localizedUniversityType(university.universityType, lang)} title={detailDisplayTerm(editorial, university.name)} kind="university" logoUrl={university.logoUrl} layout="media" mediaFit="contain" />)}</div>
        </div>
      </section>}
      {city && city.programCount > 0 && <section data-detail-section="programs" id="programs" className="detail-section">
        <div className="detail-wrap">
          <DetailHeading number={city.weather ? "05" : "04"} eyebrow={copy.studyOptions} title={detailContentTitle(editorial, "programs", t("catalogDetail.availablePrograms"))} locale={lang} />
          {detailContentIntro(editorial, "programs")}
          <DeferredBelowFold minHeight={520}><Suspense fallback={<div className="h-[32rem] animate-pulse rounded-3xl bg-secondary" />}><DetailProgramBrowser key={`${city.id}:${lang}`} scope={{ kind: "city", country: city.filterCountry || city.country, city: city.filterCity || city.name }} admissionsOpen previewPrograms={city.programs.map(program => ({ ...program, universityId: program.universityId ?? 0, universityPath: program.universityPath ?? "" }))} previewTotal={city.programCount} /></Suspense></DeferredBelowFold>
          <div className="detail-actions detail-programs-footer-actions"><Link href={programsPath}>{t("countryDetail.viewAllPrograms")}<ArrowUpRight size={17} aria-hidden="true" /></Link></div>
        </div>
      </section>}
      {detailContentSections(editorial, lang, localePath("/contact"), ["hero", "overview"])}
    </DetailLayout>
  );
}
