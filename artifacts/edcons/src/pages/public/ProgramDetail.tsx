import { FullProgramPrices } from "@/components/catalog/FullProgramPrices";
import type { FullProgramFees } from "@/lib/programFullFees";
import { DetailLayout } from "./DetailLayout";
import { programAdmissionsOpen } from "@/lib/programAdmissions";
import { lazy, Suspense, useEffect, useContext, useState } from "react";
import { DetailPreviewContext } from "./DetailPreviewContext";
import { Link, useLocation } from "wouter";
import { useI18n } from "@/hooks/use-i18n";
import { useSeo } from "@/hooks/use-seo";
import { SITE_NAME, SITE_URL, useJsonLd } from "@/hooks/use-json-ld";
import { Button } from "@/components/ui/button";
import { DetailBreadcrumbs, DetailFacts, DetailHeading, DetailIdentity, DetailPrice } from "./DetailEditorial";
import { boundDetailContent, detailContentAddon, detailContentIntro, detailContentNavigation, detailContentSections, detailContentTitle, DetailHeroMedia, DetailMobileActions, detailHeroSection, detailHeroStyle } from "./DetailContentSections";
import type { CityProgramCardData } from "./CityProgramCards";
import { DeferredBelowFold } from "./DeferredBelowFold";
import { detailCopy, detailMoney, displayTuition, durationIsAmbiguous, localDetailPath, splitRequirements, tuitionOffer, type DetailTuition } from "./detailPresentation";
import { detailContentPresentationOverrides, detailDisplayTerm, resolveDetailTemplateContent } from "@/lib/website/detailContentContract";
import { detailTemplateVariableValues } from "./detailTemplateVariables";
import { usePublicDetailPayload } from "./publicDetailQuery";
import { DetailPageSkeleton } from "@/components/public/PublicAsyncFeedback";
import { languageCourseNavigationLabel } from "./LanguageCourseBanner";

import { ArrowLeft, BookOpen, ArrowUpRight, Building2, GraduationCap, Clock3, Languages, MapPin, CalendarDays, FileText, Wallet } from "lucide-react";

type ProgramDetailPayload = {
  editorial?: unknown;
  data: FullProgramFees & {
    id: number;
    isActive?: boolean;
    tuition?: DetailTuition | null;
    countryPath?: string | null;
    cityPath?: string | null;
    name: string;
    description: string | null;
    degree: string | null;
    field: string | null;
    language: string | null;
    duration: string | null;
    tuitionFee: number | null;
    discountedFee: number | null;
    scholarship: number | null;
    applicationFee: number | null;
    currency: string | null;
    priceValidity?: "current" | "upcoming" | "expired";
    intakes: string | null;
    requirements: string | null;
    refundProcess: string | null;
    enrollmentFee: number | null;
    advancedFee: number | null;
    depositFee: number | null;
    languageFee: number | null;
    feeType: string | null;
    quota: number | null;
    fallbackUsed: boolean;
    canonicalPath: string;
    universityId: number;
    universityIsActive?: boolean;
    universityName: string;
    universityCountry: string;
    universityCity: string | null;
    universityType: string | null;
    universityWebsite: string | null;
    universityDescription: string | null;
    universityAddress: string | null;
    universityLogoUrl: string | null;
    universityPath: string;
  };
  intakes: Array<{
    id: string;
    intakeKey: string;
    academicYear: number;
    startsOn: string | null;
    applicationDeadlineAt: string | null;
    capacityStatus: string;
    deliveryMode: string;
    campusName: string | null;
    campusCountryCode: string | null;
    publicAddress: string | null;
  }>;
  prices: Array<{
    id: string;
    componentType: string;
    amountMinor: string;
    currencyCode: string;
    frequency: string;
  }>;
  related: Array<CityProgramCardData & {
    id: number;
    name: string;
    degree: string | null;
    field: string | null;
    duration: string | null;
    language: string | null;
    tuitionFee: number | null;
    discountedFee: number | null;
    currency: string | null;
    universityName: string;
    universityCountry: string;
    universityCity: string | null;
    canonicalPath: string;
  }>;
  meta: {
    canonicalPath: string;
    requestedPathIsCanonical: boolean;
    indexable: boolean;
    alternatePaths: Record<string, string>;
    relatedPolicy: "PUBLISHED_INDEXABLE_ONLY" | "LEGACY_UNGATED";
  };
};

