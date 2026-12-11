import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sanitizePublicHtmlContent, sanitizePublicRichText } from "../src/lib/publicHtmlSanitizer";
import { websitePageStructuredData } from "@workspace/api-zod/website-source-page";
import { catalogueCount, DETAIL_COPY, detailCopy, detailMoney, displayTuition, durationIsAmbiguous, localizedCityName, localizedCountryName, localizedDegreeName, localizedInstitutionName, localizedLanguageNames, localizedUniversityType, splitRequirements, localDetailPath, tuitionOffer } from "../src/pages/public/detailPresentation";
import { SUPPORTED_LANGUAGES } from "../src/lib/i18n";
import { defaultDetailLayout, parseDetailLayout } from "../src/lib/website/detailLayoutContract";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { DetailBreadcrumbs, DetailFacts, DetailIdentity, DetailImage, DetailPrice } from "../src/pages/public/DetailEditorial";
import { I18nContext, type I18nContextValue } from "../src/lib/i18n/use-i18n-context";
import { PublicProgramCard, type PublicProgramCardData, type PublicProgramCardProps } from "../src/pages/public/PublicProgramCard";
import { CityProgramCards, type CityProgramCardData } from "../src/pages/public/CityProgramCards";
import { detailProgramQuery, emptyProgramSelection, programPageNumbers, universityProgramQuery } from "../src/pages/public/universityProgramQuery";

