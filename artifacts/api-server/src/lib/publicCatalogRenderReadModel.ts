import { blogPresentation } from "@workspace/api-zod";
import { WEBSITE_SOURCE_BLOCK, findWebsiteSourceTemplate } from "@workspace/api-zod/website-source-page";
import {
  db,
  citiesTable,
  cityExternalFactsTable,
  countriesTable,
  destinationsTable,
  institutionCampusesTable,
  priceComponentsTable,
  programIntakesTable,
  programsTable,
  programTranslationsTable,
  universitiesTable,
  websiteBlogPostsTable,
  websiteBlogCategoriesTable,
  usersTable,
  websitePagesTable,
  websitePageVersionsTable,
  websiteGlobalComponentsTable,
} from "@workspace/db";
import { blogCategoryTrail, readBlogEditorial } from "@workspace/api-zod";
import { and, asc, desc, eq, gte, isNotNull, isNull, lte, ne, or, sql, inArray } from "drizzle-orm";
import { publicCatalogInvalidationBus, type PublicCatalogInvalidation } from "./publicCatalogInvalidationBus";
import {
  PUBLIC_CATALOG_RELATED_CANDIDATE_LIMIT,
  PUBLIC_CATALOG_RELATED_LIMIT,
  PUBLIC_CATALOG_UNIVERSITY_PROGRAM_LIMIT,
  PUBLIC_GUIDE_RELATED_LIMIT,
  parsePublicWebInternalLinkMode,
  publicCatalogCanonicalState,
  publicCatalogPath,
} from "./publicCatalogRouteContract";
import {
  addPublicCatalogConditions,
  getPublicCatalogPolicy,
} from "./publicCatalogQueryPolicy";
import type {
  PublicCatalogRenderModel,
  PublicCatalogRenderRoute,
  PublicPageBlock,
  PublicCatalogPageBlockSource,
} from "./publicCatalogRenderContract";
import { parsePublicCatalogPageBlockSource } from "./publicCatalogRenderContract";
import { invalidatePublishedDetailLayout, readPublishedDetailLayout } from "./websiteDetailLayouts";
import { DETAIL_LAYOUT_KINDS, type DetailLayoutKind } from "./websiteDetailLayoutContract";
import { websiteCatalogTaxonomy, countryMatches, countryAliases, catalogName } from "./websiteCatalogFilters";
import { catalogCountryRouteAccessible, readCatalogCountryFallback, matchCatalogCountry, readPublicCatalogCountryDirectory, resolvePublicCatalogLocationLinks } from "./publicCatalogLocationLinks";
import { hasPublishedDetailContent, readPublishedDetailContent, readPublishedDetailContentLocales } from "./websiteDetailContent";
import { buildWebsiteSeoDraft } from "./websiteSeoDraft";
import { buildAutomaticEnglishDetailSeo } from "./websiteDetailSeo";
import { readPublicCatalogPrices } from "./publicCatalogPriceReadModel";
import { programWithCurrentPublicFees, projectPublicTuition } from "./publicCatalogTuition";
import { projectPublicProgramBrief } from "./publicCatalogProgramBrief";
import { readCityWeatherSnapshot, readCityWeatherSnapshotByLocation } from "./cityWeather";
import { publicCatalogRequirements } from "./publicCatalogRequirements";
import { courseFinderUniversityLogoUrl } from "./courseFinderVisibility";
import {
  readIndexableArticleIds,
  readIndexableProgramIds,
  readIndexableUniversityIds,
  readPublishedLocalizedEntities,
  readPublishedLocalizedEntity,
  resolvePublishedLocalizedDestinationRoute,
  resolvePublishedEntitySeoState,
} from "./publicWebDiscoveryReadModel";
import { buildPublicWebCanonicalPath } from "./publicWebContentContract";
import { PROGRAM_SUPPORTED_LOCALES, type ProgramSupportedLocale } from "./programTranslationContract";
import {
  resolveLocalizedDestinationFields,
  resolveLocalizedCityFields,
  resolveLocalizedUniversityFields,
  selectLocalizedEntityDelivery,
} from "./publicLocalizedEntityContract";
import fs from "node:fs";
import { readPublicContentNavigation } from "./publicContentNetwork";
import { readLocalizedBlogEditorial } from '@workspace/api-zod';
import { resolveBlogBodyLinks } from './blogAiDraft';
import path from "node:path";

const PILOT_LIST_LIMIT = 12;
const CACHE_FRESH_MS = 5 * 60_000;
const CACHE_STALE_MS = 60 * 60_000;
const CACHE_MAX_ENTRIES = 500;
const MAX_CRITICAL_DICTIONARY_BYTES = 128 * 1024;
const publicHomeFallbackCache = new Map<ProgramSupportedLocale, PublicCatalogRenderModel>();
const builtinPageFallbackCache = new Map<string, PublicCatalogRenderModel>();
const publicConsentCopyCache = new Map<ProgramSupportedLocale, NonNullable<PublicCatalogRenderModel["consentCopy"]>>();

function readPublicConsentCopy(locale: ProgramSupportedLocale): PublicCatalogRenderModel["consentCopy"] | undefined {
  const cached = publicConsentCopyCache.get(locale);
  if (cached) return cached;
  try {
    const file = path.join(process.cwd(), "artifacts", "edcons", "dist", "public", "i18n-critical", `${locale}.json`);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CRITICAL_DICTIONARY_BYTES) return undefined;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const cookie = isRecord(parsed.cookie) ? parsed.cookie : {};
    const value = {
      title: boundedString(cookie.title, 200).trim(),
      description: boundedString(cookie.description, 1_000).trim(),
      essentialOnly: boundedString(cookie.essentialOnly, 200).trim(),
      acceptAll: boundedString(cookie.acceptAll, 200).trim(),
    };
    if (Object.values(value).some(item => !item)) return undefined;
    publicConsentCopyCache.set(locale, value);
    return value;
  } catch {
    return undefined;
  }
}

function readPublicPageFallback(slug: string, locale: ProgramSupportedLocale): PublicCatalogRenderModel | null {
  if (slug === "home") return readPublicHomeFallback(locale);
  if (!["about", "contact", "blog"].includes(slug)) return null;
  const canonicalPath = `/${locale}/${slug}`;
  const cached = builtinPageFallbackCache.get(canonicalPath);
  if (cached) return cached;
  try {
    const file = path.join(process.cwd(), "artifacts", "edcons", "dist", "public", "i18n-critical", `${locale}.json`);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CRITICAL_DICTIONARY_BYTES) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const nav = isRecord(parsed.nav) ? parsed.nav : {};
    const seo = isRecord(parsed.seo) ? parsed.seo : {};
    const title = boundedString(nav[slug], 500).trim();
    const metaTitle = boundedString(seo[`${slug}Title`], 500).trim();
    const description = boundedString(seo[`${slug}Desc`], 2_000).trim();
    if (!title || !metaTitle || !description) return null;
    const model: PublicCatalogRenderModel = {
      kind: "page_detail", locale, canonicalPath, title: metaTitle, description, indexable: true,
      alternatePaths: Object.fromEntries(PROGRAM_SUPPORTED_LOCALES.map(item => [item, `/${item}/${slug}`])),
      page: {
        id: 0, slug, title, versionNumber: 0, publishedAt: new Date(0).toISOString(),
        blocks: [{ blockType: "hero", sortOrder: 0, content: { title, subtitle: description }, settings: {} }],
      },
    };
    builtinPageFallbackCache.set(canonicalPath, model);
    return model;
  } catch { return null; }
}

function readPublicHomeFallback(locale: ProgramSupportedLocale): PublicCatalogRenderModel | null {
  const cached = publicHomeFallbackCache.get(locale);
  if (cached) return cached;
  try {
    const file = path.join(process.cwd(), "artifacts", "edcons", "dist", "public", "i18n-critical", `${locale}.json`);
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CRITICAL_DICTIONARY_BYTES) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const hero = isRecord(parsed.hero) ? parsed.hero : {};
    const seo = isRecord(parsed.seo) ? parsed.seo : {};
    const title = boundedString(hero.title, 500).trim();
    const subtitle = boundedString(hero.subtitle, 2_000).trim();
    const badge = boundedString(hero.badge, 200).trim();
    const cta = boundedString(hero.cta, 200).trim();
    const browse = boundedString(hero.browse, 200).trim();
    const metaTitle = boundedString(seo.homeTitle, 500).trim();
    const metaDescription = boundedString(seo.homeDesc, 2_000).trim();
    if (!title || !subtitle || !metaTitle || !metaDescription) return null;
    const canonicalPath = `/${locale}`;
    const alternatePaths = Object.fromEntries(PROGRAM_SUPPORTED_LOCALES.map(item => [item, `/${item}`]));
    const value: PublicCatalogRenderModel = {
      kind: "page_detail",
      locale,
      canonicalPath,
      title: metaTitle,
      description: metaDescription,
      indexable: true,
      alternatePaths,
      page: {
        id: 0,
        title,
        slug: "home",
        versionNumber: 0,
        publishedAt: new Date(0).toISOString(),
        blocks: [{
          // This internal-only block mirrors Home.tsx's existing static
          // fallback. Keeping it distinct from the CMS hero prevents the SSR
          // shell from changing size when the public React app takes over.
          blockType: "home_fallback_hero",
          content: {
            title,
            subtitle,
            badge,
            ctaLabel: cta,
            ctaUrl: `/${locale}/programs`,
            secondaryLabel: browse,
            secondaryUrl: `/${locale}/programs`,
          },
          settings: {},
          sortOrder: 0,
        }],
        seo: { robotsIndex: true, robotsFollow: true },
      },
    };
    publicHomeFallbackCache.set(locale, value);
    return value;
  } catch {
    return null;
  }
}

type PublicListCopy = {
  programTitle: string;
  programDescription: string;
  countryTitle: string;
  countryDescription: string;
};