const CityProgramCards = lazy(() => import("./CityProgramCards").then(module => ({ default: module.CityProgramCards })));
const PublicProgramApplicationDialog = lazy(() => import("./PublicProgramApplicationDialog"));

type ProgramFeeDisplayItem = {
  id: string;
  componentType: string;
  amount: string;
  numericAmount: number | null;
  currency: string | null;
  frequency: string | null;
  verified: boolean;
  isFree: boolean;
};

function localizedDate(value: string | null, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

function minorAmount(value: string, currency: string): number | null {
  const amountMinor = Number(value);
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0 || !detailMoney(0, currency, "en")) return null;
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  if (typeof digits !== "number") return null;
  return amountMinor / (10 ** digits);
}

function feeComponentLabel(componentType: string, t: (key: string) => string): string {
  switch (componentType.toUpperCase()) {
    case "TUITION": return t("courseFinderPage.tuitionFee");
    case "DISCOUNTED_TUITION":
    case "DISCOUNTED_FEE": return t("catalogDetail.discountedFee");
    case "DEPOSIT":
    case "DEPOSIT_FEE": return t("catalogDetail.deposit");
    case "APPLICATION":
    case "APPLICATION_FEE": return t("catalogDetail.applicationFee");
    case "ENROLMENT":
    case "ENROLMENT_FEE":
    case "ENROLLMENT":
    case "ENROLLMENT_FEE": return t("catalogDetail.enrollmentFee");
    case "ADVANCE":
    case "ADVANCED_FEE":
    case "ADVANCE_FEE": return t("catalogDetail.advancedFee");
    case "SERVICE":
    case "SERVICE_FEE": return t("catalogDetail.serviceFee");
    case "LANGUAGE":
    case "LANGUAGE_FEE": return t("catalogDetail.languageFee");
    case "SCHOLARSHIP":
    case "DISCOUNT": return t("courseFinderPage.scholarship");
    default: return componentType.replaceAll("_", " ").toLowerCase().replace(/(^|\s)\S/g, value => value.toUpperCase());
  }
}

function feeComponentKey(componentType: string): string {
  switch (componentType.toUpperCase()) {
    case "TUITION": return "tuition";
    case "DISCOUNTED_TUITION":
    case "DISCOUNTED_FEE": return "discounted";
    case "APPLICATION":
    case "APPLICATION_FEE": return "application";
    case "ENROLMENT":
    case "ENROLMENT_FEE":
    case "ENROLLMENT":
    case "ENROLLMENT_FEE": return "enrollment";
    case "DEPOSIT":
    case "DEPOSIT_FEE": return "deposit";
    case "ADVANCE":
    case "ADVANCED_FEE":
    case "ADVANCE_FEE": return "advance";
    case "SERVICE":
    case "SERVICE_FEE": return "service";
    case "LANGUAGE":
    case "LANGUAGE_FEE": return "language";
    case "SCHOLARSHIP":
    case "DISCOUNT": return "scholarship";
    default: return componentType.toUpperCase();
  }
}