const program = readFileSync(new URL("../src/pages/public/ProgramDetail.tsx", import.meta.url), "utf8");
const university = readFileSync(new URL("../src/pages/public/UniversityDetail.tsx", import.meta.url), "utf8");
const countries = readFileSync(new URL("../src/pages/public/Countries.tsx", import.meta.url), "utf8");
const country = readFileSync(new URL("../src/pages/public/CountryDetail.tsx", import.meta.url), "utf8");
const city = readFileSync(new URL("../src/pages/public/CityDetail.tsx", import.meta.url), "utf8");
const publicPage = readFileSync(new URL("../src/pages/public/PublicPage.tsx", import.meta.url), "utf8");
const pageEditor = readFileSync(new URL("../src/pages/admin/website/PageEditor.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const blockTypes = readFileSync(new URL("../src/lib/website/blockTypes.ts", import.meta.url), "utf8");
const editorial = readFileSync(new URL("../src/pages/public/DetailEditorial.tsx", import.meta.url), "utf8");
const detailContentSections = readFileSync(new URL("../src/pages/public/DetailContentSections.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/pages/public/detailEditorial.css", import.meta.url), "utf8");
const layout = readFileSync(new URL("../src/pages/public/DetailLayout.tsx", import.meta.url), "utf8");
const languageCourseBanner = readFileSync(new URL("../src/pages/public/LanguageCourseBanner.tsx", import.meta.url), "utf8");
const programs = readFileSync(new URL("../src/pages/public/Programs.tsx", import.meta.url), "utf8");
const programApplicationDialog = readFileSync(new URL("../src/pages/public/PublicProgramApplicationDialog.tsx", import.meta.url), "utf8");
const programCard = readFileSync(new URL("../src/pages/public/PublicProgramCard.tsx", import.meta.url), "utf8");
const programFilters = readFileSync(new URL("../src/pages/public/PublicProgramFilters.tsx", import.meta.url), "utf8");
const universityBrowser = readFileSync(new URL("../src/pages/public/UniversityProgramBrowser.tsx", import.meta.url), "utf8");
const programDialog = readFileSync(new URL("../src/pages/public/PublicProgramDetailDialog.tsx", import.meta.url), "utf8");
const cityProgramCards = readFileSync(new URL("../src/pages/public/CityProgramCards.tsx", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
const publicLayout = readFileSync(new URL("../src/components/layout/PublicLayout.tsx", import.meta.url), "utf8");
const publicDetailQuery = readFileSync(new URL("../src/pages/public/publicDetailQuery.ts", import.meta.url), "utf8");
const publicAsyncFeedback = readFileSync(new URL("../src/components/public/PublicAsyncFeedback.tsx", import.meta.url), "utf8");
const cookieBanner = readFileSync(new URL("../src/components/CookieBanner.tsx", import.meta.url), "utf8");
const bootstrap = readFileSync(new URL("../public/bootstrap.js", import.meta.url), "utf8");
const indexCss = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const jsonLdHook = readFileSync(new URL("../src/hooks/use-json-ld.ts", import.meta.url), "utf8");
const seoHook = readFileSync(new URL("../src/hooks/use-seo.ts", import.meta.url), "utf8");

test("detail sections collapse safely across tablet and mobile layouts", () => {
  assert.match(css, /\.detail-editorial-gallery \{ display: grid; grid-template-columns: minmax\(0, 1\.55fr\) minmax\(260px, \.85fr\); grid-template-rows: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 1050px\)[\s\S]*\.detail-editorial-gallery \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.detail-city-coverstrip \{ grid-template-columns: repeat\(auto-fit, minmax\(140px, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.detail-country-stats \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.detail-facts \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.detail-editorial-gallery,[\s\S]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(programCard, /grid grid-cols-1 min-\[420px\]:grid-cols-2 sm:grid-cols-3/);
});

test("gallery and student story use the governed editorial presentation", () => {
  assert.match(detailContentSections, /filter\(image => !failed\.includes\(image\.src\)\)\.slice\(0, 3\)/);
  assert.doesNotMatch(detailContentSections, /<figcaption>/);
  assert.match(detailContentSections, /section\.key === "studentStory"/);
  assert.match(detailContentSections, /detail-story-quote/);
  assert.match(detailContentSections, /<blockquote/);
  assert.match(css, /\.detail-story-copy p/);
});

test("the shared language banner features English first", () => {
  const english = languageCourseBanner.indexOf('{ name: "Free English Course"');
  const turkish = languageCourseBanner.indexOf('{ name: "Free Turkish Course"');
  assert.ok(english >= 0 && turkish > english);
});

const cardFixture: PublicProgramCardData = {
  id: 145792, name: "Source program", canonicalPath: "/en/programs/source-program-145792",
  universityName: "Source institution", universityPath: "/en/universities/source-institution-1563",
  degree: "Master", field: "Engineering", language: "English", duration: "12 months",
  universityCity: "Source city", universityCountry: "Source country",
  tuitionFee: 50000, discountedFee: 40000, scholarship: 30000, depositFee: 20000, languageFee: 10000,
  currency: "GBP", feeType: "YEAR", intakes: "LEGACY_INTAKE_MUST_NOT_LEAK",
};

function renderProgramCard(props: Partial<PublicProgramCardProps> = {}): string {
  return renderPublicElement(createElement(PublicProgramCard, { program: cardFixture, index: 0, ...props }));
}

function renderPublicElement(element: React.ReactElement, locale: I18nContextValue["lang"] = "en"): string {
  const isRTL = ["ar", "fa", "ur"].includes(locale);
  const context: I18nContextValue = {
    lang: locale, setLang: () => {}, t: (key, params) => [key, ...Object.values(params ?? {})].join(" "), dir: isRTL ? "rtl" : "ltr", isRTL,
    localePath: path => `/${locale}${path}`,
  };
  // tsx's classic JSX transform needs the binding that Vite supplies automatically.
  const previousReact = Reflect.get(globalThis, "React");
  const hadReact = Object.hasOwn(globalThis, "React");
  Reflect.set(globalThis, "React", React);
  try {
    return renderToStaticMarkup(createElement(I18nContext.Provider, { value: context },
      createElement(Router, { ssrPath: `/${locale}/universities/source-institution-1563` }, element)));
  } finally {
    if (hadReact) Reflect.set(globalThis, "React", previousReact);
    else Reflect.deleteProperty(globalThis, "React");
  }
}

test("program information architecture stays data-bound", () => {
  for (const anchor of ["overview", "requirements", "intakes", "fees", "related"]) {
    assert.match(program, new RegExp(`(?:href=\\"#${anchor}\\"|id=\\"${anchor}\\")`));
  }
  assert.match(program, /const visiblePrices = payload\.prices/);
  assert.match(program, /applicationDeadlineAt/);
  assert.match(program, /PUBLISHED_INDEXABLE_ONLY/);
  assert.doesNotMatch(program, /Fenerbahçe|3000|30 Nov 2026|unsplash/i);
  assert.doesNotMatch(program, /dangerouslySetInnerHTML/);
  assert.match(program, /title=\{t\("catalogDetail\.relatedPrograms"\)\}/);
  assert.doesNotMatch(program, /detailContentTitle\(editorial, "related"/);
});

test("program discovery keeps initial cards bounded and defers optional facets", () => {
  assert.match(programs, /const PUBLIC_PROGRAM_PAGE_SIZE = 12/);
  assert.match(programs, /params\.set\("limit", String\(PUBLIC_PROGRAM_PAGE_SIZE\)\)/);
  assert.match(programs, /if \(!hasLoadedInitialPrograms \|\| !nationalityContextReady\) return/);
  assert.match(programs, /setHasLoadedInitialPrograms\(true\)/);
});

test("first-visit cookie consent is present in the initial client render", () => {
  assert.match(cookieBanner, /useState\(\(\) => !getConsent\(\)\)/);
  assert.doesNotMatch(cookieBanner, /useEffect\s*\(/);
  assert.match(cookieBanner, /classList\.add\("cookie-consent-known"\)/);
  assert.match(bootstrap, /data-cookie-consent-choice/);
  assert.match(indexCss, /\.cookie-consent-known \.public-consent-shell/);
});

test("university template keeps overview, facts and governed programs connected", () => {
  for (const anchor of ["overview", "facts", "programs"]) {
    assert.match(university, new RegExp(`(?:href=\\"#${anchor}\\"|id=\\"${anchor}\\")`));
  }
  assert.match(university, /payload\.meta\.programCount/);
  assert.match(university, /payload\.meta\.degreeLevels/);
  assert.match(university, /payload\.meta\.degreeLevelCounts/);
  assert.match(university, /detail-program-level-counts/);
  assert.match(university, /\.\.\.\(payload\.meta\.degreeLevels \?\? \[\]\), \.\.\.payload\.programs\.map/);
  assert.match(university, /normalizeDegreeLevel/);
  assert.match(university, /programLinkPolicy/);
  assert.match(university, /rel="noopener noreferrer"/);
  assert.doesNotMatch(university, /Fenerbahçe|YÖK|ICEF|example\.com/i);
  assert.doesNotMatch(university, /dangerouslySetInnerHTML/);
});

test("university template preserves hero contrast and a usable editorial measure", () => {
  assert.match(css, /\[data-detail-section="hero"\][\s\S]*\.detail-identity \.detail-eyebrow[\s\S]*color: var\(--detail-hero-text, #fff\)/);
  assert.match(css, /\.detail-hero \.detail-breadcrumbs, \.detail-hero \.detail-breadcrumbs a \{[^}]*font-size: 14px;[^}]*font-weight: 800;[^}]*text-shadow:/);
  assert.match(css, /\.public-detail\.detail-program > \[data-detail-section="hero"\] \.detail-hero \.detail-hero-content > p\.detail-eyebrow \{[^}]*color: #fff !important/);
  assert.match(css, /\.detail-prose \{[^}]*max-width: 100%;/);
  assert.match(css, /\.detail-destination \.detail-editorial-intro,[\s\S]*\.detail-city \.detail-editorial-intro \{[\s\S]*max-width: calc\(100% - 76px\);/);
  assert.match(css, /\.detail-editorial-content > \.detail-editorial-intro \{ max-width: 100%; \}/);
  assert.match(css, /\.detail-destination \.detail-editorial-content > \.detail-editorial-intro,[\s\S]*\.detail-city \.detail-editorial-content > \.detail-editorial-intro \{ max-width: calc\(100% - 76px\); \}/);
  assert.match(css, /\.detail-university \.detail-editorial-content > \.detail-editorial-intro,[\s\S]*\.detail-program \.detail-editorial-content > \.detail-editorial-intro \{ max-width: 100%; \}/);
  assert.match(css, /\.detail-overview-single \.detail-snapshot \{ max-width: 100%; \}/);
  assert.match(css, /\.detail-editorial-heading h2 \{ max-width: min\(46ch, 100%\);/);
  assert.match(css, /\.detail-section-heading h2 \{[^}]*max-width: min\(46ch, 100%\);/);
  assert.match(css, /\.detail-hero-lead \{[^}]*max-width: min\(82ch, 100%\);/);
  assert.match(css, /\.detail-country-cover-claim \{ max-width: min\(48ch, 100%\);/);
  assert.match(css, /\.detail-university \.detail-split \{ grid-template-columns: minmax\(260px, \.65fr\) minmax\(0, 1\.35fr\); \}/);
  assert.match(css, /\.detail-split > \.detail-editorial-content \{ grid-column: 1 \/ -1; width: 100%; margin-inline: 0; \}/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.detail-split \{ grid-template-columns: 1fr;/);
});

test("country template renders reviewed AI hero and gallery images", () => {
  assert.match(country, /DetailHeroMedia content=\{editorial\}/);
  assert.match(country.replace(/\s+/g, " "), /detailContentSections\(editorial, lang, localePath\("\/contact"\), \["hero", "overview"\]\)/);
  assert.doesNotMatch(country.replace(/\s+/g, " "), /\["hero", "overview", "gallery"\]/);
  assert.doesNotMatch(country, /stats\.universityCount\.toLocaleString\(lang\).*detail-country-cover/);
  assert.doesNotMatch(country, /stats\.programCount\.toLocaleString\(lang\).*detail-country-cover/);
  assert.match(country, /localizedCountryName\(data\.destination\.name, data\.destination\.countryCode, lang\)/);
  assert.match(country, /ogImage: heroImage/);
});

test("country detail hero and catalogue cards use the shared high-contrast media treatment", () => {
  assert.match(country, /className="is-primary" href=\{primaryCtaHref\}/);
  assert.match(country, /kind="city" layout="media" mediaUrl=\{city\.heroImageUrl\}/);
  assert.match(country, /kind="university"[\s\S]*layout="media" mediaFit="contain"/);
  assert.match(editorial, /layout\?: "standard" \| "media"/);
  assert.match(css, /\.detail-country-cover \.detail-hero-top \.detail-breadcrumbs,[\s\S]*font-weight: 800/);
  assert.match(css, /\.detail-country-cover-foot a\.is-primary/);
  assert.match(css, /\.detail-country-cover h1,[^}]*margin: 14px 0 24px/);
  assert.match(css, /\.detail-catalog-card\.has-media \.detail-card-media/);
  assert.match(css, /\.public-detail \.detail-catalog-card\.has-media \.detail-card-arrow \{[^}]*color: #fff/);
  assert.match(css, /\.public-detail \.detail-catalog-card\.has-media:is\(:hover, :focus-visible\) \.detail-card-arrow \{ color: #fff; \}/);
  assert.match(css, /\.detail-country-cover-rule \{ display: none; \}/);
  assert.match(css, /\.detail-country-cover-foot \{[^}]*padding-top: 0;[^}]*border-top: 0;/);
});

test("city and country university sections share the same logo-led media cards", () => {
  for (const source of [country, city]) {
    assert.match(source, /kind="university"[\s\S]*logoUrl=\{[^}]+\}[\s\S]*layout="media" mediaFit="contain"/);
  }
  assert.match(city, /logoUrl: string \| null/);
  assert.match(css, /\.detail-catalog-card\.has-media \{[^}]*border-radius: 24px;/);
  assert.match(css, /\.detail-catalog-card:not\(\.has-media\),/);
  assert.match(css, /\.detail-city \.detail-grid > :not\(\.has-media\),/);
  assert.match(css, /\.detail-city \[data-detail-section="universities"\] \.detail-grid > \* \{ grid-column: span 3; \}/);
  assert.match(css, /@media \(max-width: 1050px\)[\s\S]*\.detail-city \[data-detail-section="universities"\] \.detail-grid > \* \{ grid-column: span 6; \}/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.detail-city \[data-detail-section="universities"\] \.detail-grid > \* \{ grid-column: 1 \/ -1; \}/);
});

test("detail programme footer actions share the rounded CTA contract", () => {
  assert.match(city, /className="detail-actions detail-programs-footer-actions"/);
  assert.match(country, /className="detail-actions detail-programs-footer-actions"/);
  assert.match(university, /className="detail-actions detail-programs-footer-actions"/);
  assert.match(css, /\.detail-actions > a, \.detail-actions > button, \.detail-action \{[^}]*border-radius: 999px;[^}]*transition:/);
  assert.match(css, /\.detail-actions > a:hover, \.detail-actions > button:not\(:disabled\):hover, \.detail-action:hover \{[^}]*transform: translateY\(-2px\);/);
});

test("country detail boxes use the shared rounded card language", () => {
  assert.match(css, /\.detail-destination \.detail-editorial-cards article \{[\s\S]*border-radius: 18px;[\s\S]*box-shadow: var\(--detail-shadow\);/);
  assert.match(css, /\.detail-destination :is\(\.detail-snapshot, \.detail-keylines, \.detail-program-points, \.detail-program-card, \.detail-intake, \.detail-fee-panel\) \{[\s\S]*border-radius: 18px;[\s\S]*overflow: hidden;/);
  assert.match(css, /\.detail-destination \.detail-editorial-faq details \{[\s\S]*border-radius: 14px;[\s\S]*box-shadow: var\(--detail-shadow\);/);
  assert.match(css, /\.detail-destination \.detail-editorial-steps li \{[\s\S]*border-radius: 16px;[\s\S]*box-shadow: var\(--detail-shadow\);/);
  assert.match(css, /\.detail-destination \.detail-housing-strip article \{ border-radius: 18px; \}/);
  assert.doesNotMatch(css, /\.detail-destination \.detail-editorial-cards article \{ border-radius: 0; \}/);
});

test("detail templates share compact rhythm while city hero facts reuse the program fact-card language", () => {
  assert.match(css, /\.detail-section \{ padding-block: 46px;/);
  assert.match(css, /\.detail-program \.detail-section \{ padding-block: 48px;/);
  assert.match(city, /<div className="detail-factbar detail-city-factbar"><div className="detail-wrap">/);
  assert.match(css, /\.detail-city \.detail-city-factbar \{[^}]*margin-top: -24px;[^}]*padding-bottom: 24px;[^}]*background: transparent;[^}]*border: 0;/);
  assert.match(css, /\.detail-city-coverstrip \{[^}]*border-radius: 18px;[^}]*box-shadow: 0 18px 55px/);
  assert.match(css, /\.detail-city-coverstrip > div \{[^}]*min-height: 112px;[^}]*padding: 20px 22px;[^}]*background: rgba\(255,255,255,\.97\)/);
  assert.match(css, /\.detail-city \.detail-editorial-cards article,[\s\S]*\.detail-city \.detail-facts > div \{[\s\S]*border-radius: 18px;/);
  assert.match(css, /\.detail-city \[data-detail-section="facts"\] \.detail-facts > div \{[\s\S]*justify-items: center;[\s\S]*border-radius: 16px;[\s\S]*text-align: center;/);
  assert.match(css, /\.detail-city \[data-detail-section="facts"\] \.detail-facts dt \{[\s\S]*flex-direction: column;[\s\S]*text-align: center;/);
  assert.match(css, /\.detail-city \[data-detail-section="facts"\] \.detail-facts dd \{[\s\S]*text-align: center;/);
  assert.doesNotMatch(css, /:is\(\.detail-destination, \.detail-city, \.detail-university\) :is\(\.detail-section-heading, \.detail-editorial-heading\)/);
  assert.match(css, /@media \(min-width: 761px\)[\s\S]*\.detail-city > \.detail-section \{ padding-block: clamp\(42px, 3\.6vw, 50px\); \}/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*\.detail-program \.detail-section \{ padding-block: 44px; \}/);
});

test("public detail fees require explicit valid currencies without inventing USD", () => {
  assert.match(program, /displayTuition\(program, lang\)/);
  assert.match(universityBrowser, /displayTuition\(\{ \.\.\.program, tuition: program\.tuition \?\? null \}, lang\)/);
  assert.equal(detailMoney(100, null, "en"), null);
  assert.equal(detailMoney(100, "NOT_A_CURRENCY", "en"), null);
  assert.equal(detailMoney(100, "XYZ", "en"), null);
  assert.equal(detailMoney(-1, "GBP", "en"), null);
  assert.equal(detailMoney(NaN, "GBP", "en"), null);
  assert.equal(detailMoney(100, " gbp ", "en-GB"), "£100.00");
  assert.equal(detailMoney(1000, "JPY", "en-US"), "¥1,000");
  assert.match(detailMoney(1.234, "KWD", "en-US")!, /1\.234/);
  assert.match(
    programCard,
    /normalizeCurrency\(currency\)/,
  );
});

test("program detail labels legacy display fees but reserves offers for verified prices", () => {
  assert.match(program, /offers: tuitionOffer\(tuition, programAdmissionsOpen\(program\)\)/);
  assert.match(program, /resolvedOptions\(\)\.maximumFractionDigits/);
  assert.doesNotMatch(program, /const effectiveFee = program\.discountedFee \?\? program\.tuitionFee/);
  assert.equal(displayTuition({ tuition: null, tuitionFee: 500, currency: "USD" }, "en"), null, "server null cannot be bypassed by legacy fields");
  assert.deepEqual(displayTuition({ tuitionFee: 500, currency: "GBP" }, "en"), { amount: 500, currency: "GBP", verified: false, source: "legacy", frequency: null });
  assert.equal(displayTuition({ tuitionFee: 500, currency: null }, "en"), null);
  const verified = { amount: 500, currency: "GBP", verified: true, source: "verified" as const, frequency: "YEAR" };
  assert.deepEqual(tuitionOffer(verified, true), { "@type": "Offer", price: 500, priceCurrency: "GBP" });
  assert.equal(tuitionOffer(verified, false), undefined);
  assert.equal(tuitionOffer(null, true), undefined);
  assert.equal(tuitionOffer({ ...verified, isFrom: true }, true), undefined);
  assert.equal(tuitionOffer({ ...verified, source: "legacy", verified: false }, true), undefined);
  assert.equal(tuitionOffer({ ...verified, currency: "XYZ" }, true), undefined);
  const html = renderToStaticMarkup(createElement(DetailPrice, { tuition: { amount: 500, currency: "GBP", verified: false, source: "legacy", frequency: null }, locale: "en", verifiedLabel: "Verified price" }));
  assert.match(html, /Listed tuition/);
  assert.doesNotMatch(html, /confirmation required|confirm|verify/i);
  assert.doesNotMatch(html, /Verified price|schema.org|Offer/);
  const from = renderToStaticMarkup(createElement(DetailPrice, { tuition: { amount: 500, currency: "GBP", verified: true, source: "verified", frequency: "YEAR", isFrom: true }, locale: "en", verifiedLabel: "Verified price" }));
  assert.match(from, /From/);
  assert.match(from, /Verified price/);
});

test("program detail uses the shared decision-focused responsive template", () => {
  assert.match(program, /detail-program-hero-grid/);
  assert.match(program, /<aside className="detail-hero-card"/);
  assert.match(program, /const discountedFeeIndex = feeItems\.findIndex\(item => feeComponentKey\(item\.componentType\) === "discounted"\)/);
  assert.match(program, /const heroPrimaryFeeIndex = discountedFeeIndex >= 0/);
  assert.match(program, /const heroFeeItems = feeItems\.filter\(\(_, index\) => index !== heroPrimaryFeeIndex\)\.slice\(0, 4\)/);
  assert.match(program, /const heroPrimaryFeeLabel = heroPrimaryFee \? feeComponentLabel\(heroPrimaryFee\.componentType, t\) : t\("courseFinderPage\.tuitionFee"\)/);
  assert.match(program, /<DetailPrice tuition=\{heroPrimaryTuition\}/);
  assert.match(program, /<dl className="detail-hero-fees">\{heroFeeItems\.map/);
  assert.doesNotMatch(program, /<aside className="detail-hero-card"[\s\S]*?detail-summary-list/);
  assert.match(program, /detail-program-overview-grid/);
  assert.match(program, /detail-program-requirements-grid/);
  assert.match(program, /detail-program-fees/);
  assert.match(css, /\.public-detail \{[\s\S]*--detail-hero-content-min-height: clamp\(520px, 62vh, 600px\)/);
  assert.match(css, /\.detail-hero-main \{[\s\S]*min-height: var\(--detail-hero-content-min-height\)/);
  assert.match(css, /\.detail-country-cover-inner \{[\s\S]*min-height: var\(--detail-hero-content-min-height\)/);
  assert.match(css, /\.detail-university \.detail-hero-main \{[\s\S]*min-height: var\(--detail-hero-content-min-height\)/);
  assert.match(css, /\.detail-city \.detail-hero-main \{[\s\S]*min-height: var\(--detail-hero-content-min-height\)/);
  assert.match(css, /\.detail-city-cover-inner > div \{[^}]*min-height: 0/);
  assert.match(css, /\.detail-city \.detail-hero \.detail-actions > a \{[\s\S]*border-radius: 10px/);
  assert.doesNotMatch(css, /\.detail-program \.detail-hero-card::before/);
  assert.match(css, /\.detail-hero-fees \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 7px/);
  assert.match(css, /\.detail-program \.detail-factbar \.detail-facts \{[^}]*border-radius: 18px/);
  assert.match(css, /@media \(max-width: 480px\)[\s\S]*\.detail-program \.detail-hero-card \.detail-actions \{ display: none; \}/);
});

test("imported catalogue metadata is not presented as admission requirements", () => {
  assert.deepEqual(splitRequirements("Country: United Kingdom | Campus: Manchester | Mode: Full-time | Intake years: 2026/2027 | Offer turnaround: 14 days | Edvoy ref: 123 | IELTS: 6.5"), {
    requirements: ["IELTS: 6.5"],
    metadata: [{ key: "country", value: "United Kingdom" }, { key: "campus", value: "Manchester" }, { key: "mode", value: "Full-time" }],
  });
  assert.deepEqual(splitRequirements("Intake years: 2024–2027 | Deadline: 2024-01-01 | Decision time: 7 days | IELTS: 6.5"), { requirements: ["IELTS: 6.5"], metadata: [] });
  assert.deepEqual(splitRequirements("Bachelor's degree\nEnglish proficiency"), { requirements: ["Bachelor's degree", "English proficiency"], metadata: [] });
  assert.deepEqual(splitRequirements(null), { requirements: [], metadata: [] });
  assert.equal(durationIsAmbiguous("12 Months / 24 Months / 18 Months"), true);
  assert.equal(durationIsAmbiguous("12/24 Months"), true);
  assert.equal(durationIsAmbiguous("12 Months"), false);
  assert.match(program, /copy\.institutionLocation/);
  assert.match(program, /copy\.catalogueNote/);
});

test("editorial layouts upgrade saved v1 layouts and keep frontend/backend parsers identical", () => {
  const backend = readFileSync(new URL("../../api-server/src/lib/websiteDetailLayoutContract.ts", import.meta.url), "utf8");
  const frontend = readFileSync(new URL("../src/lib/website/detailLayoutContract.ts", import.meta.url), "utf8");
  assert.equal(frontend.replaceAll("\r\n", "\n"), backend.replaceAll("\r\n", "\n"));
  const upgraded = parseDetailLayout({ version: 1, kind: "destination", sections: ["hero", "overview", "cta", "universities"], hidden: ["universities"] });
  assert.equal(upgraded?.version, 7);
  assert.deepEqual(upgraded?.sections.filter(key => !key.startsWith("editorial-")), ["hero", "navigation", "overview", "languageCourses", "facts", "cities", "programs", "cta", "universities"]);
  assert.deepEqual(upgraded?.hidden, ["universities"]);
  const current = defaultDetailLayout("program");
  assert.deepEqual(parseDetailLayout(current), current);
  assert.deepEqual(current.contentPolicy, {
    direction: "", tone: "", style: "", prohibitedPhrases: [], preferredReplacements: {}, preferredOrganizations: [], translationInstruction: "",
  });
  const governed = parseDetailLayout({ ...current, contentPolicy: {
    direction: "Keep the guide decision-led.", tone: "Clear and expert", style: "Short practical paragraphs",
    prohibitedPhrases: ["Study in Türkiye"], preferredReplacements: { "Study in Türkiye": "official study information resources" },
    preferredOrganizations: ["Find & Study"], translationInstruction: "Localise generic institution terms naturally.",
  } });
  assert.equal(governed?.contentPolicy.prohibitedPhrases[0], "Study in Türkiye");
  assert.equal(governed?.contentPolicy.preferredReplacements["Study in Türkiye"], "official study information resources");
  const cityLayout = defaultDetailLayout("city");
  assert.equal(cityLayout.generation.facts.enabled, true);
  assert.match(cityLayout.generation.facts.instruction, /90–160 words/);
  assert.match(cityLayout.generation.facts.instruction, /Do not repeat the country, university or programme counters/);
  const previous = parseDetailLayout({ version: 2, kind: "program", sections: ["hero", "navigation", "overview", "fees", "requirements", "intakes", "related"], hidden: ["fees"] });
  assert.ok(previous);
  assert.deepEqual(previous.sections.filter(key => !key.startsWith("editorial-") && key !== "mobileActions"), ["hero", "navigation", "overview", "languageCourses", "fees", "requirements", "intakes", "related"]);
  for (const kind of ["program", "university", "destination", "city"] as const) {
    const layout = defaultDetailLayout(kind);
    assert.equal(layout.sections.indexOf("languageCourses"), layout.sections.indexOf("overview") + 1);
  }
  assert.equal(parseDetailLayout({ ...current, hidden: ["hero"] }), null);
  assert.equal(parseDetailLayout({ ...current, sections: [...current.sections, "reviews"] }), null);
  assert.equal(parseDetailLayout({ ...current, html: "<script>" }), null);
});

test("editorial presentation keeps honest counts, localized copy and safe navigation", () => {
  assert.equal(localizedCountryName("Turkey", "TR", "en"), "Turkey");
  assert.equal(localizedCountryName("Turkey", "TR", "tr"), "Türkiye");
  assert.equal(localizedLanguageNames(["English", "Turkish"], "tr"), "İngilizce · Türkçe");
  assert.equal(localizedLanguageNames(["Unknown teaching language"], "tr"), "Unknown teaching language");
  assert.equal(localizedUniversityType("private", "tr"), "Özel");
  assert.equal(localizedInstitutionName("Istanbul Aydin University", "Turkey", "tr"), "İstanbul Aydın Üniversitesi");
  assert.equal(localizedInstitutionName("Anadolu University (Distance Education)", "Turkey", "tr"), "Anadolu Üniversitesi (Uzaktan Eğitim)");
  assert.equal(localizedInstitutionName("University of London", "United Kingdom", "tr"), "University of London");
  assert.equal(localizedCityName("Eskisehir", "Turkey", "tr"), "Eskişehir");
  assert.equal(localizedDegreeName("Associate", "tr"), "Ön Lisans");
  for (const missing of [undefined, null, NaN, Infinity, -1, "10"]) assert.equal(catalogueCount(missing, "Programs"), null);
  assert.equal(catalogueCount(0, "Programs"), "0 Programs");
  assert.equal(catalogueCount(10, "Programs"), "10 Programs");
  assert.equal(localDetailPath("https://example.com"), null);
  assert.equal(localDetailPath("//example.com"), null);
  assert.equal(localDetailPath("javascript:alert(1)"), null);
  assert.equal(localDetailPath("/en/cities/10-manchester"), "/en/cities/10-manchester");
  assert.deepEqual(Object.keys(DETAIL_COPY).sort(), [...SUPPORTED_LANGUAGES].sort());
  for (const locale of SUPPORTED_LANGUAGES) {
    assert.deepEqual(Object.keys(detailCopy(locale)).sort(), Object.keys(detailCopy("en")).sort());
    assert.ok(Object.values(detailCopy(locale)).every(value => typeof value === "string" && value.length > 0));
  }
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\[dir="rtl"\]/);
  assert.match(css, /focus-visible/);
  assert.match(universityBrowser, /role="region" aria-label/);
  for (const source of [program, university, country, city]) assert.doesNotMatch(source, /Fenerbahçe|unsplash|verified student/i);
});

test("missing or unsafe catalogue photographs render no media or fabricated fallback", () => {
  for (const src of [undefined, null, "", "//example.edu/campus.jpg", "javascript:alert(1)", "data:image/svg+xml,<svg/>", "campus.jpg"]) {
    assert.equal(renderToStaticMarkup(createElement(DetailImage, { src, alt: "Source campus" })), "");
  }
  const image = renderToStaticMarkup(createElement(DetailImage, { src: "/media/source-campus.jpg", alt: "Source campus", className: "detail-destination-image" }));
  assert.match(image, /<img/);
  assert.match(image, /src="\/media\/source-campus\.jpg"/);
  assert.match(image, /alt="Source campus"/);
  assert.match(image, /loading="lazy"/);
  const priority = renderToStaticMarkup(createElement(DetailImage, { src: "https://example.edu/source-campus.jpg", alt: "Source campus", priority: true }));
  assert.match(priority, /loading="eager"/);
  assert.match(priority, /fetchPriority="high"/i);
  assert.match(editorial, /failed === src/);
  assert.match(editorial, /onError=\{\(\) => setFailed\(src\)\}/);
  assert.doesNotMatch(editorial, /DetailArtwork|detail-art|unsplash/i);
});

test("identity uses a supplied logo or an explicitly decorative entity icon", () => {
  for (const kind of ["university", "program", "city"] as const) {
    for (const src of [undefined, null, "", "//example.edu/logo.png", "javascript:alert(1)", "data:image/png;base64,invalid"]) {
      const html = renderToStaticMarkup(createElement(DetailIdentity, { src, name: "Source institution", kind }));
      assert.match(html, new RegExp(`detail-card-identity is-${kind}`));
      assert.match(html, /aria-hidden="true"/);
      assert.match(html, /<svg/);
      assert.doesNotMatch(html, /<img|campus photograph|verified/i);
    }
  }
  for (const src of ["/api/course-finder/universities/123/logo", "https://example.edu/logo.png"]) {
    const html = renderToStaticMarkup(createElement(DetailIdentity, { src, name: "Source institution" }));
    assert.ok(html.includes(`src="${src}"`));
    assert.match(html, /<img[^>]+alt=""/);
    assert.doesNotMatch(html, /<svg/);
  }
  assert.match(editorial, /failed !== src/);
  assert.match(program, /<DetailIdentity src=\{program\.universityLogoUrl\}/);
  assert.match(university, /<DetailIdentity src=\{university\.logoUrl\}/);
});

test("public header reserves stable brand space and prioritizes the visible tenant logo", () => {
  assert.match(publicLayout, /group relative flex h-12 w-11.*sm:w-\[220px\]/);
  assert.match(publicLayout, /<picture className="absolute inset-0 flex h-12 w-full items-center">/);
  assert.match(publicLayout, /<source media="\(max-width: 639px\)" srcSet=\{squareLogoUrl\}/);
  assert.match(publicLayout, /decoding="async"/);
  assert.match(publicLayout, /fetchPriority="high"/);
  assert.match(publicLayout, /onError=\{\(\) => setHeaderLogoFailed\(true\)\}/);
});

test("public language menu stays above the sticky detail section navigation", () => {
  assert.match(publicLayout, /<header className=\{`sticky top-0 z-\[100\]/);
  assert.match(publicLayout, /min-w-\[200px\] z-\[110\]/);
  assert.match(css, /\.detail-nav\s*\{[^}]*top:\s*80px;[^}]*z-index:\s*40;/);
});

test("long detail navigation exposes a visible horizontal scroll affordance", () => {
  assert.match(css, /\.detail-nav > \.detail-wrap \{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-gutter:\s*stable;/);
  assert.match(css, /\.detail-nav > \.detail-wrap::\-webkit-scrollbar \{[^}]*display:\s*block;[^}]*height:\s*6px;/);
});

test("hydration keeps one authoritative JSON-LD graph and noindex pages keep language identity", () => {
  assert.match(jsonLdHook, /data-public-json-ld="ssr"/);
  assert.match(jsonLdHook, /data-public-json-ld="client"/);
  assert.match(jsonLdHook, /serverSchema\?\.dataset\.publicJsonLdUrl === canonicalHref/);
  assert.match(seoHook, /\[lang\]:\s*alternates\[lang\]\s*\|\|\s*canonicalHref/);
  assert.match(seoHook, /if \(lang\)/);
  assert.doesNotMatch(seoHook, /if \(lang && !noindex\)/);
  for (const node of ["EducationalOrganization", "WebSite", "TouristDestination", "ItemList", "WebPage", "BreadcrumbList", "FAQPage"]) {
    assert.match(country, new RegExp(`"@type": "${node}"`));
  }
  assert.match(country, /dateModified: schemaEvidence\.reviewedOn/);
  assert.match(country, /isBasedOn: schemaEvidence\.sources/);
});

test("all four detail heroes put the breadcrumb before their real title", () => {
  for (const [kind, source] of Object.entries({ program, university, country, city })) {
    const start = source.indexOf('<section data-detail-section="hero">');
    const end = source.indexOf("</section>", start);
    assert.ok(start >= 0 && end > start, `${kind} hero is a governed section`);
    const hero = source.slice(start, end);
    const breadcrumb = hero.indexOf("<DetailBreadcrumbs");
    const title = hero.indexOf("<h1");
    assert.ok(breadcrumb >= 0 && title > breadcrumb, `${kind} breadcrumb precedes its title`);
    assert.match(hero, /detail-hero-top/);
    assert.doesNotMatch(hero, /DetailArtwork|detail-hero-backdrop/);
  }
  assert.match(university, /<aside className="detail-hero-card"/);
  assert.match(university, /detail-program-total/);
  assert.match(university, /href="#programs"/);
  assert.match(program, /<aside className="detail-hero-card"/);
});

test("university programs are responsive factual cards with accessible navigation", () => {
  assert.match(university, /<UniversityProgramBrowser/);
  assert.match(universityBrowser, /className="university-program-browser" role="region" aria-label=/);
  assert.match(universityBrowser, /className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">\{result\.data\.map\(\(program, index\) => <PublicProgramCard/);
  assert.match(programCard, /<h3 className="[^"]*text-\[15px\][^"]*line-clamp-2[^\n]*<bdi>\{programName\}/);
  assert.match(programCard, /programPath \? <Link href=\{programPath\}/);
  assert.match(programCard, /prog\.language &&/);
  assert.match(programCard, /prog\.duration &&/);
  assert.match(programCard, /<bdi>\{duration\}<\/bdi>/);
  assert.match(programCard, /aria-label=\{t\("programs\.programDetails"\)\}/);
  assert.match(programCard, /public-program-card group min-w-0/);
  assert.match(university, /\?universityId=\$\{university\.id\}/);
  for (const source of [university, universityBrowser, programCard]) assert.doesNotMatch(source, /<table|<thead|<tbody|scrollTable/);
  const programsSection = university.slice(university.indexOf('<section data-detail-section="programs"'));
  assert.doesNotMatch(programsSection, /payload\.programs\.map/, "the full program list is server-paged, not the bounded hero metadata sample");
  assert.match(css, /\.public-detail \.public-program-card h3\s*\{[^}]*text-wrap:\s*initial/);
  const html = renderProgramCard({ applyHref: "/en/programs?programId=145792" });
  assert.match(html, /<h3[^>]*><bdi>Source program<\/bdi>/);
  assert.match(html, /href="\/en\/programs\/source-program-145792"/);
  assert.match(html, /href="\/en\/universities\/source-institution-1563"/);
  assert.match(html, /href="\/en\/programs\?programId=145792"/);
  for (const value of ["Master", "Engineering", "English", "12 months"]) assert.ok(html.includes(`<bdi>${value}</bdi>`));
});

test("Programs and every detail catalogue reuse the same in-place application dialog", () => {
  for (const source of [programs, universityBrowser]) {
    assert.match(source, /import \{ PublicProgramCard(?:, type PublicProgramCardData)? \} from "\.\/PublicProgramCard"/);
    assert.match(source, /import \{ PublicProgramFilters/);
    assert.match(source, /<PublicProgramCard/);
    assert.match(source, /<PublicProgramFilters/);
  }
  assert.match(programs, /onDetails=\{\(\) => setDetailProgram\(prog\)\} onApply=\{\(\) => setApplyProgram\(prog\)\}/);
  assert.match(programs, /const PublicProgramApplicationDialog = lazy\(\(\) => import\("\.\/PublicProgramApplicationDialog"\)\)/);
  assert.match(programs, /applyProgram && nationalityContextReady \? \(\s*<Suspense fallback=\{null\}>\s*<PublicProgramApplicationDialog\s*open\s*onClose=\{\(\) => setApplyProgram\(null\)\}/);
  assert.match(programApplicationDialog, /export default function PublicProgramApplicationDialog/);
  assert.match(programApplicationDialog, /await fetch\(`\$\{BASE_URL\}\/api\/public\/apply`/);
  assert.match(programs, /const PublicProgramDetailDialog = lazy\(\(\) => import\("\.\/PublicProgramDetailDialog"\)/);
  assert.match(programs, /detailProgram \? \(\s*<Suspense fallback=\{null\}>\s*<PublicProgramDetailDialog open onClose=\{\(\) => setDetailProgram\(null\)\} program=\{detailProgram\}/);
  assert.match(programs, /if \(requestedProgramId && resp\.data\?\.length === 1\)\s*\{\s*setApplyProgram\(\(current\) => current \|\| resp\.data\[0\]\)/);
  assert.match(programCard, /onClick=\{onDetails\}/);
  assert.match(programCard, /onClick=\{onApply\}/);
  assert.match(universityBrowser, /onApply=\{\(\) => setApplyProgram\(program\)\}/);
  assert.match(universityBrowser, /applyDisabled=\{!admissionsOpen \|\| !programAdmissionsOpen\(program\)\}/);
  assert.match(universityBrowser, /<PublicProgramApplicationDialog open onClose=\{\(\) => setApplyProgram\(null\)\} program=\{applyProgram\}/);
  assert.doesNotMatch(universityBrowser, /applyHref=|\?programId=/);
  assert.match(cityProgramCards, /onApply=\{\(\) => setApplyProgram\(program\)\}/);
  assert.match(cityProgramCards, /<PublicProgramApplicationDialog open onClose=\{\(\) => setApplyProgram\(null\)\} program=\{applyProgram\}/);
  assert.doesNotMatch(cityProgramCards, /applyHref=|\?programId=/);
  assert.match(program, /onClick=\{\(\) => setApplicationOpen\(true\)\}/);
  assert.match(program, /<PublicProgramApplicationDialog open onClose=\{\(\) => setApplicationOpen\(false\)\} program=\{program\}/);
  assert.doesNotMatch(program, /primaryCtaHref|\?programId=/);
  for (const source of [country, city, university]) assert.match(source, /(?:DetailProgramBrowser|UniversityProgramBrowser)/);
  const callbacks = renderProgramCard({ onApply: () => {}, onDetails: () => {} });
  assert.match(callbacks, /<button[^>]*aria-label="programs.programDetails"/);
  assert.doesNotMatch(callbacks, /href="[^\"]*\?programId=/);
});

test("university Info opens the shared modal while the program title remains canonical navigation", () => {
  for (const source of [programs, universityBrowser]) {
    assert.match(source, /lazy\(\(\) => import\("\.\/PublicProgramDetailDialog"\)/);
    assert.match(source, /<Suspense fallback=\{null\}>/);
    assert.match(source, /<PublicProgramDetailDialog/);
  }
  assert.match(universityBrowser, /onDetails=\{\(\) => setDetailProgram\(\{ \.\.\.program, requirements: splitRequirements/);
  assert.match(universityBrowser, /onClose=\{\(\) => setDetailProgram\(null\)\}/);
  const html = renderProgramCard({ onDetails: () => {}, onApply: () => {} });
  assert.match(html, /<button[^>]*aria-label="programs.programDetails"/);
  assert.doesNotMatch(html, /<a[^>]*aria-label="programs.programDetails"/);
  assert.match(html, /<a href="\/en\/programs\/source-program-145792"[^>]*><h3/);
  assert.doesNotMatch(html, /href="\/en\/programs\?programId=145792"/);
  assert.match(html, /<button[^>]*>courseFinderPage\.apply/);
});

test("university modal receives authoritative tuition and conservative requirements, never importer timing", () => {
  assert.match(universityBrowser, /requirements: splitRequirements\(program.requirements, \{ canonicalPath: program.canonicalPath, id: program.id \}\).requirements.join\("\\n"\)/);
  const modal = universityBrowser.slice(universityBrowser.indexOf("<PublicProgramDetailDialog"));
  assert.match(modal, /program=\{detailProgram\} omitLegacyTiming/);
  assert.match(universityBrowser, /detailProgram \? <Suspense fallback=\{null\}>/);
  assert.match(modal, /tuitionContent=\{<div className="university-program-tuition">/);
  assert.match(modal, /displayTuition\(\{ \.\.\.detailProgram, tuition: detailProgram.tuition \?\? null \}, lang\)/);
  assert.match(universityBrowser, /<\/Suspense> : null\}/);
  const canonicalPath = "/en/programs/source-program-145792";
  assert.deepEqual(splitRequirements("source-program | Campus: Source city | Intake years: 2025/2026 | Deadline: 2025-01-01 | Edvoy ref: 123 | IELTS: 6.5 | A-level", { canonicalPath, id: 145792 }).requirements, ["IELTS: 6.5", "A-level"]);
});

test("shared modal guards all legacy fees and timing while retaining escaped requirements and focus return", () => {
  assert.match(programDialog, /const hasTuitionOverride = tuitionContent !== undefined/);
  assert.match(programDialog, /hasTuitionOverride \? tuitionContent : \(effectiveFee \|\| program.scholarship\) \?/);
  const guardedRows = programDialog.slice(programDialog.indexOf("if (!hasTuitionOverride) {"), programDialog.indexOf("  return ("));
  for (const field of ["feeType", "applicationFee", "depositFee", "advancedFee", "languageFee"]) {
    assert.ok(guardedRows.includes(`if (program.${field})`), `${field} is guarded by the authoritative tuition slot`);
  }
  assert.match(programDialog, /!omitLegacyTiming && program.intakes/);
  assert.match(programDialog, /<bdi>\{program.requirements\}<\/bdi>/);
  assert.doesNotMatch(programDialog, /dangerouslySetInnerHTML|setLocation|window.location/);
  assert.match(programDialog, /<Dialog open=\{open\} onOpenChange=/);
  assert.match(programDialog, /onOpenAutoFocus=/);
  assert.match(programDialog, /onCloseAutoFocus=/);
  assert.match(programDialog, /target\?\.isConnected/);
  assert.match(programDialog, /target.focus\(\{ preventScroll: true \}\)/);
  assert.match(programDialog, /dir=\{dir\}/);
  assert.match(programDialog, /max-h-\[90vh\] overflow-y-auto/);
  assert.doesNotMatch(programs, /function ProgramDetailDialog\(/, "there is only one information dialog implementation");
});

test("authoritative university tuition suppresses every legacy fee and raw intake", () => {
  assert.match(universityBrowser, /omitLegacyTiming\s+tuitionContent=/);
  assert.match(universityBrowser, /displayTuition\(\{ \.\.\.program, tuition: program\.tuition \?\? null \}, lang\)/);
  assert.match(programCard, /const hasTuitionOverride = tuitionContent !== undefined/);
  assert.match(programCard, /hasTuitionOverride \? tuitionContent : effectiveFee != null &&/);
  assert.match(programCard, /!hasTuitionOverride && prog\.depositFee/);
  assert.match(programCard, /!hasTuitionOverride && prog\.languageFee/);
  assert.match(programCard, /!omitLegacyTiming && prog\.intakes/);
  const legacy = renderProgramCard();
  for (const amount of ["50,000", "40,000", "30,000", "20,000", "10,000"]) assert.ok(legacy.includes(amount));
  assert.match(legacy, /LEGACY_INTAKE_MUST_NOT_LEAK/);
  for (const tuitionContent of [null, createElement(DetailPrice, {
    tuition: displayTuition({ ...cardFixture, tuition: null }, "en"), locale: "en", verifiedLabel: "Verified price",
  }), createElement("strong", {}, "Authoritative tuition slot")]) {
    const html = renderProgramCard({ tuitionContent, omitLegacyTiming: true });
    assert.doesNotMatch(html, /50,000|40,000|30,000|20,000|10,000|LEGACY_INTAKE_MUST_NOT_LEAK|courseFinderPage\.(scholarship|depositStrip|languageFee)|% OFF/);
    if (tuitionContent !== null) assert.match(html, /Details are not available yet|Authoritative tuition slot/);
  }
  for (const tuition of [undefined, null]) assert.equal(displayTuition({ ...cardFixture, tuition: tuition ?? null }, "en"), null);
});

test("shared cards reject unsafe destinations and closed applications stay non-navigable", () => {
  for (const unsafe of ["//example.edu", "javascript:alert(1)", "data:text/html,test", "/\\example.edu", "/en/\nprograms"]) {
    const html = renderProgramCard({ program: { ...cardFixture, canonicalPath: unsafe, universityPath: unsafe, universityWebsite: unsafe, universityLogoUrl: unsafe }, applyHref: unsafe });
    assert.doesNotMatch(html, /href=|<img/);
    assert.match(html, /<button[^>]*disabled=""/);
  }
  const closed = renderProgramCard({ applyHref: "/en/programs?programId=145792", applyDisabled: true });
  assert.doesNotMatch(closed, /href="\/en\/programs\?programId=/);
  assert.match(closed, /<button[^>]*disabled=""/);
  const website = renderProgramCard({ program: { ...cardFixture, universityWebsite: "https://example.edu", universityLogoUrl: "/api/storage/objects/objects/logo.png" } });
  assert.match(website, /href="https:\/\/example.edu" target="_blank" rel="noopener noreferrer"/);
  assert.match(website, /src="\/api\/storage\/objects\/logo.png"/);
});

test("university queries keep immutable scope when filters are combined or cleared", () => {
  const selection = { ...emptyProgramSelection(), country: ["Other country"], city: ["Other city"], universityType: ["Private"], universityId: ["9999", "8888"], level: ["Master", "Bachelor"], language: ["English", "Türkçe"], field: ["Engineering", "Design & Arts"], feeMin: "0", feeMax: "50000" };
  const before = structuredClone(selection);
  const query = new URLSearchParams(universityProgramQuery(1563, "tr", "  Design & AI  ", selection));
  assert.equal(query.get("scope"), "public");
  for (const key of ["universityId", "detailUniversityId"]) assert.deepEqual(query.getAll(key), ["1563"]);
  for (const key of ["country", "city", "universityType", "page", "limit"]) assert.equal(query.has(key), false);
  assert.equal(query.get("locale"), "tr");
  assert.equal(query.get("search"), "Design & AI");
  assert.equal(query.get("level"), "Master,Bachelor");
  assert.equal(query.get("language"), "English,Türkçe");
  assert.equal(query.get("field"), "Engineering,Design & Arts");
  assert.equal(query.get("feeMin"), "0");
  assert.equal(query.get("feeMax"), "50000");
  assert.deepEqual(selection, before, "building a query does not mutate UI filters");
  const clean = emptyProgramSelection();
  assert.deepEqual(Object.fromEntries(new URLSearchParams(universityProgramQuery(1563, "tr", "  ", clean))), { scope: "public", universityId: "1563", detailUniversityId: "1563", locale: "tr" });
  clean.level.push("Changed");
  assert.deepEqual(emptyProgramSelection().level, [], "clear returns fresh arrays");
  for (const invalid of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => universityProgramQuery(invalid, "en", "", emptyProgramSelection()), /Invalid university scope/);
});

test("university query independently composes all program filters and supported locales", () => {
  const fields = ["level", "language", "field", "feeMin", "feeMax"] as const;
  const values = { level: ["Master"], language: ["English"], field: ["Engineering"], feeMin: "100", feeMax: "1000" };
  for (let mask = 0; mask < 32; mask += 1) {
    const selection = emptyProgramSelection();
    for (const [index, key] of fields.entries()) if (mask & (1 << index)) Object.assign(selection, { [key]: values[key] });
    const query = new URLSearchParams(universityProgramQuery(1563, "en", mask % 2 ? "Search + scope=admin&universityId=99" : "", selection));
    for (const [index, key] of fields.entries()) assert.equal(query.has(key), !!(mask & (1 << index)), `${mask}: ${key}`);
    assert.equal(query.has("search"), mask % 2 === 1);
    assert.deepEqual(query.getAll("universityId"), ["1563"]);
    assert.equal(query.get("scope"), "public");
  }
  for (const locale of SUPPORTED_LANGUAGES) assert.equal(new URLSearchParams(universityProgramQuery(1563, locale, "", emptyProgramSelection())).get("locale"), locale);
});

test("country and city detail queries keep their route scope while exposing compatible facets", () => {
  const selection = { ...emptyProgramSelection(), country: ["Germany"], city: ["Ankara"], universityType: ["Private"], universityId: ["3120"], level: ["Bachelor"], language: ["English"], field: ["Medicine"], feeMin: "100", feeMax: "50000" };
  const country = new URLSearchParams(detailProgramQuery({ kind: "country", country: "Türkiye" }, "tr", "health", selection));
  assert.equal(country.get("country"), "Türkiye");
  assert.equal(country.get("city"), "Ankara");
  assert.equal(country.get("universityType"), "Private");
  assert.equal(country.get("universityId"), "3120");
  const city = new URLSearchParams(detailProgramQuery({ kind: "city", country: "Türkiye", city: "Istanbul" }, "en", "", selection));
  assert.equal(city.get("country"), "Türkiye");
  assert.equal(city.get("city"), "Istanbul");
  assert.equal(city.get("universityType"), "Private");
  assert.equal(city.get("universityId"), "3120");
  for (const query of [country, city]) {
    assert.equal(query.get("scope"), "public");
    assert.equal(query.get("level"), "Bachelor");
    assert.equal(query.get("language"), "English");
    assert.equal(query.get("field"), "Medicine");
    assert.equal(query.get("feeMin"), "100");
    assert.equal(query.get("feeMax"), "50000");
    assert.equal(query.has("detailUniversityId"), false);
  }
  assert.throws(() => detailProgramQuery({ kind: "country", country: " " }, "en", "", emptyProgramSelection()), /Invalid country scope/);
  assert.throws(() => detailProgramQuery({ kind: "city", country: "Türkiye", city: " " }, "en", "", emptyProgramSelection()), /Invalid city scope/);
});

test("program pagination covers empty, first, second, middle and final pages without duplicates", () => {
  assert.deepEqual(programPageNumbers(1, 0), []);
  assert.deepEqual(programPageNumbers(1, 1), [1]);
  assert.deepEqual(programPageNumbers(1, 2), [1, 2]);
  assert.deepEqual(programPageNumbers(2, 2), [1, 2]);
  assert.deepEqual(programPageNumbers(1, 10), [1, 2, "...", 10]);
  assert.deepEqual(programPageNumbers(2, 10), [1, 2, 3, "...", 10]);
  assert.deepEqual(programPageNumbers(5, 10), [1, "...", 4, 5, 6, "...", 10]);
  assert.deepEqual(programPageNumbers(9, 10), [1, "...", 8, 9, 10]);
  assert.deepEqual(programPageNumbers(10, 10), [1, "...", 9, 10]);
  for (let total = 1; total <= 30; total += 1) for (let page = 1; page <= total; page += 1) {
    const numbers = programPageNumbers(page, total).filter((value): value is number => typeof value === "number");
    assert.equal(numbers[0], 1); assert.equal(numbers.at(-1), total); assert.ok(numbers.includes(page));
    assert.deepEqual(numbers, [...new Set(numbers)].sort((left, right) => left - right));
    assert.ok(numbers.every(value => value >= 1 && value <= total));
  }
});

test("detail program browser binds immutable scopes, cancels stale requests and resets pagination safely", () => {
  assert.match(university, /<UniversityProgramBrowser key=\{`\$\{university\.id\}:\$\{lang\}`\} universityId=\{university\.id\}/);
  assert.match(country, /<DetailProgramBrowser scope=\{\{ kind: "country", country:/);
  assert.match(city, /<DetailProgramBrowser key=\{`\$\{city\.id\}:\$\{lang\}`\} scope=\{\{ kind: "city", country:/);
  assert.match(universityBrowser, /detailProgramQuery\(scope, lang, search, selection\)/);
  assert.match(universityBrowser, /setTimeout\(\(\) => setSettledQuery\(query\), 300\); return \(\) => clearTimeout\(timer\)/);
  assert.match(universityBrowser, /new AbortController\(\)/);
  assert.equal((universityBrowser.match(/signal: controller\.signal/g) ?? []).length, 2, "both rows and facets use the same cancellation boundary");
  assert.match(universityBrowser, /if \(controller\.signal\.aborted\) return/);
  assert.match(universityBrowser, /scope\.kind === "university" && next\.data\.some\(program => program\.universityId !== scope\.universityId\)/);
  assert.match(universityBrowser, /return \(\) => controller\.abort\(\)/);
  assert.match(universityBrowser, /\/api\/course-finder\?\$\{settledQuery\}&page=\$\{page\}&limit=24/);
  assert.match(universityBrowser, /\/api\/course-finder\/filters\?\$\{settledQuery\}/);
  assert.match(universityBrowser, /const busy = loading \|\| query !== settledQuery/);
  assert.match(universityBrowser, /const clear = \(\) => \{ setSelection\(emptyProgramSelection\(\)\); setSearch\(""\); setPage\(1\); \}/);
  assert.match(universityBrowser, /const allowed = scope\.kind === "country"/);
  assert.match(universityBrowser, /setSelection\(current => \(\{ \.\.\.current, \[key\]: value \}\)\); setPage\(1\)/);
  assert.match(universityBrowser, /onSearchChange=\{value => \{ setSearch\(value\); setPage\(1\); \}\}/);
  assert.match(universityBrowser, /lockedLocationKeys=\{scope\.kind === "university"/);
  assert.match(universityBrowser, /aria-current=\{number === page \? "page" : undefined\}/);
  assert.match(universityBrowser, /disabled=\{busy \|\| page <= 1\}/);
  assert.match(universityBrowser, /disabled=\{busy \|\| page >= result\.meta\.totalPages\}/);
  assert.match(universityBrowser, /disabled=\{busy\} onClick=\{\(\) => setPage\(number\)\}/);
  assert.match(universityBrowser, /role="status" aria-live="polite"/);
  assert.match(universityBrowser, /role="alert"/);
  assert.match(universityBrowser, /setAttempt\(value => value \+ 1\)/);
});

test("shared filters expose labelled controls while locked universities hide location selectors", () => {
  assert.match(programFilters, /locationControls\.filter\(item => !locked\.has\(item\.key\)\)\.map\(control\)/);
  assert.match(programFilters, /const locked = new Set<MultiKey>/);
  assert.match(programFilters, /aria-expanded=\{showFilters\} aria-controls=\{panelId\}/);
  assert.match(programFilters, /const panelId = useId\(\)/);
  assert.match(programFilters, /aria-label=\{t\("programs\.searchPlaceholder"\)\}/);
  assert.match(programFilters, /aria-label=\{t\("programs\.feeMin"\)\}/);
  assert.match(programFilters, /aria-label=\{t\("programs\.feeMax"\)\}/);
  assert.match(programFilters, /role="group" aria-label=\{t\(item\.label\)\}/);
  assert.match(programFilters, /onClick=\{onClear\}/);
});

test("new presentation preserves canonical SEO, governed sections and guarded apply links", () => {
  for (const source of [program, university]) {
    assert.match(source, /useSeo\(\{/);
    assert.match(source, /noindex: error \|\| !payload\?\.meta\.indexable/);
    assert.match(source, /alternates: payload\?\.meta\.alternatePaths/);
    assert.match(source, /useJsonLd\(/);
    assert.match(source, /"@type": "BreadcrumbList"/);
    assert.match(source, /setLocation\(payload\.meta\.canonicalPath, \{ replace: true \}\)/);
    for (const section of ["hero", "navigation", "overview"]) assert.ok(source.includes(`data-detail-section="${section}"`));
  }
  assert.match(program, /"@type": "Course"/);
  assert.match(university, /"@type": "CollegeOrUniversity"/);
  assert.match(program, /const apply = programAdmissionsOpen\(program\)/);
  assert.match(program, /onClick=\{\(\) => setApplicationOpen\(true\)\}/);
  assert.doesNotMatch(program, /\?programId=\$\{program\.id\}/);
  assert.match(program, /<button disabled>/);
  assert.match(program, /<div className="detail-actions">\{apply\}<\/div>/);
  assert.match(program, /offers: tuitionOffer\(tuition, programAdmissionsOpen\(program\)\)/);
});

test("SSR-provided detail layout avoids a duplicate client request while SPA navigation still refreshes", () => {
  assert.match(layout, /const serverLayout = embedded\(\)/);
  assert.match(layout, /if \(serverLayout\) \{\s*setLayout\(serverLayout\);\s*return;/);
  assert.match(layout, /customFetch\(`\/api\/public\/web\/detail-layouts\/\$\{kind\}`/);
});

test("public detail transitions preload style, dictionary and locale payload without blanking the page", () => {
  assert.match(main, /import "\.\/pages\/public\/detailEditorial\.css"/);
  assert.doesNotMatch(layout, /import "\.\/detailEditorial\.css"/);
  assert.match(publicLayout, /loadCriticalPublicLanguage\(newLang\)/);
  assert.match(publicLayout, /prefetchPublicDetailForLanguage\(queryClient, currentPath, newLang\)/);
  assert.match(publicLayout, /startTransition\(\(\) =>/);
  assert.match(publicLayout, /setLocation\(newPath, \{ replace: true \}\)/);
  assert.match(publicDetailQuery, /\["public-detail", kind, identity, locale\]/);
  assert.match(publicDetailQuery, /queryFn: \(\{ signal \}/);
  assert.match(publicDetailQuery, /placeholderData: \(previous\) => previous/);
  assert.doesNotMatch(publicLayout, /DelayedPageProgress/);
  assert.doesNotMatch(publicAsyncFeedback, /delayMs|role="progressbar"/);
  assert.match(publicLayout, /className="public-language-transition" role="status"/);
  assert.match(indexCss, /\.public-language-transition-pill/);
  assert.match(publicAsyncFeedback, /detail-loading-grid/);
  assert.match(indexCss, /@media \(max-width: 767px\)[\s\S]*\.detail-loading-grid \{ grid-template-columns: 1fr; \}/);
  assert.match(indexCss, /@media \(prefers-reduced-motion: reduce\)/);
  for (const source of [country, city, university, program]) {
    assert.match(source, /usePublicDetailPayload</);
    assert.match(source, /<DetailPageSkeleton label=\{t\("common\.loading"\)\}/);
    assert.match(source, /detail\.retry\(\)/);
  }
  assert.match(editorial, /detail-progressive-image/);
});

test("SSR semantic content hands off atomically without painting two layouts", () => {
  assert.match(bootstrap, /document\.documentElement\.classList\.add\("js-public-app"\)/);
  assert.match(indexCss, /\.js-public-app #root\[data-public-render-shell-root\]/);
  assert.match(main, /preloader\.id = "public-app-preloader"/);
  assert.match(main, /logo\.src = `\$\{import\.meta\.env\.BASE_URL \|\| "\/"\}api\/settings\/branding\/logo\?variant=header`/);
  assert.match(main, /logo\.fetchPriority = "high"/);
  assert.match(main, /preloader\.classList\.add\("is-leaving"\)/);
  assert.match(indexCss, /\.public-app-preloader-brand/);
  assert.match(indexCss, /\.public-app-preloader-logo/);
  assert.doesNotMatch(indexCss, /#root\[data-public-render-shell-root\]::before/);
  assert.match(main, /rootElement\.replaceChildren\(\)/);
  assert.match(main, /new MutationObserver/);
  assert.match(main, /rootElement\.querySelector\("h1"\)/);
  assert.match(main, /rootElement\.removeAttribute\("data-public-render-shell-root"\)/);
  assert.match(main, /window\.setTimeout\(handoff, 15_000\)/);
  assert.doesNotMatch(main, /public-render-shell-handoff/);
  assert.match(bootstrap, /document\.documentElement\.classList\.remove\("js-public-app"\)/);
});

test("missing optional facts and tuition do not become invented values", () => {
  const facts = renderToStaticMarkup(createElement(DetailFacts, { items: [
    { label: "Missing country", value: null }, { label: "Missing duration", value: undefined },
    { label: "Missing language", value: "" }, { label: "Programs", value: 0 },
    { label: "Location", value: "Source city", icon: createElement("svg") },
  ] }));
  assert.doesNotMatch(facts, /Missing country|Missing duration|Missing language/);
  assert.match(facts, /Programs<\/dt><dd><bdi>0<\/bdi><\/dd>/);
  assert.match(facts, /Source city/);
  assert.match(facts, /detail-fact-icon" aria-hidden="true"/);
  const price = renderToStaticMarkup(createElement(DetailPrice, { tuition: null, locale: "en", verifiedLabel: "Verified price" }));
  assert.ok(price.includes(detailCopy("en").confirmPrice));
  assert.doesNotMatch(price, /Verified price|£|\$|€|\bUSD\b/);
  assert.match(program, /\(requirements\.length > 0 \|\| hasEditorialRequirements\) && <section/);
  assert.match(program, /payload\.intakes\.length > 0 && <section/);
  assert.match(program, /<section data-detail-section="fees" id="fees"/);
  assert.match(university, /university\.address &&/);
  assert.match(university, /displayUniversityType &&/);
});

test("no detail template hardcodes the reference prototype's facts, photographs or trust claims", () => {
  for (const source of [program, university, country, city, editorial]) {
    assert.doesNotMatch(source, /DetailArtwork|unsplash|Fenerbahçe|Ataşehir|verified student|30 Nov 2026|143 applications|7 working days|merit scholarship|page verified/i);
  }
});

test("breadcrumb current-page semantics survive a missing city and mobile repetition is hidden", () => {
  const html = renderToStaticMarkup(createElement(DetailBreadcrumbs, {
    label: "Study catalogue",
    items: [{ label: "Countries" }, { label: "Source country" }, { label: "" }, { label: "Source university" }],
  }));
  assert.match(html, /aria-label="Study catalogue"/);
  assert.match(html, /<span aria-current="page">Source university<\/span>/);
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);
  assert.equal((html.match(/<li>/g) ?? []).length, 3, "missing city does not leave an empty breadcrumb");
  const mobile = css.match(/@media\s*\(max-width:\s*760px\)\s*\{([\s\S]*?)(?=@media|$)/)?.[1];
  assert.ok(mobile);
  assert.match(mobile, /\.detail-breadcrumbs li:last-child:has\(\[aria-current="page"\]\)\s*\{\s*display:\s*none/);
  assert.doesNotMatch(mobile, /\.detail-breadcrumbs\s*\{[^}]*display:\s*none/, "parent navigation stays visible");
});

test("empty optional facts leave no empty definition-list frame but zero remains a fact", () => {
  for (const items of [[], [{ label: "Location", value: null }], [{ label: "Duration", value: undefined }, { label: "Language", value: "" }]]) {
    assert.equal(renderToStaticMarkup(createElement(DetailFacts, { items })), "");
  }
  const zero = renderToStaticMarkup(createElement(DetailFacts, { items: [{ label: "Programs", value: 0 }] }));
  assert.match(zero, /<dl class="detail-facts">/);
  assert.match(zero, /Programs<\/dt><dd><bdi>0<\/bdi><\/dd>/);
});

test("empty location narratives do not repeat generic SEO copy in an empty overview", () => {
  assert.match(country, /\(hasOverview \|\| hasEditorialOverview\) && <a href="#overview"/);
  assert.match(country, /\(hasOverview \|\| hasEditorialOverview\) && <section data-detail-section="overview"/);
  assert.match(country, /overviewDescription && <p className="detail-prose detail-snapshot">\{overviewDescription\}/);
  assert.match(city, /\(archiveOverview \|\| overviewDescription \|\| hasEditorialOverview\) && <a href="#overview"/);
  assert.match(city, /\(archiveOverview \|\| overviewDescription \|\| hasEditorialOverview\) && <section data-detail-section="overview"/);
  assert.doesNotMatch(city, /city\.description \|\| payload\.meta\.description/);
});

test("program fee card always shows every public fee and localizes missing values as free", () => {
  const start = program.indexOf('<section data-detail-section="fees"');
  assert.ok(start >= 0);
  const fees = program.slice(start, program.indexOf("</section>", start));
  assert.match(fees, /className="detail-fee-panel"/);
  assert.match(program, /const visiblePrices = payload\.prices;/);
  assert.doesNotMatch(program, /payload\.prices\.slice/);
  assert.match(program, /const publicFeeDefinitions = \[/);
  assert.match(program, /const freeFeeLabel = t\("catalogDetail\.free"\)/);
  assert.ok(program.indexOf('{ key: "discounted", componentType: "DISCOUNTED_TUITION"') < program.indexOf('{ key: "tuition", componentType: "TUITION"'), "discounted fee must precede tuition");
  assert.match(program, /componentType: "TUITION"/);
  assert.match(program, /componentType: "DISCOUNTED_TUITION"/);
  assert.match(program, /componentType: "APPLICATION_FEE"/);
  assert.match(program, /componentType: "ENROLMENT_FEE"/);
  assert.match(program, /componentType: "DEPOSIT_FEE"/);
  assert.match(program, /componentType: "ADVANCED_FEE"/);
  assert.match(program, /componentType: "LANGUAGE_FEE"/);
  assert.match(program, /const excludedFeeKeys = new Set\(\["scholarship", "service"\]\)/);
  assert.match(program, /if \(item\.key === "discounted" && \(item\.value == null \|\| item\.value <= 0\)\) return \[\]/);
  assert.match(program, /const isFree = item\.value == null \|\| item\.value <= 0/);
  assert.match(fees, /<dl className="detail-fee-list">\{feeItems\.map/);
  assert.match(fees, /className=\{\[index === 0 \? "is-primary"/);
  assert.doesNotMatch(fees, /item\.componentType === "TUITION"/);
  assert.doesNotMatch(fees, /item\.frequency|detail-fee-panel-header|detail-fee-count/);
  assert.doesNotMatch(fees, /detail-fee-empty|copy\.unavailable|copy\.confirmPrice/);
  assert.doesNotMatch(fees, /<DetailPrice/);
  assert.match(program, /<a href="#fees">\{t\("courseFinderPage\.tuitionFee"\)\}<\/a>/);
  assert.match(css, /\.detail-fee-list dd strong \{[^}]*font-size: clamp\(17px, 1\.7vw, 22px\)/);
  assert.match(css, /\.detail-fee-list > div\.is-primary dd strong \{ font-size: clamp\(22px, 2\.7vw, 30px\)/);
  assert.match(css, /\.detail-fee-list \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); gap: 7px/);
  assert.match(css, /@media \(max-width: 480px\) \{[\s\S]*?\.detail-fee-list \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 6px; \}/);
});

test("active section navigation is local, follows visible DOM order and cleans up every listener", () => {
  const start = layout.indexOf("const element = root.current;");
  const end = layout.indexOf("const cleanLinks", start);
  assert.ok(start >= 0 && end > start);
  const effect = layout.slice(start, end);
  assert.match(effect, /if \(!element\) return/);
  assert.match(effect, /element\.querySelectorAll<HTMLAnchorElement>\('\.detail-nav a\[href\^="#"\]'\)/);
  assert.match(effect, /element\.querySelectorAll<HTMLElement>\("\[data-detail-section\]\[id\]"\)/);
  assert.match(effect, /\.filter\(section => ids\.includes\(section\.id\)\)/);
  assert.match(effect, /\[\.\.\.sections\]\.reverse\(\)\.find/);
  assert.doesNotMatch(effect, /sections\.sort|document\.querySelector|setLocation|history\.|scrollTo/);
  assert.match(effect, /if \(!frame\) frame = window\.requestAnimationFrame\(update\)/);
  assert.match(effect, /window\.addEventListener\("scroll", schedule, \{ passive: true \}\)/);
  assert.match(effect, /window\.addEventListener\("resize", schedule\)/);
  assert.match(effect, /return \(\) => \{ window\.cancelAnimationFrame\(frame\); window\.removeEventListener\("scroll", schedule\); window\.removeEventListener\("resize", schedule\); \}/);
  assert.match(effect, /\[kind, effectiveLayout, children\]/);
  assert.match(layout, /const layoutKeyFromHash = \(hash: string\) => hash === "language-courses" \? "languageCourses" : hash/);
  assert.match(layout, /node\.props\.href\?\.startsWith\("#"\) && effectiveLayout\.hidden\.includes\(layoutKeyFromHash\(node\.props\.href\.slice\(1\)\)\)\) return null/);
  assert.match(layout, /const inNavigation = insideNavigation \|\| node\.props\["data-detail-section"\] === "navigation"/);
  assert.match(layout, /"aria-current": node\.props\.href\.slice\(1\) === activeSection \? "location"/);
  assert.match(layout, /cleanLinks\(child, inNavigation\)/);
  assert.match(layout, /effectiveLayout\.sections\.indexOf/);
  assert.match(css, /\.detail-nav a\[aria-current="location"\]/);
});

test("destination collection requests the active locale and follows canonical paths", () => {;  assert.match(countries, /CountryDirectory/);;  const directory=readFileSync(new URL("../src/pages/public/CountryDirectory.tsx",import.meta.url),"utf8");;  assert.ok(directory.includes("destinations?scope=active&locale="));;  assert.ok(directory.includes("encodeURIComponent(lang)"));;  assert.ok(directory.includes("safeSectionUrl(item.canonicalPath)"));;  assert.ok(directory.includes("filterCountryDirectory"));;});

test("Pages editor exposes a bounded live catalogue data block", () => {
  assert.match(blockTypes, /type: "catalog_grid"/);
  for (const source of ["programs", "universities", "destinations", "cities"]) {
    assert.match(blockTypes, new RegExp(`value: "${source}"`));
  }
  assert.match(blockTypes, /key: "limit"/);
  assert.match(blockTypes, /key: "country"/);
  assert.match(blockTypes, /key: "city"/);
});

test("public CMS pages render hydrated catalogue cards in the SPA fallback", () => {
  assert.match(publicPage, /case "catalog_grid"/);
  assert.match(publicPage, /items\(content\.items, 12\)/);
  assert.match(publicPage, /safeUrl\(item\.canonicalPath\)/);
  assert.match(publicPage, /No published catalogue entries are available yet/);
  assert.match(publicPage, /return websitePageStructuredData\(/);
  const site = "https://staging.findandstudy.com";
  const schema = websitePageStructuredData({
    template: "source-programs", canonicalUrl: site + "/en/featured-programs", title: "Featured programmes",
    description: "Find programmes in the public catalogue.", locale: "en",
    publisher: { name: "Find And Study", url: site },
    organization: { "@type": "EducationalOrganization", "@id": site + "/#organization" },
    blocks: [{ blockType: "catalog_grid", content: { items: [
      { canonicalPath: "/en/programs/example-1", title: "Example programme" },
      { canonicalPath: "//example.test/other", title: "Untrusted target" },
    ] } }, { blockType: "catalog_grid", isVisible: false, content: { items: [
      { canonicalPath: "/en/programs/example-2", title: "Hidden programme" },
    ] } }],
  });
  const list = schema["@graph"].filter(node => node["@type"] === "ItemList");
  assert.equal(schema["@context"], "https://schema.org");
  assert.deepEqual(list, [{
    "@type": "ItemList", name: "Featured programmes", numberOfItems: 1,
    itemListElement: [{ "@type": "ListItem", position: 1, url: site + "/en/programs/example-1", name: "Example programme" }],
  }]);
});

test("public catalogue blocks keep mobile and keyboard-accessible semantics", () => {
  assert.match(publicPage, /aria-labelledby=\{headingId\}/);
  assert.match(publicPage, /id=\{headingId\}/);
  assert.match(publicPage, /catalogLayoutClass\(content\)/);
  assert.match(readFileSync(new URL("../src/lib/website/catalogPresentation.ts", import.meta.url), "utf8"), /sm:grid-cols-2 lg:grid-cols-3/);
  assert.match(publicPage, /focus-visible:ring-2 focus-visible:ring-primary/);
  assert.match(publicPage, /aria-busy=\"true\"/);
});

test("Pages editor previews catalogue blocks without persisting catalogue facts", () => {
  const preview = readFileSync(new URL("../src/pages/admin/website/CatalogBlockPreview.tsx", import.meta.url), "utf8");
  assert.match(pageEditor, /<CatalogBlockPreview content=\{block.content\} locale=\{locale\}/);
  assert.match(preview, /\/api\/website\/catalog-preview/);
  assert.doesNotMatch(preview, /setBlocks|content\.items|method: "POST"/);
  assert.match(preview, /signal/);
  assert.match(preview, /role="alert"/);
  assert.match(preview, /role="status"/);
  assert.match(pageEditor, /editLocale === sourceLocale/);
});

test("city template and destination links stay on governed canonical projections", () => {
  assert.match(app, /\/\$\{lang\}\/cities\/:routeKey/);
  assert.match(city, /usePublicDetailPayload<CityPayload>/);
  assert.match(publicDetailQuery, /public\/web\/cities\/\$\{encodedIdentity\}\?locale=\$\{encodedLocale\}/);
  assert.match(city, /requestedPathIsCanonical/);
  assert.match(city, /payload\?\.meta\.indexable/);
  assert.match(city, /"@type": "City"/);
  assert.match(country, /cityLinks/);
  assert.match(country, /city\.sourceName/);
  assert.match(country, /city\.universityCount/);
  assert.match(country, /countries\.university/);
  assert.match(country, /href=\{cityPath\}/);
  assert.match(css, /\.detail-city-university-count/);
  assert.doesNotMatch(city, /dangerouslySetInnerHTML|serviceFee|commission|contactPerson/);
});

test("city hero combines catalogue counters and catalogue-owned language facts", () => {
  assert.match(city, /city\?\.programLanguages\.length/);
  assert.match(city, /hero\?\.programLanguagesLabel \|\| heroCopy\.education/);
  assert.match(city, /hero\?\.climateLabel \|\| weatherText\.section/);
  assert.match(city, /hero\?\.transportLabel \|\| heroCopy\.transport/);
  assert.match(city, /hero\?\.campusGeographyLabel \|\| heroCopy\.campus/);
  assert.match(city, /hero\?\.housingLabel \|\| heroCopy\.housing/);
  assert.doesNotMatch(city, /hero\?\.(?:programLanguagesLabel|climateLabel|transportLabel|campusGeographyLabel|housingLabel) \|\| editorialTitle\(/);
  assert.match(city, /heroFacts\.map\(\(fact, index\) =>/);
  assert.match(city, /<dt>\{fact\.title\}<\/dt><dd>\{fact\.body\}<\/dd>/);
  assert.match(css, /\.detail-city-coverstrip \{[^}]*repeat\(auto-fit, minmax\(118px, 1fr\)\)/);
  assert.match(css, /\.detail-city-coverstrip \{[^}]*overflow: hidden/);
  assert.match(css, /\.detail-factbar \.detail-facts > div,[\s\S]*\.detail-city-coverstrip > div,[\s\S]*\.detail-country-stats > div \{[^}]*align-items: center;[^}]*justify-content: center;[^}]*text-align: center;/);
  assert.doesNotMatch(city, /compactDetailBoxText|compactHeroFact/);
  assert.doesNotMatch(program, /compactMaxWords/);
  assert.doesNotMatch(editorial, /compactMaxWords|compactDetailBoxText/);
  assert.match(university, /className="detail-wrap detail-university-overview"/);
  assert.match(css, /\.detail-university-overview \{[^}]*display: grid;[^}]*gap:/);
  assert.match(css, /\.detail-university-overview > \.detail-section-heading \+ div \{[^}]*width: min\(960px, calc\(100% - 43px\)\);[^}]*margin-inline-start: 43px;/);
  assert.match(css, /\.detail-university-overview > div > \.detail-snapshot \{[^}]*width: 100%;[^}]*max-width: none;[^}]*border-radius: 18px;[^}]*background: linear-gradient/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.detail-university-overview > \.detail-section-heading \+ div \{ width: 100%; margin-inline-start: 0; \}/);
  assert.match(university, /className="detail-wrap detail-university-facts"/);
  assert.match(university, /detail-university-facts-grid\$\{factsIntro \? "" : " is-single"\}/);
  assert.match(university, /className="detail-keylines detail-university-facts-list"/);
  assert.match(css, /\.detail-university-facts-grid \{[\s\S]*grid-template-columns: minmax\(0, 1fr\);[\s\S]*align-items: stretch;/);
  assert.match(css, /\.detail-university-facts-copy \{[\s\S]*display: block;[\s\S]*min-height: 0;[\s\S]*border-radius: 18px;/);
  assert.match(css, /\.detail-university-facts-copy \.detail-editorial-intro \{[\s\S]*max-width: none;[\s\S]*columns: 1;/);
  assert.match(css, /\.detail-university-facts-list \{[\s\S]*display: grid;[\s\S]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  assert.match(css, /\.detail-university-facts-list > div \{[\s\S]*grid-template-columns: minmax\(0, 1fr\);[\s\S]*min-height: 126px;/);
  assert.match(css, /\.detail-university \.detail-hero-card \.detail-actions > \* \{[\s\S]*border-radius: 999px;/);
  assert.match(css, /\.detail-program \.detail-hero-card \.detail-actions > \* \{[^}]*border-radius: 999px/);
  assert.match(css, /\.detail-university \.detail-hero-card \{ border-radius: 18px; \}/);
  assert.match(university, /className="detail-program-total"/);
  assert.match(university, /payload\.meta\.programCount/);
  assert.match(css, /\.detail-university \.detail-identity \.detail-card-identity \{[\s\S]*width: 136px;[\s\S]*height: 154px;[\s\S]*padding: 8px;[\s\S]*border: 1px solid rgba\(255,255,255,\.34\);[\s\S]*background: rgba\(8,23,39,\.34\);[\s\S]*backdrop-filter: blur\(10px\);/);
  assert.match(css, /\.detail-university \.detail-identity \.detail-card-identity img \{[^}]*padding: 0;[^}]*background: transparent;/);
  assert.match(program, /className="detail-eyebrow detail-hero-link detail-program-institution-slogan"/);
  assert.match(css, /\.detail-program \.detail-identity \{[\s\S]*padding: 0;[\s\S]*border: 0;[\s\S]*background: transparent;/);
  assert.match(css, /\.detail-program \.detail-identity \.detail-card-identity \{[\s\S]*width: 136px;[\s\S]*height: 154px;[\s\S]*padding: 8px;[\s\S]*border: 1px solid rgba\(255,255,255,\.34\);[\s\S]*background: rgba\(8,23,39,\.34\);[\s\S]*backdrop-filter: blur\(10px\);/);
  assert.match(css, /\.detail-program \.detail-identity \.detail-card-identity img \{[^}]*padding: 0;[^}]*background: transparent;/);
  assert.doesNotMatch(university, /programs\.visitUniversity|secondaryCtaHref|secondaryCtaLabel/);
  assert.match(css, /\.detail-program-total \{[\s\S]*background: var\(--detail-navy\);/);
  assert.match(css, /\.detail-program \.detail-meta-pill,[\s\S]*\.detail-university \.detail-meta-pill \{[\s\S]*border-radius: 999px;/);
  assert.match(css, /\.detail-program-level-counts dt \{[\s\S]*font-size: 20px;/);
  assert.match(css, /\.detail-program-level-counts > div:only-child \{ grid-column: 1 \/ -1; \}/);
  assert.match(css, /\.detail-card-identity img \{[^}]*display: block;[^}]*object-fit: contain;[^}]*padding: 6px;/);
  assert.match(css, /\.detail-programs-footer-actions > a \{[^}]*border-radius: 999px/);
  assert.match(css, /\.detail-university-facts-grid \{[\s\S]*border-radius: 24px;[\s\S]*linear-gradient/);
  assert.doesNotMatch(css, /\.detail-university-facts-copy::before/);
  assert.match(css, /\.detail-university-facts-list dt \{[\s\S]*flex-direction: column;[\s\S]*text-align: center;/);
  assert.match(css, /\.detail-university-facts-list dt svg \{[\s\S]*background: transparent;/);
  assert.match(css, /\.detail-university-facts-list dd \{[\s\S]*text-align: center;/);
  assert.match(css, /\.detail-keylines\.detail-university-facts-list \{[\s\S]*border: 0;[\s\S]*padding: 0;[\s\S]*background: transparent;/);
  assert.match(css, /\.detail-keylines\.detail-university-facts-list > div,[\s\S]*grid-template-columns: minmax\(0, 1fr\);[\s\S]*justify-items: center;[\s\S]*border: 0;/);
  assert.match(css, /\.detail-keylines\.detail-university-facts-list dt \{[\s\S]*flex-direction: column;[\s\S]*text-align: center;/);
  assert.match(css, /\.detail-keylines\.detail-university-facts-list dd \{[\s\S]*text-align: center;/);
  assert.match(css, /\.detail-university-facts-list > div:hover \{[\s\S]*translateY\(-1px\)/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.detail-university-facts-grid \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.detail-university-facts-list \{ grid-template-columns: minmax\(0, 1fr\);/);
});

test("city programs use the scope-locked browser while bounded cards retain their modal contract", () => {
  assert.match(city, /programs: CityProgramCardData\[\]/);
  assert.match(city, /<DetailProgramBrowser key=\{`\$\{city\.id\}:\$\{lang\}`\} scope=\{\{ kind: "city", country:/);
  assert.match(city, /const programsPath = city \? `\$\{localePath\("\/programs"\)\}\?country=/);
  assert.match(city, /<Link href=\{programsPath\}>\{t\("countryDetail.viewAllPrograms"\)\}/);
  assert.match(universityBrowser, /scope\.kind === "city" \? \["country", "city"\]/);
  assert.match(cityProgramCards, /import \{ PublicProgramCard \}/);
  assert.match(cityProgramCards, /lazy\(\(\) => import\("\.\/PublicProgramDetailDialog"\)/);
  assert.match(cityProgramCards, /selected \? <Suspense fallback=\{null\}>/);
  assert.match(cityProgramCards, /className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">\{programs\.map/);
  assert.match(cityProgramCards, /onDetails=\{\(\) => setSelected\(/);
  assert.match(cityProgramCards, /onApply=\{\(\) => setApplyProgram\(program\)\}/);
  assert.match(cityProgramCards, /onClose=\{\(\) => setSelected\(null\)\}/);
  assert.doesNotMatch(cityProgramCards, /customFetch|\bfetch\(|setLocation|window\.location|PublicProgramFilters|useEffect|<table/);
  const html = renderPublicElement(createElement(CityProgramCards, { programs: [{ ...cardFixture, isActive: true, universityIsActive: true }] }));
  assert.match(html, /<button[^>]*aria-label="programs.programDetails"/);
  assert.doesNotMatch(html, /<a[^>]*aria-label="programs.programDetails"/);
  assert.match(html, /<a href="\/en\/programs\/source-program-145792"[^>]*><h3/);
  assert.doesNotMatch(html, /href="\/en\/programs\?programId=145792"/);
  assert.match(html, /<button[^>]*>courseFinderPage\.apply/);
});

test("city cards fail closed for missing or closed admissions while retaining program details", () => {
  assert.match(cityProgramCards, /applyDisabled=\{program\.isActive !== true \|\| program\.universityIsActive !== true\}/);
  for (const isActive of [undefined, false, true]) for (const universityIsActive of [undefined, false, true]) {
    const html = renderPublicElement(createElement(CityProgramCards, { programs: [{ ...cardFixture, isActive, universityIsActive }] }));
    const hasEnabledApply = !/<button[^>]*disabled=""[^>]*>courseFinderPage\.apply/.test(html);
    assert.equal(hasEnabledApply, isActive === true && universityIsActive === true, `${isActive}/${universityIsActive}`);
    assert.match(html, /<button[^>]*aria-label="programs.programDetails"/);
    assert.match(html, /href="\/en\/programs\/source-program-145792"/);
    if (!hasEnabledApply) assert.match(html, /<button[^>]*disabled=""/);
  }
});

test("city cards and modal cannot revive legacy fees or importer timing when authoritative tuition is absent", () => {
  assert.match(cityProgramCards, /displayTuition\(\{ \.\.\.program, tuition: program\.tuition \?\? null \}, lang\)/);
  assert.match(cityProgramCards, /requirements: splitRequirements\(program\.requirements, \{ canonicalPath: program\.canonicalPath, id: program\.id \}\)\.requirements\.join\("\\n"\)/);
  assert.match(cityProgramCards, /omitLegacyTiming tuitionContent=\{price\(program\)\}/);
  assert.match(cityProgramCards, /omitLegacyTiming tuitionContent=\{price\(selected\)\}/);
  assert.match(cityProgramCards, /program=\{\{ \.\.\.selected, universityPath: selected\.universityPath \?\? "" \}\}/);
  for (const tuition of [undefined, null]) {
    const html = renderPublicElement(createElement(CityProgramCards, { programs: [{ ...cardFixture, tuition, applicationFee: 90000, advancedFee: 80000 }] }));
    assert.match(html, /Details are not available yet/);
    assert.doesNotMatch(html, /90,000|80,000|50,000|40,000|30,000|20,000|10,000|LEGACY_INTAKE_MUST_NOT_LEAK|courseFinderPage\.(scholarship|depositStrip|languageFee)|% OFF|catalogDetail\.verifiedPrice/);
  }
  const tuition = { amount: 725, currency: "GBP", verified: true, source: "verified" as const, frequency: "YEAR" };
  const verified = renderPublicElement(createElement(CityProgramCards, { programs: [{ ...cardFixture, tuition }] }));
  assert.match(verified, /£725\.00/);
  assert.match(verified, /catalogDetail\.verifiedPrice/);
  assert.doesNotMatch(verified, /50,000|40,000|30,000|20,000|10,000|LEGACY_INTAKE_MUST_NOT_LEAK/);
  const legacy = renderPublicElement(createElement(CityProgramCards, { programs: [{ ...cardFixture, tuition: { ...tuition, verified: false, source: "legacy", frequency: null } }] }));
  assert.match(legacy, /Listed tuition/);
  assert.doesNotMatch(legacy, /confirmation required|confirm|verify/i);
  assert.doesNotMatch(legacy, /catalogDetail\.verifiedPrice/);
});

test("cached minimal city rows render no invented institution link, photograph or admission facts", () => {
  const oldRow: CityProgramCardData = { id: 145792, name: "Source program", canonicalPath: "/en/programs/source-program-145792", universityName: "Source institution", degree: null, field: null };
  const html = renderPublicElement(createElement(CityProgramCards, { programs: [oldRow] }));
  assert.match(html, /Source program|Source institution/);
  assert.match(html, /Details are not available yet/);
  assert.doesNotMatch(html, /href="[^\"]*universities|href="[^\"]*\?programId=|<img|\bGBP\b|\bUSD\b|£|\$|courseFinderPage\.(degree|field|language|duration)|verifiedPrice/);
  assert.match(html, /<button[^>]*disabled=""/);
  assert.match(cityProgramCards, /universityPath: program\.universityPath \?\? ""/);
  assert.doesNotMatch(cityProgramCards, /universityPath:.*\$\{|logoUrl:.*https|unsplash|placeholder\.com/);
});

test("city program actions stay locale-aware with factual RTL metadata and no client-side sample expansion", () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({ ...cardFixture, id: index + 1, canonicalPath: `/ar/programs/source-program-${index + 1}`, universityPath: "/ar/universities/source-institution-1563", name: `برنامج ${index + 1}`, isActive: true, universityIsActive: true }));
  const html = renderPublicElement(createElement(CityProgramCards, { programs: rows }), "ar");
  assert.equal((html.match(/class="public-program-card /g) ?? []).length, 12);
  assert.equal((html.match(/aria-label="programs\.programDetails"/g) ?? []).length, 12);
  assert.equal((html.match(/>courseFinderPage\.apply /g) ?? []).length, 12);
  assert.doesNotMatch(html, /\?programId=/);
  assert.match(html, /<bdi>برنامج 1<\/bdi>/);
  assert.match(html, /<bdi>12 months<\/bdi>/);
  assert.doesNotMatch(html, /href="\/en\//);
  const empty = renderPublicElement(createElement(CityProgramCards, { programs: [] }));
  assert.doesNotMatch(empty, /public-program-card group|<h3|programs\.programDetails|\?programId=/);
});

test("public rich text strips executable markup and new-tab opener control", () => {
  const sanitized = sanitizePublicRichText(`
    <p style="color:red" onclick="alert(1)">Safe <strong>content</strong></p>
    <a href="javascript:alert(1)" target="_blank" rel="opener">unsafe</a>
    <a href="https://example.edu/path">allowed</a>
    <svg><a href="https://evil.example">svg</a></svg>
    <script>alert(1)</script>
  `);
  assert.match(sanitized, /<strong>content<\/strong>/);
  assert.match(sanitized, /href="https:\/\/example\.edu\/path"/);
  assert.doesNotMatch(sanitized, /javascript:|onclick|style=|target=|rel=|<svg|<script/i);
});

test("HTML content sections preserve semantic layout and remove executable markup", () => {
  const sanitized = sanitizePublicHtmlContent(`
    <section class="html-content-grid" style="display:none" onclick="alert(1)">
      <article class="html-content-card"><h3>Safe card</h3><img src="/images/card.jpg" alt="Card" onerror="alert(1)"></article>
      <table><tbody><tr><th scope="row">Safe</th><td>Value</td></tr></tbody></table>
      <form><input value="unsafe"></form><iframe src="https://evil.example"></iframe><script>alert(1)</script>
    </section>
  `);
  assert.match(sanitized, /class="html-content-grid"/);
  assert.match(sanitized, /<article class="html-content-card">/);
  assert.match(sanitized, /<table>/);
  assert.match(sanitized, /src="\/images\/card\.jpg"/);
  assert.doesNotMatch(sanitized, /style=|onclick|onerror|<form|<input|<iframe|<script/i);
});