// Keep the factual SSR shell aligned with the existing public React copy. A
// different server/client heading becomes a second, later LCP candidate during
// the shell handoff and also creates a visible copy flash on slow connections.
const PUBLIC_LIST_COPY: Record<ProgramSupportedLocale, PublicListCopy> = {
  en: { programTitle: "Discover Programs", programDescription: "Browse thousands of programs from top universities worldwide.", countryTitle: "Explore Study Destinations", countryDescription: "Discover the best countries for your education journey. Each destination offers unique opportunities and experiences." },
  tr: { programTitle: "Programları Keşfedin", programDescription: "Dünya çapında en iyi üniversitelerden binlerce programı inceleyin.", countryTitle: "Eğitim Destinasyonlarını Keşfedin", countryDescription: "Eğitim yolculuğunuz için en iyi ülkeleri keşfedin. Her destinasyon benzersiz fırsatlar ve deneyimler sunar." },
  ar: { programTitle: "اكتشف البرامج", programDescription: "تصفح آلاف البرامج من أفضل الجامعات حول العالم.", countryTitle: "اكتشف وجهات الدراسة", countryDescription: "اكتشف أفضل الدول لرحلتك التعليمية. كل وجهة تقدم فرصاً وتجارب فريدة." },
  fr: { programTitle: "Découvrez les Programmes", programDescription: "Parcourez des milliers de programmes des meilleures universités du monde.", countryTitle: "Explorez les destinations d'études", countryDescription: "Découvrez les meilleurs pays pour votre parcours éducatif. Chaque destination offre des opportunités uniques." },
  ru: { programTitle: "Откройте Программы", programDescription: "Просмотрите тысячи программ лучших университетов мира.", countryTitle: "Исследуйте направления обучения", countryDescription: "Откройте лучшие страны для вашего образования. Каждое направление предлагает уникальные возможности." },
  fa: { programTitle: "کشف برنامه‌ها", programDescription: "هزاران برنامه از بهترین دانشگاه‌ها را مرور کنید.", countryTitle: "کاوش در مقاصد تحصیلی", countryDescription: "بهترین کشورها را برای سفر آموزشی خود کشف کنید." },
  zh: { programTitle: "发现 项目", programDescription: "浏览全球顶尖大学的数千个项目。", countryTitle: "探索留学 目的地", countryDescription: "发现最适合您教育之旅的国家。每个目的地都提供独特的机会和体验。" },
  hi: { programTitle: "कार्यक्रम खोजें", programDescription: "विश्व के शीर्ष विश्वविद्यालयों से हज़ारों कार्यक्रम ब्राउज़ करें।", countryTitle: "अध्ययन गंतव्य खोजें", countryDescription: "अपनी शिक्षा यात्रा के लिए सर्वश्रेष्ठ देशों की खोज करें।" },
  es: { programTitle: "Descubre Programas", programDescription: "Explora miles de programas de las mejores universidades del mundo.", countryTitle: "Explora destinos de estudio", countryDescription: "Descubre los mejores países para tu viaje educativo. Cada destino ofrece oportunidades únicas." },
  id: { programTitle: "Temukan Program", programDescription: "Jelajahi ribuan program dari universitas terbaik di dunia.", countryTitle: "Jelajahi Destinasi Studi", countryDescription: "Temukan negara terbaik untuk perjalanan pendidikan Anda. Setiap destinasi menawarkan peluang unik." },
  ur: {"programTitle":"دریافت کریں تعلیمی پروگرام","programDescription":"دنیا بھر کی سرفہرست جامعات کے ہزاروں تعلیمی پروگرام دیکھیں۔","countryTitle":"تعلیمی مقامات دریافت کریں","countryDescription":"اپنے تعلیمی سفر کے لیے بہترین ممالک دریافت کریں۔ ہر مقام منفرد مواقع اور تجربات پیش کرتا ہے۔"},
  tk: {"programTitle":"Tanyşyň Okuw maksatnamalary","programDescription":"Dünýäniň öňdebaryjy uniwersitetleriniň müňlerçe okuw maksatnamasyna göz aýlaň.","countryTitle":"Okamak üçin ýurtlary öwreniň","countryDescription":"Bilim ýoluňyz üçin iň gowy ýurtlary açyň. Her ýurt özboluşly mümkinçilikleri we tejribeleri hödürleýär."},
  ky: {"programTitle":"Таанышыңыз Окуу программалары","programDescription":"Дүйнөнүн алдыңкы университеттериндеги миңдеген окуу программаларын карап чыгыңыз.","countryTitle":"Окуу үчүн өлкөлөрдү Изилдеңиз","countryDescription":"Билим алууңуз үчүн эң ылайыктуу өлкөлөрдү табыңыз. Ар бир өлкө өзгөчө мүмкүнчүлүктөрдү жана тажрыйбаларды сунуштайт."},
  kk: {"programTitle":"Танысыңыз Оқу бағдарламалары","programDescription":"Әлемнің жетекші университеттеріндегі мыңдаған оқу бағдарламасын қараңыз.","countryTitle":"Білім алу бағыттарын зерттеңіз","countryDescription":"Білім алу жолыңызға ең қолайлы елдерді табыңыз. Әр бағыт бірегей мүмкіндіктер мен тәжірибе ұсынады."},
  uz: {"programTitle":"Kashf eting Ta’lim dasturlari","programDescription":"Dunyoning yetakchi universitetlaridagi minglab ta’lim dasturlarini ko‘rib chiqing.","countryTitle":"Ta’lim olish uchun Mamlakatlarni kashf eting","countryDescription":"Ta’lim yo‘lingiz uchun eng yaxshi mamlakatlarni kashf eting. Har bir mamlakat o‘ziga xos imkoniyatlar va tajribalarni taklif etadi."},
  tg: {"programTitle":"Кашф кунед Барномаҳои таҳсил","programDescription":"Ҳазорҳо барномаи таҳсилро аз донишгоҳҳои пешсафи ҷаҳон баррасӣ кунед.","countryTitle":"Кишварҳоро барои таҳсил кашф кунед","countryDescription":"Беҳтарин кишварҳоро барои таҳсили худ кашф кунед. Ҳар як кишвар имкониятҳо ва таҷрибаҳои беназир пешниҳод мекунад."},
  bn: { programTitle: "আবিষ্কার করুন প্রোগ্রাম", programDescription: "বিশ্বব্যাপী শীর্ষ বিশ্ববিদ্যালয় থেকে হাজার হাজার প্রোগ্রাম ব্রাউজ করুন৷", countryTitle: "অন্বেষণ অধ্যয়ন গন্তব্যস্থল", countryDescription: "​​শিক্ষার জন্য সেরা দেশগুলি প্রতিটি গন্তব্য অনন্য সুযোগ এবং অভিজ্ঞতা প্রদান করে৷" },
  pt: { programTitle: "Descubra Programas", programDescription: "Navegue por milhares de programas das melhores universidades do mundo.", countryTitle: "Explorar estudos Destinos", countryDescription: "Descubra os melhores países para sua jornada educacional. Cada destino oferece oportunidades e experiências únicas." },
  ne: { programTitle: "डिस्कवर कार्यक्रम", programDescription: "विश्वभरका शीर्ष विश्वविद्यालयहरूबाट हजारौं कार्यक्रमहरू ब्राउज गर्नुहोस्।", countryTitle: "अन्वेषण अध्ययन गन्तव्यहरू", countryDescription: "​​शिक्षाको लागि उत्तम देशहरू प्रत्येक गन्तव्यले अद्वितीय अवसरहरू र अनुभवहरू प्रदान गर्दछ।" },
  vi: { programTitle: "Khám phá Chương trình", programDescription: "Duyệt qua hàng nghìn chương trình từ các trường đại học hàng đầu trên toàn thế giới.", countryTitle: "Khám phá nghiên cứu Điểm đến", countryDescription: "Khám phá những quốc gia tốt nhất cho hành trình học tập của bạn. Mỗi điểm đến mang lại những cơ hội và trải nghiệm độc đáo." },
  ko: { programTitle: "발견 프로그램", programDescription: "전 세계 최고의 대학에서 수천 개의 프로그램을 찾아보세요.", countryTitle: "학습 탐색 목적지", countryDescription: "교육 여정에 가장 적합한 국가를 찾아보세요. 각 목적지는 고유한 기회와 경험을 제공합니다." },
  uk: { programTitle: "Відкрийте Програми", programDescription: "Переглядайте тисячі програм із початку університети по всьому світу.", countryTitle: "Досліджуйте навчання Напрямки", countryDescription: "Відкрийте для себе найкращі країни для вашої освітньої подорожі. Кожен напрямок пропонує унікальні можливості та враження." },
  it: { programTitle: "Scopri Programmi", programDescription: "Sfoglia migliaia di programmi dalle migliori università di tutto il mondo.", countryTitle: "Esplora Studio Destinazioni", countryDescription: "Scopri i paesi migliori per il tuo percorso formativo. Ogni destinazione offre opportunità ed esperienze uniche." },
};

export function publicCatalogListCopy(locale: ProgramSupportedLocale): PublicListCopy {
  return PUBLIC_LIST_COPY[locale] ?? PUBLIC_LIST_COPY.en;
}

type CacheEntry = {
  freshUntil: number;
  staleUntil: number;
  value: PublicCatalogRenderModel;
};

export type PublicCatalogRenderCacheStatus = "HIT" | "MISS" | "STALE" | "COALESCED";

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<PublicCatalogRenderModel>>();
// Invalidations may race with a request that started just before a catalogue
// write.  A refresh from the old snapshot must never repopulate the cache
// after that write, so each refresh captures the current generation.
let cacheGeneration = 0;

const CATALOG_DERIVED_CACHE_KINDS = new Set([
  "country_list",
  "program_list",
  "program_detail",
  "university_detail",
  "destination_detail",
  "city_detail",
  // CMS pages may contain a live `catalog_grid` block.  We do not store the
  // block's catalogue rows in the CMS, therefore every catalogue mutation
  // invalidates page render entries as well.
  "page_detail",
]);

function boundedText(value: string | null | undefined, fallback: string): string {
  const text = String(value || fallback).replace(/\s+/g, " ").trim();
  return text.slice(0, 320);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value: unknown, maximum: number): string {
  return typeof value === "string" ? value.slice(0, maximum) : "";
}

const PUBLIC_PAGE_BLOCK_TYPES = new Set([
  "hero", "rich_text", "html_content", "stats_strip", "feature_cards", "icon_cards",
  "cta_banner", "faq", "team_grid", "office_list", "logo_grid",
  "testimonials", "section_title", "spacer_divider", "catalog_grid",
  "home_fallback_hero", "home_fallback_stats", "home_fallback_features",
  "media_text", "image_gallery", "process_steps", "quote_banner",
  "grid_box", "scroll_box", "carousel_box", "column_layout",
  "progress_bars", "counter_grid", "logo_marquee",
  WEBSITE_SOURCE_BLOCK,
]);

function publicPageBlocks(value: unknown): PublicPageBlock[] {
  if (!Array.isArray(value) || value.length > 64) return [];
  try {
    if (Buffer.byteLength(JSON.stringify(value), "utf8") > 1_048_576) return [];
  } catch {
    return [];
  }
  return value.flatMap((item, index) => {
    if (!isRecord(item) || item.isVisible === false) return [];
    const blockType = boundedString(item.blockType, 64);
    if (!PUBLIC_PAGE_BLOCK_TYPES.has(blockType)) return [];
    return [{
      blockType,
      content: isRecord(item.content) ? item.content : {},
      settings: isRecord(item.settings) ? item.settings : {},
      sortOrder: Number.isSafeInteger(item.sortOrder) ? Number(item.sortOrder) : index,
    }];
  }).sort((a, b) => a.sortOrder - b.sortOrder);
}

const PUBLIC_CATALOG_BLOCK_LIMIT = 12;

type PublicCatalogBlockConfig = {
  source: PublicCatalogPageBlockSource;
  limit: number;
  country: string;
  city: string;
  countryId?: number; cityId?: number; universityId?: number;
  degree?: string; language?: string; institutionType?: string;
};

function publicCatalogBlockConfig(block: PublicPageBlock): PublicCatalogBlockConfig | null {
  if (block.blockType !== "catalog_grid") return null;
  const source = parsePublicCatalogPageBlockSource(block.content.source);
  if (!source) return null;
  const requestedLimit = Number(block.content.limit);
  const limit = Number.isSafeInteger(requestedLimit)
    ? Math.max(1, Math.min(PUBLIC_CATALOG_BLOCK_LIMIT, requestedLimit))
    : 6;
  return {
    source,
    limit,
    country: boundedString(block.content.country, 120).trim(),
    city: boundedString(block.content.city, 120).trim(),
    countryId: Number(block.content.countryId) || undefined,
    cityId: Number(block.content.cityId) || undefined,
    universityId: Number(block.content.universityId) || undefined,
    degree: boundedString(block.content.degree, 120),
    language: boundedString(block.content.language, 120),
    institutionType: boundedString(block.content.institutionType, 120),
  };
}

type PublicCatalogBlockItem = {
  id: number;
  title: string;
  description: string;
  canonicalPath: string;
  imageUrl?: string | null;
  flagEmoji?: string | null;
};

/**
 * Resolve catalogue-backed CMS blocks just before rendering.  The CMS stores
 * only the source/filter configuration; current public rows are always read
 * from the canonical catalogue, so editors never create a second copy of
 * programme, university, destination or city data.
 */