export default function ProgramDetail({ routeKey }: { routeKey: string }) {
  const preview = useContext(DetailPreviewContext);
  const { t, lang, localePath } = useI18n();
  const [, setLocation] = useLocation();
  const detail = usePublicDetailPayload<ProgramDetailPayload>({
    kind: "program",
    identity: routeKey,
    locale: lang,
    preview: Boolean(preview),
    previewPayload: preview?.payload as ProgramDetailPayload | undefined,
  });
  const payload = detail.payload;
  const loading = detail.loading;
  const error = detail.error;
  const program = payload?.data;
  const boundEditorial = boundDetailContent(payload?.editorial, "program", program?.id, lang);
  const editorial = resolveDetailTemplateContent(boundEditorial, detailTemplateVariableValues("program", payload, lang, boundEditorial));
  const localizedCatalogReady = lang === "en" || !program?.fallbackUsed;
  const displayTerm = (value: string | null | undefined) => detailDisplayTerm(editorial, value, value ?? "");
  const displayName = displayTerm(program?.name);
  const displayDegree = displayTerm(program?.degree);
  const displayField = displayTerm(program?.field);
  const displayLanguage = displayTerm(program?.language);
  const displayDuration = displayTerm(program?.duration);
  const displayUniversity = displayTerm(program?.universityName);
  const displayCountry = displayTerm(program?.universityCountry);
  const displayCity = displayTerm(program?.universityCity);
  const localizedDescription = localizedCatalogReady ? program?.description : null;
  const localizedRequirements = localizedCatalogReady ? program?.requirements : null;
  const localizedRefundProcess = localizedCatalogReady ? program?.refundProcess : null;
  const tuition = program ? displayTuition(program, lang) : null;
  const copy = detailCopy(lang);
  const [applicationOpen, setApplicationOpen] = useState(false);

  useSeo({
    title: editorial?.seo?.title || displayName || t("programs.programDetails"),
    description: editorial?.seo?.description || localizedDescription || [displayDegree, displayField, displayUniversity].filter(Boolean).join(" · ") || t("programs.subtitle"),
    ogTitle: editorial?.seo?.ogTitle,
    ogDescription: editorial?.seo?.ogDescription,
    twitterTitle: editorial?.seo?.twitterTitle,
    twitterDescription: editorial?.seo?.twitterDescription,
    canonical: program ? `${SITE_URL}${program.canonicalPath}` : undefined,
    noindex: error || !payload?.meta.indexable,
    lang,
    alternates: payload?.meta.alternatePaths,
  });
  useJsonLd(program ? [
    {
      "@context": "https://schema.org",
      "@type": "Course",
      "@id": `${SITE_URL}${program.canonicalPath}#course`,
      name: displayName,
      description: editorial?.seo?.description || localizedDescription || undefined,
      url: `${SITE_URL}${program.canonicalPath}`,
      provider: {
        "@type": "CollegeOrUniversity",
        name: displayUniversity,
        url: `${SITE_URL}${program.universityPath}`,
        address: {
          "@type": "PostalAddress",
          addressLocality: displayCity || undefined,
          addressCountry: displayCountry,
        },
      },
      inLanguage: displayLanguage || undefined,
      timeRequired: displayDuration || undefined,
      offers: tuitionOffer(tuition, programAdmissionsOpen(program)),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE_NAME, item: SITE_URL },
        { "@type": "ListItem", position: 2, name: t("nav.programs"), item: `${SITE_URL}${localePath("/programs")}` },
        { "@type": "ListItem", position: 3, name: displayName, item: `${SITE_URL}${program.canonicalPath}` },
      ],
    },
  ] : []);

  useEffect(() => {
    if (!preview && payload && !payload.meta.requestedPathIsCanonical) {
      setLocation(payload.meta.canonicalPath, { replace: true });
    }
  }, [payload, preview, setLocation]);

  if (loading) {
    return <DetailPageSkeleton label={t("common.loading")} compact />;
  }

  if (error || !program || !payload) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-32 text-center">
        <BookOpen className="mx-auto mb-5 h-14 w-14 text-muted-foreground/40" />
        <h1 className="text-2xl font-bold">{t("programs.noResults")}</h1>
        <p className="mt-2 text-muted-foreground">{t("programs.noResultsDesc")}</p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          {error ? <Button type="button" onClick={() => void detail.retry()}>{t("common.retry")}</Button> : null}
          <Button asChild variant="outline" className="rounded-full"><Link href={localePath("/programs")}><ArrowLeft className="mr-2 h-4 w-4" />{t("countryDetail.viewAllPrograms")}</Link></Button>
        </div>
      </div>
    );
  }

  const visiblePrices = payload.prices;
  const { requirements, metadata } = splitRequirements(localizedRequirements, { canonicalPath: program.canonicalPath, id: program.id });
  const hasEditorialRequirements = detailContentTitle(editorial, "requirements", "") !== "";
  const countryPath = localDetailPath(program.countryPath), cityPath = localDetailPath(program.cityPath);
  const freeFeeLabel = t("catalogDetail.free");
  const publicFeeDefinitions = [
    { key: "discounted", componentType: "DISCOUNTED_TUITION", value: program.discountedFee },
    { key: "tuition", componentType: "TUITION", value: program.tuitionFee },
    { key: "application", componentType: "APPLICATION_FEE", value: program.applicationFee },
    { key: "enrollment", componentType: "ENROLMENT_FEE", value: program.enrollmentFee },
    { key: "deposit", componentType: "DEPOSIT_FEE", value: program.depositFee },
    { key: "advance", componentType: "ADVANCED_FEE", value: program.advancedFee },
    { key: "language", componentType: "LANGUAGE_FEE", value: program.languageFee },
  ];
  const verifiedFeeItems: ProgramFeeDisplayItem[] = visiblePrices.map(price => {
    const numericAmount = minorAmount(price.amountMinor, price.currencyCode);
    const isFree = numericAmount == null || numericAmount === 0;
    return {
      id: price.id,
      componentType: price.componentType,
      amount: isFree ? freeFeeLabel : detailMoney(numericAmount, price.currencyCode, lang) || freeFeeLabel,
      numericAmount,
      currency: price.currencyCode,
      frequency: price.frequency,
      verified: true,
      isFree,
    };
  });
  const standardFeeKeys = new Set(publicFeeDefinitions.map(item => item.key));
  const excludedFeeKeys = new Set(["scholarship", "service"]);
  const standardFeeItems = publicFeeDefinitions.flatMap<ProgramFeeDisplayItem>(item => {
    const verified = verifiedFeeItems.filter(price => feeComponentKey(price.componentType) === item.key && (item.key !== "discounted" || !price.isFree));
    if (verified.length > 0) return verified;
    if (item.key === "discounted" && (item.value == null || item.value <= 0)) return [];
    if (program.priceValidity === "upcoming" || program.priceValidity === "expired") {
      return [{
        id: `catalogue-${item.key}`, componentType: item.componentType, amount: t("studentWishlist.feeNotSpecified"),
        numericAmount: null, currency: null, frequency: null, verified: false, isFree: false,
      }];
    }
    const isFree = item.value == null || item.value <= 0;
    return [{
      id: `catalogue-${item.key}`,
      componentType: item.componentType,
      amount: isFree ? freeFeeLabel : detailMoney(item.value, program.currency, lang) || freeFeeLabel,
      numericAmount: isFree ? 0 : item.value,
      currency: program.currency,
      frequency: null,
      verified: false,
      isFree,
    }];
  });
  const additionalVerifiedFeeItems = verifiedFeeItems.filter(item => {
    const key = feeComponentKey(item.componentType);
    return !standardFeeKeys.has(key) && !excludedFeeKeys.has(key);
  });
  const feeItems = [...standardFeeItems, ...additionalVerifiedFeeItems];
  const discountedFeeIndex = feeItems.findIndex(item => feeComponentKey(item.componentType) === "discounted");
  const heroPrimaryFeeIndex = discountedFeeIndex >= 0
    ? discountedFeeIndex
    : feeItems.findIndex(item => feeComponentKey(item.componentType) === "tuition");
  const heroPrimaryFee = heroPrimaryFeeIndex >= 0 ? feeItems[heroPrimaryFeeIndex] : null;
  const heroPrimaryFeeLabel = heroPrimaryFee ? feeComponentLabel(heroPrimaryFee.componentType, t) : t("courseFinderPage.tuitionFee");
  const heroPrimaryTuition: DetailTuition | null = heroPrimaryFee && heroPrimaryFee.numericAmount != null && heroPrimaryFee.currency
    ? {
        amount: heroPrimaryFee.numericAmount,
        currency: heroPrimaryFee.currency,
        verified: heroPrimaryFee.verified,
        source: heroPrimaryFee.verified ? "verified" : "legacy",
        frequency: heroPrimaryFee.frequency,
      }
    : tuition;
  const heroFeeItems = feeItems.filter((_, index) => index !== heroPrimaryFeeIndex).slice(0, 4);
  const campuses = [...new Set(payload.intakes.map(intake => intake.campusName).filter(Boolean))].join(" · ");
  const institutionLocation = <>{cityPath ? <Link href={cityPath}>{displayCity}</Link> : displayCity}{displayCity && " · "}{countryPath ? <Link href={countryPath}>{displayCountry}</Link> : displayCountry}</>;
  const heroSection = detailHeroSection(editorial);
  const hero = heroSection?.hero;
  const primaryCtaLabel = hero?.primaryCtaLabel || t("courseFinderPage.apply");
  const secondaryCtaHref = hero?.secondaryCtaHref || localePath("/contact");
  const secondaryCtaLabel = hero?.secondaryCtaLabel || t("countryDetail.talkToAdvisor");
  const apply = programAdmissionsOpen(program)
    ? <button type="button" onClick={() => setApplicationOpen(true)}>{primaryCtaLabel}<ArrowUpRight size={17} aria-hidden="true" /></button>
    : <button disabled>{t("courseFinderPage.apply")} · {t("common.inactive")}</button>;

  return (
    <DetailLayout kind="program" sectionOrder={editorial?.sectionOrder} sectionPresentation={detailContentPresentationOverrides(editorial)}>
      <section data-detail-section="hero">
        <div className="detail-hero" style={detailHeroStyle(editorial)}>
          <DetailHeroMedia content={editorial} />
          <div className="detail-wrap detail-hero-top"><DetailBreadcrumbs label={copy.catalogue} items={[
            { label: t("nav.programs"), path: localePath("/programs") },
            { label: displayCountry, path: countryPath },
            { label: displayCity, path: cityPath },
            { label: displayUniversity, path: program.universityPath },
            { label: displayName },
          ]} /></div>
          <div className="detail-wrap detail-hero-main detail-program-hero-grid">
            <div className="detail-hero-content">
              <div className="detail-identity">
                <DetailIdentity src={program.universityLogoUrl} name={displayUniversity} />
                <Link className="detail-eyebrow detail-hero-link detail-program-institution-slogan" href={program.universityPath}>{displayUniversity}<ArrowUpRight size={17} aria-hidden="true" /></Link>
              </div>
              <p className="detail-eyebrow">{hero?.eyebrow || copy.program}</p>
              <h1>{heroSection?.title || displayName}</h1>
              <p className="detail-hero-lead detail-icon-line"><MapPin size={18} aria-hidden="true" /><span>{institutionLocation}</span></p>
              {heroSection?.body && <p className="detail-hero-lead">{heroSection.body}</p>}
              <div className="detail-meta-pills">
                {displayDegree && <span className="detail-meta-pill"><GraduationCap size={15} aria-hidden="true" />{displayDegree}</span>}
                {displayField && <span className="detail-meta-pill"><BookOpen size={15} aria-hidden="true" />{displayField}</span>}
              </div>
            </div>
            <aside className="detail-hero-card" aria-label={heroPrimaryFeeLabel}>
              <p className="detail-eyebrow detail-icon-line"><Wallet size={16} aria-hidden="true" />{heroPrimaryFeeLabel}</p>
              <DetailPrice tuition={heroPrimaryTuition} locale={lang} verifiedLabel={t("catalogDetail.verifiedPrice")} />
              <dl className="detail-hero-fees">{heroFeeItems.map(item => <div key={`hero-${item.id}`} className={item.isFree ? "is-free" : undefined}>
                <dt>{feeComponentLabel(item.componentType, t)}</dt>
                <dd>{item.amount}</dd>
              </div>)}</dl>
              <div className="detail-actions">{apply}</div>
              <div className="detail-actions"><a href={secondaryCtaHref} className="is-secondary" {...(secondaryCtaHref.startsWith("https:") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{secondaryCtaLabel}</a></div>
            </aside>
          </div>
        </div>
        <div className="detail-factbar"><div className="detail-wrap">
          <DetailFacts items={[
            { label: t("courseFinderPage.degree"), value: displayDegree, icon: <GraduationCap size={18} aria-hidden="true" /> },
            { label: durationIsAmbiguous(program.duration) ? copy.durationAsListed : t("courseFinderPage.duration"), value: displayDuration, icon: <Clock3 size={18} aria-hidden="true" /> },
            { label: t("courseFinderPage.language"), value: displayLanguage, icon: <Languages size={18} aria-hidden="true" /> },
            { label: campuses ? copy.campus : copy.institutionLocation, value: campuses || institutionLocation, icon: <MapPin size={18} aria-hidden="true" /> },
          ]} />
        </div></div>
        {detailContentAddon(editorial, "hero", lang, localePath("/contact"))}
      </section>
      <nav data-detail-section="navigation" className="detail-nav" aria-label={detailContentTitle(editorial, "navigation", t("programs.programDetails"))}>
        <div className="detail-wrap">
          <a href="#overview">{copy.overview}</a>
          <a href="#language-courses">{languageCourseNavigationLabel(lang)}</a>
          {(requirements.length > 0 || hasEditorialRequirements) && <a href="#requirements">{t("programs.requirements")}</a>}
          {payload.intakes.length > 0 && <a href="#intakes">{t("catalogDetail.availableIntakes")}</a>}
          <a href="#fees">{t("courseFinderPage.tuitionFee")}</a>
          {localizedRefundProcess?.trim() && <a href="#refund-process">{t("catalogDetail.refundProcess")}</a>}
          {detailContentNavigation(editorial)}
          {payload.related.length > 0 && <a href="#related">{t("catalogDetail.relatedPrograms")}</a>}
        </div>
      </nav>
      <section data-detail-section="overview" id="overview" className="detail-section detail-program-overview">
        <div className="detail-wrap">
          <DetailHeading number="01" eyebrow={copy.program} title={copy.overview} locale={lang} />
          <div className="detail-split detail-program-overview-grid">
            <div className="detail-program-story">
              {localizedDescription ? <p className="detail-prose detail-snapshot">{localizedDescription}</p> : <DetailFacts items={[
                { label: t("courseFinderPage.degree"), value: displayDegree },
                { label: t("courseFinderPage.field"), value: displayField },
                { label: t("courseFinderPage.language"), value: displayLanguage },
              ]} />}
              {durationIsAmbiguous(program.duration) && <p className="detail-provenance">{copy.durationNote}</p>}
            </div>
            <aside className="detail-program-profile">
              <p className="detail-eyebrow">{copy.courseInformation}</p>
              <dl className="detail-keylines">
                <div><dt><Building2 size={17} aria-hidden="true" />{copy.institution}</dt><dd><Link href={program.universityPath}>{displayUniversity}</Link></dd></div>
                <div><dt><MapPin size={17} aria-hidden="true" />{copy.institutionLocation}</dt><dd>{institutionLocation}</dd></div>
                {metadata.map((item, index) => <div key={index}><dt><BookOpen size={17} aria-hidden="true" />{copy[item.key]}</dt><dd>{item.value}</dd></div>)}
              </dl>
              {metadata.length > 0 && <p className="detail-provenance">{copy.catalogueNote}</p>}
            </aside>
          </div>
          {detailContentAddon(editorial, "overview", lang, localePath("/contact"))}
        </div>
      </section>
      {(requirements.length > 0 || hasEditorialRequirements) && <section data-detail-section="requirements" id="requirements" className="detail-section is-sky detail-program-requirements">
        <div className="detail-wrap detail-split detail-program-requirements-grid">
          <DetailHeading number="02" eyebrow={copy.program} title={t("programs.requirements")} locale={lang} />
          {requirements.length > 0 && <ul className="detail-program-points">{requirements.map((item, index) => <li key={index}><FileText size={20} aria-hidden="true" /><span>{item}</span></li>)}</ul>}
          {detailContentAddon(editorial, "requirements", lang, localePath("/contact"))}
        </div>
      </section>}
      {payload.intakes.length > 0 && <section data-detail-section="intakes" id="intakes" className="detail-section is-sand">
        <div className="detail-wrap">
          <DetailHeading number="03" eyebrow={copy.program} title={detailContentTitle(editorial, "intakes", t("catalogDetail.availableIntakes"))} locale={lang} />
          {detailContentIntro(editorial, "intakes")}
          <div className="detail-grid">{payload.intakes.map(intake => <article key={intake.id} className="detail-intake">
            <p className="detail-eyebrow detail-icon-line"><CalendarDays size={17} aria-hidden="true" />{intake.academicYear}</p><h3>{intake.intakeKey}</h3>
            <span className="detail-pill">{t(`catalogDetail.capacity${intake.capacityStatus.charAt(0) + intake.capacityStatus.slice(1).toLowerCase()}`)}</span>
            <dl className="detail-keylines">
              <div><dt>{copy.mode}</dt><dd>{t(`catalogDetail.delivery${intake.deliveryMode === "ON_CAMPUS" ? "OnCampus" : intake.deliveryMode.charAt(0) + intake.deliveryMode.slice(1).toLowerCase()}`)}</dd></div>
              {intake.campusName && <div><dt>{copy.campus}</dt><dd>{intake.campusName}{intake.publicAddress && <><br />{intake.publicAddress}</>}</dd></div>}
              {localizedDate(intake.startsOn, lang) && <div><dt>{t("common.date")}</dt><dd>{localizedDate(intake.startsOn, lang)}</dd></div>}
              {localizedDate(intake.applicationDeadlineAt, lang) && <div><dt>{t("studentJourney.deadline")}</dt><dd>{localizedDate(intake.applicationDeadlineAt, lang)}</dd></div>}
            </dl>
          </article>)}</div>
        </div>
      </section>}
      <section data-detail-section="fees" id="fees" className="detail-section is-sky detail-program-fees">
        <div className="detail-wrap detail-split detail-program-fees-grid">
          <div><DetailHeading number="04" eyebrow={copy.program} title={detailContentTitle(editorial, "fees", t("courseFinderPage.tuitionFee"))} locale={lang} />{detailContentIntro(editorial, "fees")}{feeItems.some(item => item.verified) && <p className="detail-provenance">{copy.priceBasis}</p>}</div>
          <div className="detail-fee-panel">
            <FullProgramPrices program={program} />
            <dl className="detail-fee-list">{feeItems.map((item, index) => <div key={item.id} className={[index === 0 ? "is-primary" : "", item.isFree ? "is-free" : ""].filter(Boolean).join(" ") || undefined}>
              <dt>{feeComponentLabel(item.componentType, t)}</dt>
              <dd><strong>{item.amount}</strong></dd>
            </div>)}</dl>
          </div>
        </div>
      </section>
      {localizedRefundProcess?.trim() && <section data-detail-section="refund-process" id="refund-process" className="detail-section is-sand detail-program-refund">
        <div className="detail-wrap detail-split">
          <DetailHeading number="05" eyebrow={copy.program} title={t("catalogDetail.refundProcess")} locale={lang} />
          <div className="detail-prose whitespace-pre-line">{localizedRefundProcess}</div>
        </div>
      </section>}
      {payload.related.length > 0 && <section data-detail-section="related" id="related" className="detail-section">
        <div className="detail-wrap">
          <DetailHeading number="06" eyebrow={copy.studyOptions} title={t("catalogDetail.relatedPrograms")} locale={lang} />
          {detailContentIntro(editorial, "related")}
          <DeferredBelowFold><Suspense fallback={<div className="h-72 animate-pulse rounded-3xl bg-secondary" />}><CityProgramCards key={`${program.id}:${lang}`} programs={payload.related} /></Suspense></DeferredBelowFold>
        </div>
      </section>}
      {detailContentSections(editorial, lang, localePath("/contact"), ["hero", "overview", "requirements"])}
      <DetailMobileActions data-detail-section="mobileActions">{apply}<Link className="is-secondary" href={localePath("/contact")}>{t("countryDetail.talkToAdvisor")}</Link></DetailMobileActions>
      {applicationOpen ? <Suspense fallback={null}>
        <PublicProgramApplicationDialog open onClose={() => setApplicationOpen(false)} program={program} />
      </Suspense> : null}
    </DetailLayout>
  );
}