export async function readPublicCatalogBlockItems(
  config: PublicCatalogBlockConfig,
  locale: ProgramSupportedLocale,
): Promise<PublicCatalogBlockItem[]> {
  // Resolve legacy names against the canonical taxonomy before querying.
  // Parameterized aliases preserve catalogue spelling, including Turkish I.
  const needsTaxonomy = config.countryId || config.cityId || config.country || config.city;
  const taxonomy = config.source !== "destinations" && needsTaxonomy ? await websiteCatalogTaxonomy(config.source, config.countryId) : null;
  const matches = taxonomy?.countries.filter(c => config.countryId ? c.id === config.countryId : config.country && countryMatches(config.country, c)) || [];
  const selectedCountry = matches.length === 1 ? matches[0] : null;
  const cityMatches = taxonomy?.cities.filter(c => (!selectedCountry || c.countryId === selectedCountry.id) && (config.cityId ? c.id === config.cityId : config.city && catalogName(c.name) === catalogName(config.city))) || [];
  const city = cityMatches.length === 1 ? cityMatches[0] : null;
  const country = selectedCountry || (city ? taxonomy?.countries.find(c => c.id === city.countryId) : null);
  if ((config.countryId && !country) || (config.cityId && !city)) return [];
  const countryFilter = country?.name || "";
  const universityCountryCondition = country ? sql`${universitiesTable.country} in (${sql.join(
    [...new Set(taxonomy!.universities.filter(u => countryMatches(u.country, country)).map(u => u.country))].map(name => sql`${name}`).concat(sql`NULL`), sql`, `)})` : undefined;
  const universityCityCondition = city ? sql`${universitiesTable.city} in (${sql.join(
    [...new Set(taxonomy!.universities.filter(u => catalogName(u.city || "") === catalogName(city.name)).map(u => u.city))].map(name => sql`${name}`).concat(sql`NULL`), sql`, `)})` : undefined;
  if (config.source === "programs") {
    const policy = await getPublicCatalogPolicy();
    const conditions: any[] = [eq(programsTable.isActive, true)];
    addPublicCatalogConditions(conditions, policy);
    if (universityCountryCondition) conditions.push(universityCountryCondition);
    if (universityCityCondition) conditions.push(universityCityCondition);
    if (config.universityId) conditions.push(eq(universitiesTable.id, config.universityId));
    if (config.degree) conditions.push(eq(programsTable.degree, config.degree));
    if (config.language) conditions.push(eq(programsTable.language, config.language));
    const rows = await db
      .select({
        id: programsTable.id,
        name: sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`,
        description: sql<string | null>`COALESCE(${programTranslationsTable.description}, ${programsTable.description})`,
        universityName: universitiesTable.name,
      })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .leftJoin(programTranslationsTable, and(
        eq(programTranslationsTable.programId, programsTable.id),
        eq(programTranslationsTable.locale, locale),
        eq(programTranslationsTable.status, "published"),
      ))
      .where(and(...conditions))
      .orderBy(asc(universitiesTable.name), asc(programsTable.name), asc(programsTable.id))
      .limit(config.limit);
    return rows.map((row) => ({
      id: row.id,
      title: row.name,
      description: boundedText(row.description, row.universityName),
      canonicalPath: publicCatalogPath({ locale, entityType: "program", id: row.id, name: row.name }),
    }));
  }

  if (config.source === "universities") {
    const policy = await getPublicCatalogPolicy();
    const conditions: any[] = [];
    addPublicCatalogConditions(conditions, policy);
    if (universityCountryCondition) conditions.push(universityCountryCondition);
    if (universityCityCondition) conditions.push(universityCityCondition);
    if (config.institutionType) conditions.push(eq(universitiesTable.universityType, config.institutionType));
    const rows = await db
      .select({
        id: universitiesTable.id,
        name: universitiesTable.name,
        description: universitiesTable.description,
        country: universitiesTable.country,
        city: universitiesTable.city,
      })
      .from(universitiesTable)
      .where(and(...conditions))
      .orderBy(asc(universitiesTable.name), asc(universitiesTable.id))
      .limit(config.limit);
    return rows.map((row) => ({
      id: row.id,
      title: row.name,
      description: boundedText(row.description, [row.city, row.country].filter(Boolean).join(", ") || ""),
      canonicalPath: publicCatalogPath({ locale, entityType: "university", id: row.id, name: row.name }),
    }));
  }

  if (config.source === "destinations") {
    const conditions: any[] = [eq(destinationsTable.isActive, true)];
    if (countryFilter) conditions.push(sql`lower(trim(${destinationsTable.country})) = lower(trim(${countryFilter}))`);
    const rows = await db
      .select({
        id: destinationsTable.id,
        name: destinationsTable.name,
        slug: destinationsTable.slug,
        description: destinationsTable.shortDescription,
        country: destinationsTable.country,
        heroImageUrl: destinationsTable.heroImageUrl,
        thumbnailUrl: destinationsTable.thumbnailUrl,
        flagEmoji: destinationsTable.flagEmoji,
      })
      .from(destinationsTable)
      .where(and(...conditions))
      .orderBy(asc(destinationsTable.sortOrder), asc(destinationsTable.name), asc(destinationsTable.id))
      .limit(config.limit);
    return rows.map((row) => ({
      id: row.id,
      title: row.name,
      description: boundedText(row.description, row.country),
      canonicalPath: buildPublicWebCanonicalPath({
        entityType: "DESTINATION",
        entityId: row.id,
        locale,
        slug: row.slug,
      }),
      imageUrl: row.thumbnailUrl || row.heroImageUrl,
      flagEmoji: row.flagEmoji,
    }));
  }

  const conditions: any[] = [eq(citiesTable.isActive, true), eq(countriesTable.isActive, true)];
  if (country) conditions.push(eq(countriesTable.id, country.id));
  if (city) conditions.push(eq(citiesTable.id, city.id));
  const rows = await db
    .select({
      id: citiesTable.id,
      name: citiesTable.name,
      country: countriesTable.name,
    })
    .from(citiesTable)
    .innerJoin(countriesTable, eq(citiesTable.countryId, countriesTable.id))
    .where(and(...conditions))
    .orderBy(asc(citiesTable.name), asc(citiesTable.id))
    .limit(config.limit);
  return rows.map((row) => ({
    id: row.id,
    title: row.name,
    description: row.country,
    canonicalPath: buildPublicWebCanonicalPath({
      entityType: "CITY",
      entityId: row.id,
      locale,
      slug: row.name,
    }),
  }));
}

async function hydratePublicCatalogBlocks(
  blocks: PublicPageBlock[],
  locale: ProgramSupportedLocale,
): Promise<PublicPageBlock[]> {
  const configKey = (config: PublicCatalogBlockConfig): string => JSON.stringify(config);
  const configs = new Map<string, PublicCatalogBlockConfig>();
  for (const block of blocks) {
    const config = publicCatalogBlockConfig(block);
    if (config) {
      const key = configKey(config);
      if (!configs.has(key)) configs.set(key, config);
    }
  }
  const resolved = new Map<string, PublicCatalogBlockItem[]>();
  await Promise.all(Array.from(configs.entries()).map(async ([key, config]) => {
    try {
      resolved.set(key, await readPublicCatalogBlockItems(config, locale));
    } catch (error) {
      console.error("[public-render] catalogue block failed", {
        source: config.source,
        message: error instanceof Error ? error.message : "unknown_error",
      });
      resolved.set(key, []);
    }
  }));
  return blocks.map((block) => {
    if (block.blockType !== "catalog_grid") return block;
    const config = publicCatalogBlockConfig(block);
    return {
      ...block,
      content: {
        ...block.content,
        // Stored CMS items are never catalogue facts, including when the
        // source is missing or invalid and no catalogue query was performed.
        items: config ? resolved.get(configKey(config)) || [] : [],
      },
    };
  });
}

function cacheKey(route: PublicCatalogRenderRoute): string {
  const identity = route.kind === "program_list" || route.kind === "country_list"
    ? "index"
    : route.kind === "destination_detail" || route.kind === "page_detail"
      ? route.slug
      : route.identity?.id ?? route.routeKey;
  return `${route.locale}:${route.kind}:${identity}`;
}

async function readCountryList(
  route: Extract<PublicCatalogRenderRoute, { kind: "country_list" }>,
): Promise<PublicCatalogRenderModel> {
  const directory = await readPublicCatalogCountryDirectory(route.locale);
  const copy = publicCatalogListCopy(route.locale);
  return {
    kind: "country_list",
    locale: route.locale,
    canonicalPath: route.path,
    title: copy.countryTitle,
    description: copy.countryDescription,
    indexable: true,
    countries: directory.entries.map((entry) => ({
      id: entry.country.id,
      name: entry.destination?.name || entry.country.name,
      code: entry.country.code,
      canonicalPath: entry.canonicalPath,
      universityCount: entry.universityCount,
      programCount: entry.programCount,
      featured: entry.destination?.isFeatured === true,
    })).sort((left, right) => Number(right.featured) - Number(left.featured) || left.name.localeCompare(right.name, route.locale)).slice(0, 64),
  };
}

function pruneCache(now: number): void {
  for (const [key, entry] of cache) {
    if (entry.staleUntil <= now) cache.delete(key);
  }
  while (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function saveCache(key: string, value: PublicCatalogRenderModel): void {
  const now = Date.now();
  pruneCache(now);
  cache.set(key, {
    freshUntil: now + CACHE_FRESH_MS,
    staleUntil: now + CACHE_STALE_MS,
    value,
  });
}

async function readProgramList(
  route: Extract<PublicCatalogRenderRoute, { kind: "program_list" }>,
): Promise<PublicCatalogRenderModel> {
  const policy = await getPublicCatalogPolicy();
  const conditions: any[] = [eq(programsTable.isActive, true)];
  addPublicCatalogConditions(conditions, policy);
  const localizedName = sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`;
  const [[countRow], rows] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(...conditions)),
    db
      .select({
        id: programsTable.id,
        name: localizedName,
        universityName: universitiesTable.name,
        country: universitiesTable.country,
        city: universitiesTable.city,
        degree: programsTable.degree,
        field: sql<string | null>`COALESCE(${programTranslationsTable.field}, ${programsTable.field})`,
        duration: sql<string | null>`COALESCE(${programTranslationsTable.duration}, ${programsTable.duration})`,
        language: programsTable.language,
      })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .leftJoin(programTranslationsTable, and(
        eq(programTranslationsTable.programId, programsTable.id),
        eq(programTranslationsTable.locale, route.locale),
        eq(programTranslationsTable.status, "published"),
      ))
      .where(and(...conditions))
      .orderBy(asc(universitiesTable.name), asc(localizedName), asc(programsTable.id))
      .limit(PILOT_LIST_LIMIT),
  ]);
  const copy = publicCatalogListCopy(route.locale);
  return {
    kind: "program_list",
    locale: route.locale,
    canonicalPath: route.path,
    title: copy.programTitle,
    description: copy.programDescription,
    total: Number(countRow?.count ?? 0),
    indexable: true,
    programs: rows.map((program) => ({
      ...program,
      canonicalPath: publicCatalogPath({
        locale: route.locale,
        entityType: "program",
        id: program.id,
        name: program.name,
      }),
    })),
  };
}

async function readProgramDetail(
  route: Extract<PublicCatalogRenderRoute, { kind: "program_detail" }>,
): Promise<PublicCatalogRenderModel> {
  if (!route.identity) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Program not found",
      description: "The requested program is unavailable.",
      indexable: false,
    };
  }
  const policy = await getPublicCatalogPolicy();
  const conditions: any[] = [
    eq(programsTable.id, route.identity.id),
    eq(programsTable.isActive, true),
  ];
  addPublicCatalogConditions(conditions, policy);
  const [program] = await db
    .select({
      id: programsTable.id,
      sourceName: programsTable.name,
      sourceField: programsTable.field,
      name: sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`,
      description: sql<string | null>`COALESCE(${programTranslationsTable.description}, ${programsTable.description})`,
      requirements: sql<string | null>`COALESCE(${programTranslationsTable.requirements}, ${programsTable.requirements})`,
      refundProcess: sql<string | null>`COALESCE(${programTranslationsTable.refundProcess}, ${programsTable.refundProcess})`,
      degree: programsTable.degree,
      field: sql<string | null>`COALESCE(${programTranslationsTable.field}, ${programsTable.field})`,
      duration: sql<string | null>`COALESCE(${programTranslationsTable.duration}, ${programsTable.duration})`,
      language: programsTable.language,
      tuitionFee: programsTable.tuitionFee,
      priceValidFrom: programsTable.priceValidFrom,
      priceValidUntil: programsTable.priceValidUntil,
      discountedFee: programsTable.discountedFee,
      scholarship: programsTable.scholarship,
      applicationFee: programsTable.applicationFee,
      enrollmentFee: programsTable.enrollmentFee,
      advancedFee: programsTable.advancedFee,
      depositFee: programsTable.depositFee,
      languageFee: programsTable.languageFee,
      fullProgramTuitionFee: programsTable.fullProgramTuitionFee,
      fullProgramDiscountedFee: programsTable.fullProgramDiscountedFee,
      fullProgramEnrollmentFee: programsTable.fullProgramEnrollmentFee,
      fullProgramLanguageFee: programsTable.fullProgramLanguageFee,
      currency: programsTable.currency,
      translatedLocale: programTranslationsTable.locale,
      universityId: universitiesTable.id,
      universityName: universitiesTable.name,
      universityIsActive: universitiesTable.isActive,
      country: universitiesTable.country,
      city: universitiesTable.city,
    })
    .from(programsTable)
    .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
    .leftJoin(programTranslationsTable, and(
      eq(programTranslationsTable.programId, programsTable.id),
      eq(programTranslationsTable.locale, route.locale),
      eq(programTranslationsTable.status, "published"),
    ))
    .where(and(...conditions))
    .limit(1);
  if (!program) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Program not found",
      description: "The requested program is unavailable.",
      indexable: false,
    };
  }
  const canonical = publicCatalogCanonicalState({
    requestedRouteKey: route.routeKey,
    locale: route.locale,
    entityType: "program",
    id: program.id,
    name: program.name,
  });
  const exactProgramCityMatch = and(
    ne(programsTable.universityId, program.universityId),
    sql`lower(trim(${programsTable.name})) = lower(trim(${program.sourceName}::text))`,
    program.city?.trim()
      ? sql`lower(trim(coalesce(${universitiesTable.city}, ''))) = lower(trim(${program.city.trim()}::text))`
      : sql`false`,
  );
  const sameUniversityFieldMatch = program.sourceField?.trim()
    ? and(
        eq(programsTable.universityId, program.universityId),
        sql`lower(trim(coalesce(${programsTable.field}, ''))) = lower(trim(${program.sourceField.trim()}::text))`,
      )
    : sql`false`;
  const relatedConditions: any[] = [
    eq(programsTable.isActive, true),
    ne(programsTable.id, program.id),
    or(exactProgramCityMatch, sameUniversityFieldMatch),
  ];
  addPublicCatalogConditions(relatedConditions, policy);
  const internalLinkMode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);
  const now = new Date();
  const [seoState, relatedCandidates, intakeRows, priceRows] = await Promise.all([
    resolvePublishedEntitySeoState({
      entityType: "program",
      entityId: program.id,
      locale: route.locale,
    }),
    db
      .select({
        id: programsTable.id,
        matchTier: sql<"program_city" | "university_field">`CASE WHEN ${exactProgramCityMatch} THEN 'program_city' ELSE 'university_field' END`,
        name: sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`,
        universityName: universitiesTable.name,
        degree: programsTable.degree,
        field: sql<string | null>`COALESCE(${programTranslationsTable.field}, ${programsTable.field})`,
        duration: sql<string | null>`COALESCE(${programTranslationsTable.duration}, ${programsTable.duration})`,
        language: programsTable.language,
        description: sql<string | null>`COALESCE(${programTranslationsTable.description}, ${programsTable.description})`,
        requirements: sql<string | null>`COALESCE(${programTranslationsTable.requirements}, ${programsTable.requirements})`,
        isActive: programsTable.isActive,
        tuitionFee: programsTable.tuitionFee,
        priceValidFrom: programsTable.priceValidFrom,
        priceValidUntil: programsTable.priceValidUntil,
        discountedFee: programsTable.discountedFee,
        currency: programsTable.currency,
        universityId: universitiesTable.id,
        universityCountry: universitiesTable.country,
        universityCity: universitiesTable.city,
        universityType: universitiesTable.universityType,
        universityIsActive: universitiesTable.isActive,
        universityWebsite: universitiesTable.website,
        universityHasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL AND length(trim(${universitiesTable.logoUrl})) > 0`,
      })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .leftJoin(programTranslationsTable, and(
        eq(programTranslationsTable.programId, programsTable.id),
        eq(programTranslationsTable.locale, route.locale),
        eq(programTranslationsTable.status, "published"),
      ))
      .where(and(...relatedConditions))
      .orderBy(
        sql`CASE WHEN ${exactProgramCityMatch} THEN 0 ELSE 1 END`,
        asc(universitiesTable.name),
        asc(programsTable.name),
        asc(programsTable.id),
      )
      .limit(internalLinkMode === "published" ? PUBLIC_CATALOG_RELATED_CANDIDATE_LIMIT : 0),
    db
      .select({
        id: programIntakesTable.id,
        intakeKey: programIntakesTable.intakeKey,
        academicYear: programIntakesTable.academicYear,
        startsOn: programIntakesTable.startsOn,
        applicationDeadlineAt: programIntakesTable.applicationDeadlineAt,
        capacityStatus: programIntakesTable.capacityStatus,
        deliveryMode: programIntakesTable.deliveryMode,
        campusName: institutionCampusesTable.name,
      })
      .from(programIntakesTable)
      .leftJoin(institutionCampusesTable, eq(programIntakesTable.campusId, institutionCampusesTable.id))
      .where(and(
        eq(programIntakesTable.programId, program.id),
        eq(programIntakesTable.status, "ACTIVE"),
          or(
            isNull(programIntakesTable.applicationDeadlineAt),
            gte(programIntakesTable.applicationDeadlineAt, now),
          ),
          or(
            isNull(programIntakesTable.sourceExpiresAt),
            gte(programIntakesTable.sourceExpiresAt, now),
        ),
      ))
      .orderBy(
        asc(programIntakesTable.startsOn),
        asc(programIntakesTable.academicYear),
        asc(programIntakesTable.id),
      )
      .limit(24),
    readPublicCatalogPrices([program.id], now).then(prices => prices.get(program.id) ?? []),
  ]);
  const indexableRelatedIds = internalLinkMode === "published"
    ? await readIndexableProgramIds({
      locale: route.locale,
      programIds: relatedCandidates.map((candidate) => candidate.id),
    })
    : new Set<number>();
  const eligibleRelatedPrograms = relatedCandidates
    .filter((candidate) => internalLinkMode === "published" && indexableRelatedIds.has(candidate.id));
  const exactProgramCityPrograms = eligibleRelatedPrograms.filter((candidate) => candidate.matchTier === "program_city");
  const sameUniversityFieldPrograms = eligibleRelatedPrograms.filter((candidate) => candidate.matchTier === "university_field");
  const deliveredRelatedPrograms = (exactProgramCityPrograms.length > 0
    ? exactProgramCityPrograms
    : sameUniversityFieldPrograms)
    .slice(0, PUBLIC_CATALOG_RELATED_LIMIT);
  const relatedUniversityIds = [...new Set(deliveredRelatedPrograms.map(row => row.universityId))];
  const [relatedPrices, localizedRelatedUniversities, indexableRelatedUniversityIds] = await Promise.all([
    readPublicCatalogPrices(deliveredRelatedPrograms.map(row => row.id), now),
    readPublishedLocalizedEntities({ entityType: "university", entityIds: relatedUniversityIds, locale: route.locale }),
    readIndexableUniversityIds({ locale: route.locale, universityIds: relatedUniversityIds }),
  ]);
  const relatedPrograms = deliveredRelatedPrograms.map(candidate => {
    const localizedUniversity = resolveLocalizedUniversityFields({ locale: route.locale,
      delivery: selectLocalizedEntityDelivery(localizedRelatedUniversities, candidate.universityId),
      base: { name: candidate.universityName, description: null, universityType: candidate.universityType } });
    return projectPublicProgramBrief(candidate, {
      locale: route.locale, prices: relatedPrices.get(candidate.id) ?? [],
      universityName: localizedUniversity.name, universityType: localizedUniversity.universityType,
      universityPath: indexableRelatedUniversityIds.has(candidate.universityId)
        ? publicCatalogPath({ locale: route.locale, entityType: "university", id: candidate.universityId, name: localizedUniversity.name }) : null,
    });
  });
  const prices = Object.assign(priceRows.map((price) => ({
    id: price.id,
    componentType: price.componentType,
    amountMinor: price.amountMinor.toString(),
    currencyCode: price.currencyCode,
    frequency: price.frequency,
  })), { truncated: !!priceRows.truncated });
  const verifiedTuition = prices.find((price) => price.componentType === "TUITION") || null;
  const automaticSeo = buildAutomaticEnglishDetailSeo("program", {
    name: program.name,
    description: program.description,
    universityName: program.universityName,
    city: program.city,
    country: program.country,
  });
  const fallbackDescription = route.locale === "en"
    ? automaticSeo.description
    : [program.degree, program.field, program.duration, program.universityName, program.country].filter(Boolean).join(" · ");
  const currentFees = programWithCurrentPublicFees(program, now);
  return {
    kind: "program_detail",
    locale: route.locale,
    canonicalPath: seoState.canonicalPath || canonical.canonicalPath,
    title: route.locale === "en" ? automaticSeo.title : program.name,
    description: boundedText(program.description, fallbackDescription),
    indexable: seoState.indexable && (route.locale === "en" || program.translatedLocale === route.locale),
    alternatePaths: seoState.alternates,
    relatedPrograms,
    program: {
      ...await resolvePublicCatalogLocationLinks({ locale: route.locale, country: program.country, city: program.city }),
      id: program.id,
      name: program.name,
      description: program.description || (route.locale === "en" ? automaticSeo.description : null),
      universityName: program.universityName,
      universityPath: publicCatalogPath({
        locale: route.locale,
        entityType: "university",
        id: program.universityId,
        name: program.universityName,
      }),
      universityIsActive: program.universityIsActive,
      country: program.country,
      city: program.city,
      degree: program.degree,
      requirements: program.requirements,
      refundProcess: program.refundProcess,
      field: program.field,
      duration: program.duration,
      language: program.language,
      tuitionFee: currentFees.tuitionFee,
      discountedFee: currentFees.discountedFee,
      scholarship: currentFees.scholarship,
      applicationFee: currentFees.applicationFee,
      enrollmentFee: currentFees.enrollmentFee,
      advancedFee: currentFees.advancedFee,
      depositFee: currentFees.depositFee,
      languageFee: currentFees.languageFee,
      fullProgramTuitionFee: currentFees.fullProgramTuitionFee,
      fullProgramDiscountedFee: currentFees.fullProgramDiscountedFee,
      fullProgramEnrollmentFee: currentFees.fullProgramEnrollmentFee,
      fullProgramLanguageFee: currentFees.fullProgramLanguageFee,
      currency: program.currency,
      verifiedTuition: verifiedTuition
        ? {
          amountMinor: verifiedTuition.amountMinor,
          currencyCode: verifiedTuition.currencyCode,
          frequency: verifiedTuition.frequency,
        }
        : null,
    },
    intakes: intakeRows.map((intake) => ({
      ...intake,
      applicationDeadlineAt: intake.applicationDeadlineAt?.toISOString() ?? null,
    })),
    prices,
  };
}

async function readUniversityDetail(
  route: Extract<PublicCatalogRenderRoute, { kind: "university_detail" }>,
): Promise<PublicCatalogRenderModel> {
  if (!route.identity) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "University not found",
      description: "The requested university is unavailable.",
      indexable: false,
    };
  }
  const policy = await getPublicCatalogPolicy();
  const conditions: any[] = [eq(universitiesTable.id, route.identity.id)];
  addPublicCatalogConditions(conditions, policy);
  const [university] = await db
    .select({
      id: universitiesTable.id,
      name: universitiesTable.name,
      description: universitiesTable.description,
      isActive: universitiesTable.isActive,
      country: universitiesTable.country,
      city: universitiesTable.city,
      universityType: universitiesTable.universityType,
    })
    .from(universitiesTable)
    .where(and(...conditions))
    .limit(1);
  if (!university) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "University not found",
      description: "The requested university is unavailable.",
      indexable: false,
    };
  }
  const programConditions: any[] = [
    eq(programsTable.universityId, university.id),
    eq(programsTable.isActive, true),
  ];
  addPublicCatalogConditions(programConditions, policy);
  const internalLinkMode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);
  const [[countRow], programRows, seoState, localizedDelivery] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(...programConditions)),
    db
      .select({
        id: programsTable.id,
        name: sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`,
        degree: programsTable.degree,
        field: sql<string | null>`COALESCE(${programTranslationsTable.field}, ${programsTable.field})`,
      })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .leftJoin(programTranslationsTable, and(
        eq(programTranslationsTable.programId, programsTable.id),
        eq(programTranslationsTable.locale, route.locale),
        eq(programTranslationsTable.status, "published"),
      ))
      .where(and(...programConditions))
      .orderBy(asc(programsTable.name), asc(programsTable.id))
      .limit(internalLinkMode === "published" ? PUBLIC_CATALOG_RELATED_CANDIDATE_LIMIT : PUBLIC_CATALOG_UNIVERSITY_PROGRAM_LIMIT),
    resolvePublishedEntitySeoState({
      entityType: "university",
      entityId: university.id,
      locale: route.locale,
    }),
    readPublishedLocalizedEntity({
      entityType: "university",
      entityId: university.id,
      locale: route.locale,
    }),
  ]);
  const localizedUniversity = resolveLocalizedUniversityFields({
    locale: route.locale,
    delivery: localizedDelivery,
    base: {
      name: university.name,
      description: university.description,
      universityType: university.universityType,
    },
  });
  if (!localizedUniversity.available) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "University translation not published",
      description: "The requested university translation is unavailable.",
      indexable: false,
    };
  }
  const canonical = publicCatalogCanonicalState({
    requestedRouteKey: route.routeKey,
    locale: route.locale,
    entityType: "university",
    id: university.id,
    name: localizedUniversity.name,
  });
  const indexableProgramIds = internalLinkMode === "published"
    ? await readIndexableProgramIds({
      locale: route.locale,
      programIds: programRows.map((program) => program.id),
    })
    : null;
  const deliveredPrograms = programRows
    .filter((program) => indexableProgramIds === null || indexableProgramIds.has(program.id))
    .slice(0, PUBLIC_CATALOG_UNIVERSITY_PROGRAM_LIMIT);
  const weather = await readCityWeatherSnapshotByLocation(university.city, university.country);
  return {
    kind: "university_detail",
    locale: route.locale,
    canonicalPath: localizedDelivery.snapshot?.canonicalPath || seoState.canonicalPath || canonical.canonicalPath,
    title: localizedUniversity.name,
    description: boundedText(
      localizedUniversity.description,
      [localizedUniversity.universityType, university.city, university.country].filter(Boolean).join(" · "),
    ),
    indexable: seoState.indexable,
    alternatePaths: seoState.alternates,
    university: {
      ...await resolvePublicCatalogLocationLinks({ locale: route.locale, country: university.country, city: university.city }),
      id: university.id,
      name: localizedUniversity.name,
      country: university.country,
      isActive: university.isActive,
      city: university.city,
      weather,
      universityType: localizedUniversity.universityType,
      programCount: Number(countRow?.count ?? 0),
      programs: deliveredPrograms.map((program) => ({
        ...program,
        canonicalPath: publicCatalogPath({
          locale: route.locale,
          entityType: "program",
          id: program.id,
          name: program.name,
        }),
      })),
    },
  };
}

async function readDestinationDetail(
  route: Extract<PublicCatalogRenderRoute, { kind: "destination_detail" }>,
): Promise<PublicCatalogRenderModel> {
  const routeResolution = await resolvePublishedLocalizedDestinationRoute({
    locale: route.locale,
    slug: route.slug,
  });
  const [destination] = await db
    .select({
      id: destinationsTable.id,
      name: destinationsTable.name,
      slug: destinationsTable.slug,
      country: destinationsTable.country,
      shortDescription: destinationsTable.shortDescription,
      description: destinationsTable.description,
      livingCost: destinationsTable.livingCost,
      climate: destinationsTable.climate,
      language: destinationsTable.language,
      currency: destinationsTable.currency,
      visaInfo: destinationsTable.visaInfo,
      workPermit: destinationsTable.workPermit,
      popularCities: destinationsTable.popularCities,
    })
    .from(destinationsTable)
    .where(and(
      routeResolution.destinationId
        ? eq(destinationsTable.id, routeResolution.destinationId)
        : eq(destinationsTable.slug, route.slug),
      eq(destinationsTable.isActive, true),
    ))
    .limit(1);
  if (!destination) {
    const fallback = await readCatalogCountryFallback(route.locale, route.slug);
    const editorialPublished = fallback
      ? await hasPublishedDetailContent("destination", fallback.destination.catalogCountryId, route.locale)
      : false;
    if (fallback && catalogCountryRouteAccessible({
      catalogEligible: fallback.meta.catalogEligible,
      editorialPublished,
      directoryListed: fallback.meta.directoryListed,
    })) {
      const publishedLocales = await readPublishedDetailContentLocales(
        "destination",
        fallback.destination.catalogCountryId,
        PROGRAM_SUPPORTED_LOCALES,
      );
      const alternatePaths = Object.fromEntries([...publishedLocales].map(locale => [
        locale,
        `/${locale}/countries/${fallback.destination.slug}`,
      ])) as Partial<Record<ProgramSupportedLocale, string>>;
      return {
        kind: "destination_detail", locale: route.locale,
        canonicalPath: fallback.meta.canonicalPath, title: fallback.destination.name,
        description: `Study opportunities in ${fallback.destination.name}`,
        indexable: false, alternatePaths,
        destination: { ...fallback.destination, ...fallback.stats,
          popularCities: fallback.cities.map(city => city.name), cityLinks: fallback.cities,
          universities: fallback.universities },
      };
    }
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Destination not found",
      description: "The requested study destination is unavailable.",
      indexable: false,
    };
  }

  const policy = await getPublicCatalogPolicy();
  const catalogCountry = matchCatalogCountry(destination.country, await db.select().from(countriesTable));
  const universityConditions: any[] = [
    sql`lower(trim(${universitiesTable.country})) IN (${sql.join((countryAliases(catalogCountry ?? { name: destination.country, code: destination.country })).map(alias => sql`${alias.toLowerCase().trim()}`), sql`, `)})`,
  ];
  addPublicCatalogConditions(universityConditions, policy);
  const programConditions: any[] = [
    ...universityConditions,
    eq(programsTable.isActive, true),
  ];
  addPublicCatalogConditions(programConditions, policy);
  const internalLinkMode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);

  const [[universityCount], [programCount], universityRows, seoState, localizedDelivery] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(universitiesTable)
      .where(and(...universityConditions)),
    db
      .select({ count: sql<number>`count(*)` })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(...programConditions)),
    db
      .select({
        id: universitiesTable.id,
        name: universitiesTable.name,
        city: universitiesTable.city,
        universityType: universitiesTable.universityType,
      })
      .from(universitiesTable)
      .where(and(...universityConditions))
      .orderBy(asc(universitiesTable.name), asc(universitiesTable.id))
      .limit(internalLinkMode === "published" ? PUBLIC_CATALOG_RELATED_CANDIDATE_LIMIT : PILOT_LIST_LIMIT),
    resolvePublishedEntitySeoState({
      entityType: "destination",
      entityId: destination.id,
      locale: route.locale,
    }),
    readPublishedLocalizedEntity({
      entityType: "destination",
      entityId: destination.id,
      locale: route.locale,
    }),
  ]);

  const localizedDestination = resolveLocalizedDestinationFields({
    locale: route.locale,
    delivery: localizedDelivery,
    base: {
      name: destination.name,
      shortDescription: destination.shortDescription,
      description: destination.description,
      whyStudyHere: null,
      livingCost: destination.livingCost,
      climate: destination.climate,
      language: destination.language,
      currency: destination.currency,
      visaInfo: destination.visaInfo,
      workPermit: destination.workPermit,
      popularCities: String(destination.popularCities || "")
        .split(",")
        .map((city) => city.trim())
        .filter(Boolean)
        .slice(0, 24),
    },
  });
  if (!localizedDestination.available) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Destination translation not published",
      description: "The requested destination translation is unavailable.",
      indexable: false,
    };
  }

  const canonicalPath = localizedDelivery.snapshot?.canonicalPath || seoState.canonicalPath || buildPublicWebCanonicalPath({
    entityType: "DESTINATION",
    entityId: destination.id,
    locale: route.locale,
    slug: destination.slug,
  });
  const [localizedUniversityDelivery, indexableUniversityIds] = await Promise.all([
    readPublishedLocalizedEntities({
      entityType: "university",
      entityIds: universityRows.map((university) => university.id),
      locale: route.locale,
    }),
    internalLinkMode === "published"
      ? readIndexableUniversityIds({
        locale: route.locale,
        universityIds: universityRows.map((university) => university.id),
      })
      : Promise.resolve(null),
  ]);
  const deliveredUniversities = universityRows
    .filter((university) => indexableUniversityIds === null || indexableUniversityIds.has(university.id))
    .flatMap((university) => {
      const localized = resolveLocalizedUniversityFields({
        locale: route.locale,
        delivery: selectLocalizedEntityDelivery(localizedUniversityDelivery, university.id),
        base: {
          name: university.name,
          description: null,
          universityType: university.universityType,
        },
      });
      return localized.available
        ? [{ ...university, name: localized.name, universityType: localized.universityType }]
        : [];
    })
    .slice(0, PILOT_LIST_LIMIT);
  return {
    kind: "destination_detail",
    locale: route.locale,
    canonicalPath,
    title: localizedDestination.name,
    description: boundedText(
      localizedDestination.shortDescription || localizedDestination.description,
      `Study opportunities in ${localizedDestination.name}`,
    ),
    indexable: seoState.indexable,
    alternatePaths: seoState.alternates,
    destination: {
      id: destination.id,
      countryCode: catalogCountry?.code ?? null,
      name: localizedDestination.name,
      country: destination.country,
      livingCost: localizedDestination.livingCost,
      climate: localizedDestination.climate,
      language: localizedDestination.language,
      currency: localizedDestination.currency,
      visaInfo: localizedDestination.visaInfo,
      workPermit: localizedDestination.workPermit,
      popularCities: localizedDestination.popularCities,
      cityLinks: (await Promise.all(localizedDestination.popularCities.slice(0, 24).map(async city => {
        const links = await resolvePublicCatalogLocationLinks({ locale: route.locale, country: destination.country, city });
        return links.cityPath ? { name: city, canonicalPath: links.cityPath } : null;
      }))).filter((city): city is { name: string; canonicalPath: string } => city !== null),
      universityCount: Number(universityCount?.count ?? 0),
      programCount: Number(programCount?.count ?? 0),
      universities: deliveredUniversities.map((university) => ({
        ...university,
        canonicalPath: publicCatalogPath({
          locale: route.locale,
          entityType: "university",
          id: university.id,
          name: university.name,
        }),
      })),
    },
  };
}

async function readCityDetail(
  route: Extract<PublicCatalogRenderRoute, { kind: "city_detail" }>,
): Promise<PublicCatalogRenderModel> {
  if (!route.identity) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "City not found",
      description: "The requested study city is unavailable.",
      indexable: false,
    };
  }
  const [city] = await db
    .select({
      id: citiesTable.id,
      name: citiesTable.name,
      country: countriesTable.name,
      countryCode: countriesTable.code,
      transportModes: citiesTable.transportModes,
      campusGeography: citiesTable.campusGeography,
    })
    .from(citiesTable)
    .innerJoin(countriesTable, eq(citiesTable.countryId, countriesTable.id))
    .where(and(
      eq(citiesTable.id, route.identity.id),
      eq(citiesTable.isActive, true),
      eq(countriesTable.isActive, true),
    ))
    .limit(1);
  if (!city) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "City not found",
      description: "The requested study city is unavailable.",
      indexable: false,
    };
  }
  const [externalFacts] = await db.select().from(cityExternalFactsTable)
    .where(eq(cityExternalFactsTable.cityId, city.id)).limit(1);
  const weather = await readCityWeatherSnapshot(city.id);

  const policy = await getPublicCatalogPolicy();
  const universityConditions: any[] = [
    sql`lower(trim(${universitiesTable.city})) = lower(trim(${city.name}))`,
    sql`lower(trim(${universitiesTable.country})) IN (${sql.join(countryAliases({ name: city.country, code: city.countryCode }).map(alias => sql`${alias.toLowerCase().trim()}`), sql`, `)})`,
  ];
  addPublicCatalogConditions(universityConditions, policy);
  const programConditions: any[] = [
    ...universityConditions,
    eq(programsTable.isActive, true),
  ];
  const internalLinkMode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);
  const candidateLimit = internalLinkMode === "published"
    ? PUBLIC_CATALOG_RELATED_CANDIDATE_LIMIT
    : PILOT_LIST_LIMIT;

  const [
    [universityCount],
    [programCount],
    programLanguageRows,
    universityRows,
    programRows,
    seoState,
    localizedDelivery,
  ] = await Promise.all([
    db.select({ count: sql<number>`count(*)` })
      .from(universitiesTable)
      .where(and(...universityConditions)),
    db.select({ count: sql<number>`count(*)` })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(...programConditions)),
    db.select({ language: sql<string>`min(btrim(${programsTable.language}))` })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .where(and(...programConditions, sql`nullif(btrim(${programsTable.language}), '') is not null`))
      .groupBy(sql`lower(btrim(${programsTable.language}))`)
      .orderBy(sql`lower(btrim(${programsTable.language}))`),
    db.select({
      id: universitiesTable.id,
      name: universitiesTable.name,
      country: universitiesTable.country,
      city: universitiesTable.city,
      universityType: universitiesTable.universityType,
      hasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL AND length(trim(${universitiesTable.logoUrl})) > 0`,
    })
      .from(universitiesTable)
      .where(and(...universityConditions))
      .orderBy(asc(universitiesTable.name), asc(universitiesTable.id))
      .limit(candidateLimit),
    db.select({
      id: programsTable.id,
      name: sql<string>`COALESCE(${programTranslationsTable.name}, ${programsTable.name})`,
      universityId: universitiesTable.id,
      universityName: universitiesTable.name,
      universityType: universitiesTable.universityType,
      universityCity: universitiesTable.city,
      universityCountry: universitiesTable.country,
      universityWebsite: universitiesTable.website,
      universityHasLogo: sql<boolean>`${universitiesTable.logoUrl} IS NOT NULL AND length(trim(${universitiesTable.logoUrl})) > 0`,
      universityIsActive: universitiesTable.isActive,
      isActive: programsTable.isActive,
      language: programsTable.language,
      duration: sql<string | null>`COALESCE(${programTranslationsTable.duration}, ${programsTable.duration})`,
      description: sql<string | null>`COALESCE(${programTranslationsTable.description}, ${programsTable.description})`,
      requirements: sql<string | null>`COALESCE(${programTranslationsTable.requirements}, ${programsTable.requirements})`,
      tuitionFee: programsTable.tuitionFee,
      priceValidFrom: programsTable.priceValidFrom,
      priceValidUntil: programsTable.priceValidUntil,
      discountedFee: programsTable.discountedFee,
      currency: programsTable.currency,
      degree: programsTable.degree,
      field: sql<string | null>`COALESCE(${programTranslationsTable.field}, ${programsTable.field})`,
    })
      .from(programsTable)
      .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
      .leftJoin(programTranslationsTable, and(
        eq(programTranslationsTable.programId, programsTable.id),
        eq(programTranslationsTable.locale, route.locale),
        eq(programTranslationsTable.status, "published"),
      ))
      .where(and(...programConditions))
      .orderBy(asc(universitiesTable.name), asc(programsTable.name), asc(programsTable.id))
      .limit(candidateLimit),
    resolvePublishedEntitySeoState({
      entityType: "city",
      entityId: city.id,
      locale: route.locale,
    }),
    readPublishedLocalizedEntity({
      entityType: "city",
      entityId: city.id,
      locale: route.locale,
    }),
  ]);

  const localizedCity = resolveLocalizedCityFields({
    locale: route.locale,
    delivery: localizedDelivery,
    base: { name: city.name, country: city.country, description: null },
  });
  if (!localizedCity.available) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "City translation not published",
      description: "The requested city translation is unavailable.",
      indexable: false,
    };
  }

  const [localizedUniversities, indexableUniversityIds, indexableProgramIds] = await Promise.all([
    readPublishedLocalizedEntities({
      entityType: "university",
      entityIds: universityRows.map(university => university.id),
      locale: route.locale,
    }),
    internalLinkMode === "published"
      ? readIndexableUniversityIds({
        locale: route.locale,
        universityIds: universityRows.map((university) => university.id),
      })
      : Promise.resolve(null),
    internalLinkMode === "published"
      ? readIndexableProgramIds({
        locale: route.locale,
        programIds: programRows.map((program) => program.id),
      })
      : Promise.resolve(null),
  ]);
  const universities = universityRows
    .filter((university) => indexableUniversityIds === null || indexableUniversityIds.has(university.id))
    .flatMap((university) => {
      const localized = resolveLocalizedUniversityFields({
        locale: route.locale,
        delivery: selectLocalizedEntityDelivery(localizedUniversities, university.id),
        base: { name: university.name, description: null, universityType: university.universityType },
      });
      return localized.available
        ? [{
          id: university.id,
          name: localized.name,
          universityType: localized.universityType,
          logoUrl: courseFinderUniversityLogoUrl(university.id, university.hasLogo),
          canonicalPath: publicCatalogPath({
            locale: route.locale,
            entityType: "university",
            id: university.id,
            name: localized.name,
          }),
        }]
        : [];
    })
    .slice(0, PILOT_LIST_LIMIT);
  const deliveredProgramRows = programRows
    .filter((program) => indexableProgramIds === null || indexableProgramIds.has(program.id))
    .slice(0, PILOT_LIST_LIMIT);
  const programUniversityIds = [...new Set(deliveredProgramRows.map(program => program.universityId))];
  const [cityProgramPrices, localizedProgramUniversities, indexableProgramUniversityIds] = await Promise.all([
    readPublicCatalogPrices(deliveredProgramRows.map(program => program.id)),
    readPublishedLocalizedEntities({ entityType: "university", entityIds: programUniversityIds, locale: route.locale }),
    internalLinkMode === "published"
      ? readIndexableUniversityIds({ locale: route.locale, universityIds: programUniversityIds })
      : Promise.resolve(null),
  ]);
  const programs = deliveredProgramRows
    .flatMap((program) => {
      const localizedUniversity = resolveLocalizedUniversityFields({
        locale: route.locale,
        delivery: selectLocalizedEntityDelivery(localizedProgramUniversities, program.universityId),
        base: {
          name: program.universityName,
          description: null,
          universityType: program.universityType,
        },
      });
      if (!localizedUniversity.available) return [];
      const programPath = publicCatalogPath({ locale: route.locale, entityType: "program", id: program.id, name: program.name });
      let website: string | null = null;
      try {
        const parsed = new URL(program.universityWebsite ?? "");
        if ((parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && !parsed.password) website = parsed.href;
      } catch { /* Invalid catalogue websites are not public links. */ }
      return [{
        id: program.id,
        name: program.name,
        universityName: localizedUniversity.name,
        universityId: program.universityId,
        universityPath: indexableProgramUniversityIds === null || indexableProgramUniversityIds.has(program.universityId)
          ? publicCatalogPath({ locale: route.locale, entityType: "university", id: program.universityId, name: localizedUniversity.name })
          : undefined,
        universityType: localizedUniversity.universityType,
        universityCity: program.universityCity,
        universityCountry: program.universityCountry,
        universityLogoUrl: courseFinderUniversityLogoUrl(program.universityId, program.universityHasLogo),
        universityWebsite: website,
        universityIsActive: program.universityIsActive,
        isActive: program.isActive,
        language: program.language,
        duration: program.duration,
        description: program.description,
        requirements: publicCatalogRequirements(program.requirements, { canonicalPath: programPath, id: program.id }),
        tuition: projectPublicTuition(program, cityProgramPrices.get(program.id) ?? []),
        degree: program.degree,
        field: program.field,
        canonicalPath: publicCatalogPath({
          locale: route.locale,
          entityType: "program",
          id: program.id,
          name: program.name,
        }),
      }];
    });
  const canonicalPath = localizedDelivery.snapshot?.canonicalPath
    || seoState.canonicalPath
    || buildPublicWebCanonicalPath({
      entityType: "CITY",
      entityId: city.id,
      locale: route.locale,
      slug: city.name,
    });
  return {
    kind: "city_detail",
    locale: route.locale,
    canonicalPath,
    title: localizedCity.name,
    description: boundedText(
      localizedCity.description,
      `Study opportunities in ${localizedCity.name}, ${localizedCity.country}`,
    ),
    indexable: Boolean(localizedDelivery.snapshot) && seoState.indexable,
    alternatePaths: localizedDelivery.snapshot ? seoState.alternates : {},
    city: {
      ...await resolvePublicCatalogLocationLinks({ locale: route.locale, country: city.country, city: city.name }),
      id: city.id,
      name: localizedCity.name,
      country: localizedCity.country,
      countryCode: city.countryCode,
      filterCountry: universityRows[0]?.country ?? city.country,
      filterCity: universityRows[0]?.city ?? city.name,
      description: localizedCity.description,
      universityCount: Number(universityCount?.count ?? 0),
      programCount: Number(programCount?.count ?? 0),
      programLanguages: programLanguageRows.map(row => row.language),
      transportModes: city.transportModes,
      campusGeography: city.campusGeography,
      weather,
      externalFacts: externalFacts ? {
        climateProvider: externalFacts.climateProvider,
        climateSourceUrl: externalFacts.climateSourceUrl,
        climateSummary: externalFacts.climateSummary,
        climateAnnualAverageC: externalFacts.climateAnnualAverageC,
        climateMonths: externalFacts.climateMonths,
        climateVerifiedAt: externalFacts.climateVerifiedAt?.toISOString() ?? null,
        housingProvider: externalFacts.housingProvider,
        housingSourceUrl: externalFacts.housingSourceUrl,
        housingSummary: externalFacts.housingSummary,
        housingFormats: externalFacts.housingFormats,
        housingVerifiedAt: externalFacts.housingVerifiedAt?.toISOString() ?? null,
      } : null,
      universities,
      programs,
    },
  };
}

async function readArticleDetail(
  route: Extract<PublicCatalogRenderRoute, { kind: "article_detail" }>,
): Promise<PublicCatalogRenderModel> {
  if (!route.identity) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Guide not found",
      description: "The requested guide is unavailable.",
      indexable: false,
    };
  }
  const [post] = await db
    .select({
      id: websiteBlogPostsTable.id,
      title: websiteBlogPostsTable.title,
      slug: websiteBlogPostsTable.slug,
      excerpt: websiteBlogPostsTable.excerpt,
      content: websiteBlogPostsTable.content,
      locale: websiteBlogPostsTable.locale,
      metaTitle: websiteBlogPostsTable.metaTitle,
      metaDescription: websiteBlogPostsTable.metaDescription,
      translations: websiteBlogPostsTable.translationsJson,
      publishedAt: websiteBlogPostsTable.publishedAt,
      updatedAt: websiteBlogPostsTable.updatedAt,
      categoryId: websiteBlogPostsTable.categoryId,
      featuredImageUrl: websiteBlogPostsTable.featuredImageUrl,
      authorId: websiteBlogPostsTable.authorId,
    })
    .from(websiteBlogPostsTable)
    .where(and(
      eq(websiteBlogPostsTable.id, route.identity.id),
      eq(websiteBlogPostsTable.status, "published"),
      isNotNull(websiteBlogPostsTable.publishedAt),
      lte(websiteBlogPostsTable.publishedAt, new Date()),
    ))
    .limit(1);
  if (!post || !post.publishedAt) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Guide not found",
      description: "The requested guide is unavailable.",
      indexable: false,
    };
  }

  const baseContent = isRecord(post.content) ? post.content : {};
  const baseSeo = isRecord(baseContent.seo) ? baseContent.seo : {};
  const categoryRows = await db.select().from(websiteBlogCategoriesTable);
  const categoryTrail = blogCategoryTrail(categoryRows, post.categoryId).map(category => ({
    name: category.name,
    canonicalPath: `/${route.locale}/blog?category=${encodeURIComponent(category.slug)}`,
  }));
  const [author] = post.authorId ? await db.select({ firstName: usersTable.firstName, lastName: usersTable.lastName })
    .from(usersTable).where(eq(usersTable.id, post.authorId)).limit(1) : [];
  const translations = isRecord(post.translations) ? post.translations : {};
  const translated = isRecord(translations[route.locale])
    ? translations[route.locale] as Record<string, unknown>
    : null;
  const sourceLocale = String(post.locale || "en").toLowerCase();
  const translationAvailable = route.locale === sourceLocale
    || Boolean(
      translated
      && boundedString(translated.title, 500).trim()
      && boundedString(translated.body, 200_000).trim(),
    );
  const title = translationAvailable && translated
    ? boundedString(translated.title, 500).trim()
    : post.title;
  const body = translationAvailable && translated
    ? boundedString(translated.body, 200_000)
    : boundedString(baseContent.body, 200_000);
  const excerpt = translationAvailable && translated
    ? boundedString(translated.excerpt, 2_000).trim() || null
    : post.excerpt;
  const metaTitle = translationAvailable && translated
    ? boundedString(translated.metaTitle, 500).trim()
    : post.metaTitle;
  const metaDescription = translationAvailable && translated
    ? boundedString(translated.metaDescription, 2_000).trim()
    : post.metaDescription;
  const localizedSeo = translationAvailable && translated ? translated : baseSeo;
  const editorial = translationAvailable && translated?readLocalizedBlogEditorial(baseSeo,translated.editorial??{}):readBlogEditorial(baseSeo);
  if(!editorial.sourceLabels && Array.isArray(baseContent.sources))editorial.sourceLabels=Object.fromEntries(baseContent.sources.flatMap(source=>isRecord(source)&&typeof source.url==='string'&&typeof source.title==='string'?[[source.url,source.title]]:[]));
  const guideImage=post.featuredImageUrl||`/api/public/web/guides/${post.slug}-${post.id}/visual.png?locale=${route.locale}`;
  const ogTitle = boundedString(localizedSeo.ogTitle, 500).trim() || null;
  const ogDescription = boundedString(localizedSeo.ogDescription, 2_000).trim() || null;
  const ogImageUrl = boundedString(baseSeo.ogImageUrl, 2_048).trim() || guideImage;
  const twitterTitle = boundedString(localizedSeo.twitterTitle, 500).trim() || null;
  const twitterDescription = boundedString(localizedSeo.twitterDescription, 2_000).trim() || null;
  const twitterImageUrl = boundedString(baseSeo.twitterImageUrl, 2_048).trim() || guideImage;
  const readTimeValue = Number(baseContent.readTime);
  const seoState = await resolvePublishedEntitySeoState({
    entityType: "article",
    entityId: post.id,
    locale: route.locale,
  });
  const configuredCanonical = boundedString(baseSeo.canonicalUrl, 2_048).trim();
  const canonicalPattern = new RegExp(`^/${route.locale}/guides/[a-z0-9-]+-${post.id}$`);
  const canonicalPath = (canonicalPattern.test(configuredCanonical) ? configuredCanonical : null) || seoState.canonicalPath || buildPublicWebCanonicalPath({
    entityType: "ARTICLE",
    entityId: post.id,
    locale: route.locale,
    slug: post.slug,
  });
  const internalLinkMode = parsePublicWebInternalLinkMode(process.env.PUBLIC_WEB_INTERNAL_LINK_MODE);
  const relatedCandidates = internalLinkMode === "published" && post.categoryId !== null
    ? await db
      .select({
        id: websiteBlogPostsTable.id,
        title: websiteBlogPostsTable.title,
        slug: websiteBlogPostsTable.slug,
        excerpt: websiteBlogPostsTable.excerpt,
        content: websiteBlogPostsTable.content,
        locale: websiteBlogPostsTable.locale,
        translations: websiteBlogPostsTable.translationsJson,
        publishedAt: websiteBlogPostsTable.publishedAt,
      })
      .from(websiteBlogPostsTable)
      .where(and(
        ne(websiteBlogPostsTable.id, post.id),
        eq(websiteBlogPostsTable.categoryId, post.categoryId),
        eq(websiteBlogPostsTable.status, "published"),
        isNotNull(websiteBlogPostsTable.publishedAt),
        lte(websiteBlogPostsTable.publishedAt, new Date()),
        or(
          eq(websiteBlogPostsTable.locale, route.locale),
          sql`${websiteBlogPostsTable.translationsJson} ? ${route.locale}`,
        ),
      ))
      .orderBy(desc(websiteBlogPostsTable.publishedAt), desc(websiteBlogPostsTable.id))
      .limit(PUBLIC_CATALOG_RELATED_CANDIDATE_LIMIT)
    : [];
  const localizedRelatedCandidates = relatedCandidates.flatMap((candidate) => {
    if (!candidate.publishedAt) return [];
    const candidateTranslations = isRecord(candidate.translations) ? candidate.translations : {};
    const candidateTranslation = isRecord(candidateTranslations[route.locale])
      ? candidateTranslations[route.locale] as Record<string, unknown>
      : null;
    const candidateIsSource = String(candidate.locale || "en").toLowerCase() === route.locale;
    const candidateTitle = candidateIsSource
      ? candidate.title.trim()
      : boundedString(candidateTranslation?.title, 500).trim();
    const candidateBody = candidateIsSource
      ? boundedString(isRecord(candidate.content) ? candidate.content.body : null, 200_000).trim()
      : boundedString(candidateTranslation?.body, 200_000).trim();
    if (!candidateTitle || !candidateBody) return [];
    return [{
      id: candidate.id,
      title: candidateTitle,
      excerpt: candidateIsSource
        ? candidate.excerpt
        : boundedString(candidateTranslation?.excerpt, 2_000).trim() || null,
      publishedAt: candidate.publishedAt.toISOString(),
      canonicalPath: buildPublicWebCanonicalPath({
        entityType: "ARTICLE",
        entityId: candidate.id,
        locale: route.locale,
        slug: candidate.slug,
      }),
    }];
  });
  const indexableRelatedIds = await readIndexableArticleIds({
    locale: route.locale,
    articleIds: localizedRelatedCandidates.map((candidate) => candidate.id),
  });
  const relatedArticles = localizedRelatedCandidates
    .filter((candidate) => indexableRelatedIds.has(candidate.id))
    .slice(0, PUBLIC_GUIDE_RELATED_LIMIT);
  return {
    kind: "article_detail",
    locale: route.locale,
    canonicalPath,
    title: metaTitle || title,
    description: boundedText(metaDescription || excerpt, title),
    indexable: seoState.indexable && baseSeo.robotsIndex !== false && translationAvailable && body.trim().length > 0,
    alternatePaths: seoState.alternates,
    social: {
      robotsFollow: baseSeo.robotsFollow !== false,
      ogTitle,
      ogDescription,
      ogImageUrl,
      twitterTitle,
      twitterDescription,
      twitterImageUrl,
    },
    relatedArticles,
    article: {
      id: post.id,
      title,
      excerpt,
      body,
      editorial,
      categories: categoryTrail,
      imageUrl: guideImage,
      authorName: editorial.authorName || (editorial.authorType==='Person'&&author?[author.firstName,author.lastName].filter(Boolean).join(' '):'Find And Study'),
      publishedAt: post.publishedAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
      readTime: blogPresentation(body, editorial).readTime,
    },
  };
}

export async function readPageDetail(
  route: Extract<PublicCatalogRenderRoute, { kind: "page_detail" }>,
): Promise<PublicCatalogRenderModel> {
  const pages = await db
    .select({
      id: websitePagesTable.id,
      title: websitePagesTable.title,
      slug: websitePagesTable.slug,
      template: websitePagesTable.template,
      locale: websitePagesTable.locale,
      metaTitle: websitePagesTable.metaTitle,
      metaDescription: websitePagesTable.metaDescription,
      publishedAt: websitePagesTable.publishedAt,
    })
    .from(websitePagesTable)
    .where(and(
      or(eq(websitePagesTable.slug, route.slug), eq(websitePagesTable.slug, `/${route.slug}`)),
      eq(websitePagesTable.status, "published"),
      isNotNull(websitePagesTable.publishedAt),
      lte(websitePagesTable.publishedAt, new Date()),
    ))
    .limit(2);
  // Ambiguous legacy aliases must not select an arbitrary published page.
  const page = pages.length === 1 ? pages[0] : null;
  if (!page || !page.publishedAt) {
    const fallback = readPublicPageFallback(route.slug, route.locale);
    if (fallback) return fallback;
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Page not found",
      description: "The requested page is unavailable.",
      indexable: false,
    };
  }
  const [version] = await db
    .select({
      versionNumber: websitePageVersionsTable.versionNumber,
      blocksSnapshot: websitePageVersionsTable.blocksSnapshot,
      metaSnapshot: websitePageVersionsTable.metaSnapshot,
      publishedAt: websitePageVersionsTable.publishedAt,
    })
    .from(websitePageVersionsTable)
    .where(and(
      eq(websitePageVersionsTable.pageId, page.id),
      isNotNull(websitePageVersionsTable.publishedAt),
      lte(websitePageVersionsTable.publishedAt, new Date()),
    ))
    .orderBy(desc(websitePageVersionsTable.versionNumber))
    .limit(1);
  if (!version || !version.publishedAt) {
    const fallback = readPublicPageFallback(route.slug, route.locale);
    if (fallback) return fallback;
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Page not found",
      description: "The requested page has no published version.",
      indexable: false,
    };
  }

  const metaSnapshot = isRecord(version.metaSnapshot) ? version.metaSnapshot : {};
  const snapshotTranslations = isRecord(metaSnapshot.translationsJson)
    ? metaSnapshot.translationsJson
    : {};
  const translation = isRecord(snapshotTranslations[route.locale])
    ? snapshotTranslations[route.locale] as Record<string, unknown>
    : null;
  const translationFields = translation && isRecord(translation.fields)
    ? translation.fields
    : translation;
  const sourceLocale = String(page.locale || "en").toLowerCase();
  const source = route.locale === sourceLocale;
  const sourceTitle = boundedString(metaSnapshot.title, 500).trim() || page.title;
  const sourceMetaTitle = boundedString(metaSnapshot.metaTitle, 500).trim() || page.metaTitle || "";
  const sourceMetaDescription = boundedString(metaSnapshot.metaDescription, 2_000).trim() || page.metaDescription || "";
  const expandGlobals = async (snapshot: unknown) => {
    if (!Array.isArray(snapshot) || snapshot.length > 64 || Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 1_048_576) return [];
    const globals = snapshot.filter(b => b?.blockType === "global_block" && b.isVisible !== false);
    const ids = globals.map(b => Number(b.content?.globalComponentId)).filter(id => Number.isSafeInteger(id) && id > 0);
    const rows = ids.length ? await db.select().from(websiteGlobalComponentsTable)
      .where(and(eq(websiteGlobalComponentsTable.isActive, true), sql`${websiteGlobalComponentsTable.id} in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`)) : [];
    return snapshot.flatMap(block => {
      if (block?.blockType !== "global_block") return [block];
      const component = rows.find(row => row.id === Number(block.content?.globalComponentId));
      if (!component || block.isVisible === false) return [];
      return [{ ...block, blockType: component.componentType, content: component.content }];
    });
  };
  const sourceBlocks = publicPageBlocks(await expandGlobals(version.blocksSnapshot));
  const translatedTitle = boundedString(translationFields?.title, 500).trim();
  const translatedBlocks = publicPageBlocks(await expandGlobals(translation?.blocks));
  const hasPublishedTranslation = source || Boolean(translation && translatedTitle && translatedBlocks.length > 0);
  // A missing/partial locale must remain useful to a visitor: show the
  // canonical source-language snapshot as a visible fallback.  The
  // `hasPublishedTranslation` flag below keeps that fallback out of
  // indexing, hreflang and sitemap projections.
  const title = source || !hasPublishedTranslation ? sourceTitle : translatedTitle;
  const metaTitle = source || !hasPublishedTranslation
    ? sourceMetaTitle
    : boundedString(translationFields?.metaTitle, 500).trim();
  const metaDescription = source || !hasPublishedTranslation
    ? sourceMetaDescription
    : boundedString(translationFields?.metaDescription, 2_000).trim();
  const rawBlocks = source || !hasPublishedTranslation ? sourceBlocks : translatedBlocks;
  const generatedSeo = buildWebsiteSeoDraft({ title, locale: route.locale, blocks: rawBlocks });
  const blocks = await hydratePublicCatalogBlocks(rawBlocks, route.locale);
  const translationAvailable = Boolean(title && blocks.length > 0);
  if (!translationAvailable) {
    return {
      kind: "not_found",
      locale: route.locale,
      canonicalPath: route.path,
      title: "Page not found",
      description: "The requested page is unavailable in this language.",
      indexable: false,
    };
  }
  const seoState = await resolvePublishedEntitySeoState({
    entityType: "page",
    entityId: page.id,
    locale: route.locale,
  });
  const canonicalPath = ["home", "about"].includes(route.slug) ? `/${route.locale}${route.slug === "home" ? "" : "/about"}` : seoState.canonicalPath || buildPublicWebCanonicalPath({
    entityType: "PAGE",
    entityId: page.id,
    locale: route.locale,
    slug: page.slug,
  });
  const sourceTemplate = findWebsiteSourceTemplate(metaSnapshot.template ?? page.template);
  return {
    kind: "page_detail",
    locale: route.locale,
    canonicalPath,
    title: metaTitle || generatedSeo.metaTitle,
    description: boundedText(metaDescription || generatedSeo.metaDescription, title),
    indexable: hasPublishedTranslation && metaSnapshot.robotsIndex === true && seoState.indexable,
    alternatePaths: hasPublishedTranslation ? seoState.alternates : {},
    page: {
      id: page.id,
      title,
      slug: page.slug,
      ...(sourceTemplate ? { template: sourceTemplate.id } : {}),
      versionNumber: version.versionNumber,
      publishedAt: version.publishedAt.toISOString(),
      blocks,
      seo: Object.fromEntries(["canonicalUrl", "ogTitle", "ogDescription", "ogImageUrl", "twitterTitle", "twitterDescription", "twitterImageUrl", "robotsFollow"].flatMap(key => {
        const translatedValue = !source && hasPublishedTranslation ? translationFields?.[key] : undefined;
        const generatedValue = key in generatedSeo ? generatedSeo[key as keyof typeof generatedSeo] : undefined;
        const value = [translatedValue, metaSnapshot[key], generatedValue]
          .find(candidate => typeof candidate === "boolean" || (typeof candidate === "string" && candidate.trim().length > 0));
        return typeof value === "string" || typeof value === "boolean" ? [[key, value]] : [];
      })),
    },
  };
}

async function loadModel(route: PublicCatalogRenderRoute): Promise<PublicCatalogRenderModel> {
  if (route.kind === "country_list") return readCountryList(route);
  if (route.kind === "program_list") return readProgramList(route);
  if (route.kind === "program_detail") return readProgramDetail(route);
  if (route.kind === "university_detail") return readUniversityDetail(route);
  if (route.kind === "destination_detail") return readDestinationDetail(route);
  if (route.kind === "city_detail") return readCityDetail(route);
  if (route.kind === "article_detail") return readArticleDetail(route);
  return readPageDetail(route);
}

function refresh(key: string, route: PublicCatalogRenderRoute): Promise<PublicCatalogRenderModel> {
  const current = inFlight.get(key);
  if (current) return current;
  const generation = cacheGeneration;
  let pending: Promise<PublicCatalogRenderModel>;
  pending = loadModel(route)
    .then(async (value) => {
      value.consentCopy = readPublicConsentCopy(route.locale);
      const kind = value.kind.replace(/_detail$/, "") as DetailLayoutKind;
      if (DETAIL_LAYOUT_KINDS.includes(kind)) value.detailLayout = await readPublishedDetailLayout(kind);
      let contentId: number | undefined;
      if (value.kind === "program_detail") contentId = value.program.id;
      if (value.kind === "university_detail") contentId = value.university.id;
      if (value.kind === "city_detail") contentId = value.city.id;
      if (value.kind === "destination_detail") {
        contentId = value.destination.catalogCountryId ?? matchCatalogCountry(value.destination.country, await db.select().from(countriesTable))?.id;
        value.destination.catalogCountryId = contentId;
      }
      if (contentId && DETAIL_LAYOUT_KINDS.includes(kind)) value.editorial = await readPublishedDetailContent(kind, contentId, route.locale);
      if (generation === cacheGeneration && route.kind !== "city_detail" && route.kind !== "program_detail") saveCache(key, value);
      return value;
    })
    .finally(() => {
      // An invalidation can remove this promise while it is running and a
      // subsequent request can already have installed a newer one.  Never
      // let the old promise delete that newer in-flight entry.
      if (inFlight.get(key) === pending) inFlight.delete(key);
    });
  inFlight.set(key, pending);
  return pending;
}

async function getBasePublicCatalogRenderModel(
  route: PublicCatalogRenderRoute,
): Promise<{ value: PublicCatalogRenderModel; cacheStatus: PublicCatalogRenderCacheStatus }> {
  const key = cacheKey(route);
  // City and program cards include time-bound prices and admission flags: coalesce concurrent
  // reads, but never replay a cached value after its evidence may have expired.
  if (route.kind === "city_detail" || route.kind === "program_detail") {
    const coalesced = inFlight.has(key);
    return { value: await refresh(key, route), cacheStatus: coalesced ? "COALESCED" : "MISS" };
  }
  const now = Date.now();
  const entry = cache.get(key);
  if (entry?.freshUntil && entry.freshUntil > now) {
    return { value: entry.value, cacheStatus: "HIT" };
  }
  if (entry?.staleUntil && entry.staleUntil > now) {
    void refresh(key, route).catch((error) => {
      console.error("[public-render] stale refresh failed", {
        routeKind: route.kind,
        message: error instanceof Error ? error.message : "unknown_error",
      });
    });
    return { value: entry.value, cacheStatus: "STALE" };
  }
  const coalesced = inFlight.has(key);
  const value = await refresh(key, route);
  return { value, cacheStatus: coalesced ? "COALESCED" : "MISS" };
}

export function getPublicCatalogCacheGeneration(): number { return cacheGeneration; }

/** Link authority is read fresh, outside the long-lived page cache. A withdrawn
 * target must not remain linked because an unrelated source page was cached. */
export async function getPublicCatalogRenderModel(route:PublicCatalogRenderRoute):Promise<{value:PublicCatalogRenderModel;cacheStatus:PublicCatalogRenderCacheStatus}>{
  const result=await getBasePublicCatalogRenderModel(route);
  const value={...result.value};
  const ref=value.kind==='article_detail'?{kind:'article' as const,id:value.article.id}:value.kind==='program_detail'?{kind:'program' as const,id:value.program.id}:value.kind==='university_detail'?{kind:'university' as const,id:value.university.id}:value.kind==='city_detail'?{kind:'city' as const,id:value.city.id}:value.kind==='destination_detail'&&value.destination.catalogCountryId?{kind:'destination' as const,id:value.destination.catalogCountryId}:undefined;
  if(ref){
    try{
      const navigation=await readPublicContentNavigation({locale:route.locale,ref,...(value.kind==='article_detail'?{body:value.article.body,bindings:value.article.editorial?.linkBindings}:{})});
      value.contentLinks=navigation.links;
      if(value.kind==='article_detail'&&navigation.body!==undefined)value.article={...value.article,body:navigation.body};
    }catch{value.contentLinks=[];if(value.kind==='article_detail')value.article={...value.article,body:resolveBlogBodyLinks(value.article.body,[],[],route.locale)};console.error('[content-network] Related content unavailable');}
    if(value.kind==='article_detail')value.relatedArticles=[];
  }
  return {...result,value};
}

export function applyPublicCatalogRenderCacheInvalidation(input: PublicCatalogInvalidation = {}): number {
  if (input.detailTemplate) invalidatePublishedDetailLayout(input.detailTemplate);
  let removed = 0;
  const candidateKeys = new Set([...cache.keys(), ...inFlight.keys()]);
  const matches = (key: string): boolean => {
    const [locale, kind, identity] = key.split(":");
    const localeMatches = !input.locale || input.locale === locale;
    if (input.detailTemplate) return localeMatches && kind === `${input.detailTemplate}_detail`;
    return localeMatches && (!input.entityType
      || input.entityType === "all"
      || (input.entityType === "catalog" && CATALOG_DERIVED_CACHE_KINDS.has(kind))
      || (input.entityType === "program" && (
        kind === "country_list"
        || kind === "program_list"
        || kind === "city_detail"
        || kind === "page_detail"
        || (kind === "program_detail" && input.entityId !== undefined && identity === String(input.entityId))
      ))
      || (input.entityType === "university" && (
        kind === "country_list" || kind === "program_list" || kind === "program_detail" || kind === "page_detail" || kind === "city_detail"
        || (kind === "university_detail" && input.entityId !== undefined && identity === String(input.entityId))
      ))
      || (input.entityType === "destination" && (kind === "country_list" || kind === "destination_detail" || kind === "page_detail"))
      || (input.entityType === "city" && (kind === "city_detail" || kind === "page_detail"))
      || (input.entityType === "article" && kind === "article_detail"
        && input.entityId !== undefined && identity === String(input.entityId))
      || (input.entityType === "page" && kind === "page_detail"));
  };
  for (const key of candidateKeys) {
    if (matches(key)) {
      cache.delete(key);
      inFlight.delete(key);
      removed += 1;
    }
  }
  // Other catalogue consumers (Course Finder) also key their caches by this generation.
  // A mutation must advance it even when no SSR entry happens to be cached.
  cacheGeneration += 1;
  return removed;
}

export function invalidatePublicCatalogRenderCache(input: PublicCatalogInvalidation = {}): number {
  const removed = applyPublicCatalogRenderCacheInvalidation(input);
  publicCatalogInvalidationBus.publish(input);
  return removed;
}
