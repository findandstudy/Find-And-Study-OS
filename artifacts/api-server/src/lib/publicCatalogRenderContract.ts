import { BLOG_NON_CHAPTER, blogChapterLinks, blogPresentation, blogReadingTools, blogReadingLabels } from "@workspace/api-zod";
import { contentNetworkTitles } from "@workspace/api-zod";
import { blogArticleStructuredData } from "@workspace/api-zod";
import { buildOrganizationSchema, CORPORATE_FACTS } from "@workspace/corporate-facts";
import {
  WEBSITE_SOURCE_BLOCK, findWebsiteSourceTemplate, renderWebsiteSourceContent, renderWebsiteSourceHeading,
  websiteBreadcrumbNode, websiteFaqNode, websitePageStructuredData, websiteSiteSchemaNodes,
} from "@workspace/api-zod/website-source-page";
import { projectPublicTuition, publicMinorAmount, publicCurrency } from "./publicCatalogTuition";
import { JSDOM } from "jsdom";
import { renderReusableEditorial } from "./reusableEditorialRender";
import { renderServiceEditorial } from "./serviceEditorialRender";
import { publicCatalogRequirements } from "./publicCatalogRequirements";
import { detailContentPresentationOverrides, parseDetailContent, resolveDetailTemplateContent, type DetailContent, type DetailContentSection } from "./websiteDetailContentContract";
import type { DetailSectionPresentation } from "./websiteDetailLayoutContract";
import type { PublicCityWeatherSnapshot } from "./cityWeather";
import {
  PROGRAM_SUPPORTED_LOCALES,
  type ProgramSupportedLocale,
} from "./programTranslationContract";
import {
  parsePublicCatalogRouteKey,
  type PublicCatalogRouteIdentity,
} from "./publicCatalogRouteContract";
import { websiteRobotsDirective, type WebsiteSeoTechnicalPolicy } from "./websiteSeoTechnicalPolicy";

export type PublicWebRenderMode = "off" | "allowlist" | "all";

export const PUBLIC_WEB_RESERVED_PAGE_SLUGS = new Set([
  "about", "countries", "destinations", "cities", "programs", "universities", "blog",
  "guides", "contact", "login", "register", "agency", "agency-application",
  "student", "staff", "admin", "agent", "institution", "accommodation",
  "instructor", "embed", "api", "sitemaps", "robots.txt", "sitemap.xml",
]);

export function isReservedPublicPageSlug(value: unknown): boolean {
  return /^_detail-(layout|content)-/i.test(String(value ?? "")) || PUBLIC_WEB_RESERVED_PAGE_SLUGS.has(String(value ?? "").trim().toLowerCase());
}

export type PublicPageBlock = {
  blockType: string;
  content: Record<string, unknown>;
  settings: Record<string, unknown>;
  sortOrder: number;
};

/**
 * Module-local data sources that a CMS page may render from the public
 * catalogue.  These are references only: the page stores the source name and
 * the renderer reads current, public catalogue rows at request time.
 */
export const PUBLIC_CATALOG_PAGE_BLOCK_SOURCES = [
  "programs", "universities", "destinations", "cities",
] as const;

export type PublicCatalogPageBlockSource = typeof PUBLIC_CATALOG_PAGE_BLOCK_SOURCES[number];

export function parsePublicCatalogPageBlockSource(value: unknown): PublicCatalogPageBlockSource | null {
  const source = String(value ?? "").trim().toLowerCase();
  return (PUBLIC_CATALOG_PAGE_BLOCK_SOURCES as readonly string[]).includes(source)
    ? source as PublicCatalogPageBlockSource
    : null;
}

export type PublicCatalogRenderRoute =
  | {
      kind: "country_list";
      locale: ProgramSupportedLocale;
      path: string;
    }
  | {
      kind: "program_list";
      locale: ProgramSupportedLocale;
      path: string;
    }
  | {
      kind: "program_detail";
      locale: ProgramSupportedLocale;
      path: string;
      routeKey: string;
      identity: PublicCatalogRouteIdentity | null;
    }
  | {
      kind: "university_detail";
      locale: ProgramSupportedLocale;
      path: string;
      routeKey: string;
      identity: PublicCatalogRouteIdentity | null;
    }
  | {
      kind: "destination_detail";
      locale: ProgramSupportedLocale;
      path: string;
      slug: string;
    }
  | {
      kind: "city_detail";
      locale: ProgramSupportedLocale;
      path: string;
      routeKey: string;
      identity: PublicCatalogRouteIdentity | null;
    }
  | {
      kind: "article_detail";
      locale: ProgramSupportedLocale;
      path: string;
      routeKey: string;
      identity: PublicCatalogRouteIdentity | null;
    }
  | {
      kind: "page_detail";
      locale: ProgramSupportedLocale;
      path: string;
      slug: string;
    };

export type PublicCatalogRenderModel = PublicCatalogRenderModelData & {
  contentLinks?: import('@workspace/api-zod').ContentLink[];
  editorial?: import("./websiteDetailContentContract").DetailContent | null;
  detailLayout?: import("./websiteDetailLayoutContract").DetailLayout;
  consentCopy?: {
    title: string;
    description: string;
    essentialOnly: string;
    acceptAll: string;
  };
};
type PublicCatalogRenderModelData =
  | {
      kind: "not_found";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: false;
    }
  | {
      kind: "country_list";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: true;
      countries: Array<{
        id: number;
        name: string;
        code: string;
        canonicalPath: string;
        universityCount: number;
        programCount: number;
        featured: boolean;
      }>;
    }
  | {
      kind: "program_list";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      total: number;
      indexable: true;
      programs: Array<{
        id: number;
        name: string;
        universityName: string;
        country: string;
        city: string | null;
        degree: string | null;
        field: string | null;
        duration: string | null;
        language: string | null;
        canonicalPath: string;
      }>;
    }
  | {
      kind: "program_detail";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: boolean;
      alternatePaths: Partial<Record<ProgramSupportedLocale, string>>;
      relatedPrograms: Array<{
        id: number;
        name: string;
        universityName: string;
        degree: string | null;
        field: string | null;
        canonicalPath: string;
      }>;
      program: {
        id: number;
        name: string;
        description: string | null;
        universityName: string;
        universityPath: string;
        universityIsActive?: boolean;
        countryPath?: string | null;
        cityPath?: string | null;
        country: string;
        city: string | null;
        degree: string | null;
        field: string | null;
        duration: string | null;
        language: string | null;
        tuitionFee: number | null;
        discountedFee: number | null;
        scholarship?: number | null;
        applicationFee?: number | null;
        enrollmentFee?: number | null;
        advancedFee?: number | null;
        depositFee?: number | null;
        languageFee?: number | null;
        fullProgramTuitionFee?: number | null;
        fullProgramDiscountedFee?: number | null;
        fullProgramEnrollmentFee?: number | null;
        fullProgramLanguageFee?: number | null;
        currency: string | null;
        verifiedTuition?: {
          amountMinor: string;
          currencyCode: string;
          frequency: string;
        } | null;
        requirements?: string | null;
        refundProcess?: string | null;
      };
      intakes?: Array<{
        id: string;
        intakeKey: string;
        academicYear: number;
        startsOn: string | null;
        applicationDeadlineAt: string | null;
        capacityStatus: string;
        deliveryMode: string;
        campusName: string | null;
      }>;
      prices?: Array<{
        id: string;
        componentType: string;
        amountMinor: string;
        currencyCode: string;
        frequency: string;
      }> & { truncated?: boolean };
    }
  | {
      kind: "university_detail";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: boolean;
      alternatePaths: Partial<Record<ProgramSupportedLocale, string>>;
      university: {
        id: number;
        name: string;
        isActive?: boolean;
        countryPath?: string | null;
        cityPath?: string | null;
        country: string;
        city: string | null;
        universityType: string | null;
        weather?: PublicCityWeatherSnapshot | null;
        programCount: number;
        programs: Array<{
          id: number;
          name: string;
          degree: string | null;
          field: string | null;
          canonicalPath: string;
        }>;
      };
    }
  | {
      kind: "destination_detail";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: boolean;
      alternatePaths: Partial<Record<ProgramSupportedLocale, string>>;
      destination: {
        id: number | null;
        catalogCountryId?: number;
        countryCode?: string | null;
        cityLinks?: Array<{ name: string; canonicalPath: string }>;
        name: string;
        country: string;
        livingCost: string | null;
        climate: string | null;
        language: string | null;
        currency: string | null;
        visaInfo: string | null;
        workPermit: string | null;
        popularCities: string[];
        universityCount: number;
        programCount: number;
        universities: Array<{
          id: number;
          name: string;
          city: string | null;
          universityType: string | null;
          canonicalPath: string;
        }>;
      };
    }
  | {
      kind: "city_detail";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: boolean;
      alternatePaths: Partial<Record<ProgramSupportedLocale, string>>;
      city: {
        countryPath?: string | null;
        cityPath?: string | null;
        id: number;
        name: string;
        country: string;
        countryCode: string;
        filterCountry?: string;
        filterCity?: string;
        description: string | null;
        universityCount: number;
        programCount: number;
        programLanguages: string[];
        transportModes?: string[];
        campusGeography?: string | null;
        weather?: PublicCityWeatherSnapshot | null;
        externalFacts?: {
          climateProvider: string | null;
          climateSourceUrl: string | null;
          climateSummary: string | null;
          climateAnnualAverageC: number | null;
          climateMonths: Array<{ month: string; highC?: number; lowC?: number; condition?: string }>;
          climateVerifiedAt: string | null;
          housingProvider: string | null;
          housingSourceUrl: string | null;
          housingSummary: string | null;
          housingFormats: Array<{ name: string; area?: string; priceFrom?: number; currency?: string; billingPeriod?: string; url?: string }>;
          housingVerifiedAt: string | null;
        } | null;
        universities: Array<{
          id: number;
          name: string;
          universityType: string | null;
          logoUrl: string | null;
          canonicalPath: string;
        }>;
        programs: Array<{
          id: number;
          name: string;
          universityName: string;
          universityId?: number;
          universityPath?: string;
          universityType?: string | null;
          universityCity?: string | null;
          universityCountry?: string | null;
          universityLogoUrl?: string | null;
          universityWebsite?: string | null;
          universityIsActive?: boolean;
          isActive?: boolean;
          language?: string | null;
          duration?: string | null;
          description?: string | null;
          requirements?: string | null;
          tuition?: ReturnType<typeof projectPublicTuition>;
          degree: string | null;
          field: string | null;
          canonicalPath: string;
        }>;
      };
    }
  | {
      kind: "article_detail";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: boolean;
      alternatePaths: Partial<Record<ProgramSupportedLocale, string>>;
      social: {
        robotsFollow: boolean;
        ogTitle: string | null;
        ogDescription: string | null;
        ogImageUrl: string | null;
        twitterTitle: string | null;
        twitterDescription: string | null;
        twitterImageUrl: string | null;
      };
      relatedArticles: Array<{
        id: number;
        title: string;
        excerpt: string | null;
        publishedAt: string;
        canonicalPath: string;
      }>;
      article: {
        id: number;
        title: string;
        excerpt: string | null;
        body: string;
        editorial?: import("@workspace/api-zod").BlogEditorial;
        categories?: Array<{ name: string; canonicalPath: string }>;
        imageUrl?: string | null;
        authorName?: string | null;
        publishedAt: string;
        updatedAt: string;
        readTime: number | null;
      };
    }
  | {
      kind: "page_detail";
      locale: ProgramSupportedLocale;
      canonicalPath: string;
      title: string;
      description: string;
      indexable: boolean;
      alternatePaths: Partial<Record<ProgramSupportedLocale, string>>;
      page: {
        id: number;
        title: string;
        slug: string;
        template?: string;
        versionNumber: number;
        publishedAt: string;
        blocks: PublicPageBlock[];
        seo?: Record<string, string | boolean>;
      };
    };

const MAX_ALLOWLIST_ENTRIES = 64;
const MAX_RENDER_PATH_LENGTH = 512;

type RenderCopy = {
  programs: string;
  countries: string;
  degree: string;
  field: string;
  duration: string;
  language: string;
  location: string;
  tuition: string;
  institutionType: string;
};

const RENDER_COPY: Record<ProgramSupportedLocale, RenderCopy> = {
  en: { programs: "Programs", countries: "Countries", degree: "Degree", field: "Field", duration: "Duration", language: "Language", location: "Location", tuition: "Tuition", institutionType: "Institution type" },
  tr: { programs: "Programlar", countries: "Ülkeler", degree: "Derece", field: "Alan", duration: "Süre", language: "Eğitim dili", location: "Konum", tuition: "Öğrenim ücreti", institutionType: "Kurum türü" },
  ar: { programs: "البرامج", countries: "الدول", degree: "الدرجة", field: "المجال", duration: "المدة", language: "لغة الدراسة", location: "الموقع", tuition: "الرسوم الدراسية", institutionType: "نوع المؤسسة" },
  fr: { programs: "Programmes", countries: "Pays", degree: "Diplôme", field: "Domaine", duration: "Durée", language: "Langue", location: "Lieu", tuition: "Frais de scolarité", institutionType: "Type d’établissement" },
  ru: { programs: "Программы", countries: "Страны", degree: "Степень", field: "Направление", duration: "Продолжительность", language: "Язык", location: "Местоположение", tuition: "Стоимость обучения", institutionType: "Тип учреждения" },
  fa: { programs: "برنامه‌ها", countries: "کشورها", degree: "مقطع", field: "رشته", duration: "مدت", language: "زبان", location: "مکان", tuition: "شهریه", institutionType: "نوع مؤسسه" },
  zh: { programs: "课程", countries: "国家", degree: "学位", field: "专业领域", duration: "学制", language: "授课语言", location: "地点", tuition: "学费", institutionType: "院校类型" },
  hi: { programs: "कार्यक्रम", countries: "देश", degree: "डिग्री", field: "विषय क्षेत्र", duration: "अवधि", language: "भाषा", location: "स्थान", tuition: "शिक्षण शुल्क", institutionType: "संस्थान का प्रकार" },
  es: { programs: "Programas", countries: "Países", degree: "Título", field: "Área", duration: "Duración", language: "Idioma", location: "Ubicación", tuition: "Matrícula", institutionType: "Tipo de institución" },
  id: { programs: "Program", countries: "Negara", degree: "Gelar", field: "Bidang", duration: "Durasi", language: "Bahasa", location: "Lokasi", tuition: "Biaya kuliah", institutionType: "Jenis institusi" },
  ur: { programs: "پروگرام", countries: "ممالک", degree: "ڈگری", field: "شعبہ", duration: "مدت", language: "زبان", location: "مقام", tuition: "ٹیوشن فیس", institutionType: "ادارے کی قسم" },
  tk: { programs: "Maksatnamalar", countries: "Ýurtlar", degree: "Dereje", field: "Ugyr", duration: "Dowamlylygy", language: "Dil", location: "Ýerleşýän ýeri", tuition: "Okuw tölegi", institutionType: "Edaranyň görnüşi" },
  ky: { programs: "Программалар", countries: "Өлкөлөр", degree: "Даража", field: "Багыт", duration: "Узактыгы", language: "Тил", location: "Жайгашкан жери", tuition: "Окуу акысы", institutionType: "Мекеменин түрү" },
  kk: { programs: "Бағдарламалар", countries: "Елдер", degree: "Дәреже", field: "Сала", duration: "Ұзақтығы", language: "Тіл", location: "Орналасуы", tuition: "Оқу ақысы", institutionType: "Мекеме түрі" },
  uz: { programs: "Dasturlar", countries: "Mamlakatlar", degree: "Daraja", field: "Yo‘nalish", duration: "Davomiyligi", language: "Til", location: "Joylashuv", tuition: "O‘qish to‘lovi", institutionType: "Muassasa turi" },
  tg: { programs: "Барномаҳо", countries: "Кишварҳо", degree: "Дараҷа", field: "Соҳа", duration: "Давомнокӣ", language: "Забон", location: "Ҷойгиршавӣ", tuition: "Ҳаққи таҳсил", institutionType: "Навъи муассиса" },
  bn: { programs: "প্রোগ্রাম", countries: "দেশ", degree: "ডিগ্রি", field: "বিষয়", duration: "সময়কাল", language: "ভাষা", location: "অবস্থান", tuition: "টিউশন ফি", institutionType: "প্রতিষ্ঠানের ধরন" },
  pt: { programs: "Programas", countries: "Países", degree: "Grau", field: "Área", duration: "Duração", language: "Idioma", location: "Localização", tuition: "Mensalidade", institutionType: "Tipo de instituição" },
  ne: { programs: "कार्यक्रमहरू", countries: "देशहरू", degree: "डिग्री", field: "विषय", duration: "अवधि", language: "भाषा", location: "स्थान", tuition: "शिक्षण शुल्क", institutionType: "संस्थाको प्रकार" },
  vi: { programs: "Chương trình", countries: "Quốc gia", degree: "Bằng cấp", field: "Lĩnh vực", duration: "Thời lượng", language: "Ngôn ngữ", location: "Địa điểm", tuition: "Học phí", institutionType: "Loại hình cơ sở" },
  ko: { programs: "프로그램", countries: "국가", degree: "학위", field: "전공 분야", duration: "기간", language: "언어", location: "위치", tuition: "학비", institutionType: "기관 유형" },
  uk: { programs: "Програми", countries: "Країни", degree: "Ступінь", field: "Галузь", duration: "Тривалість", language: "Мова", location: "Розташування", tuition: "Вартість навчання", institutionType: "Тип закладу" },
  it: { programs: "Programmi", countries: "Paesi", degree: "Titolo", field: "Area", duration: "Durata", language: "Lingua", location: "Località", tuition: "Retta", institutionType: "Tipo di istituzione" },
};

const OTHER_OPTIONS_COPY: Record<ProgramSupportedLocale, string> = {
  en: "Other options", tr: "Diğer seçenekler", ar: "خيارات أخرى", fr: "Autres options", ru: "Другие варианты",
  fa: "گزینه‌های دیگر", zh: "其他选择", hi: "अन्य विकल्प", es: "Otras opciones", id: "Pilihan lain",
  ur: "دیگر اختیارات", tk: "Beýleki mümkinçilikler", ky: "Башка варианттар", kk: "Басқа нұсқалар",
  uz: "Boshqa variantlar", tg: "Имконоти дигар", bn: "অন্যান্য বিকল্প", pt: "Outras opções",
  ne: "अन्य विकल्पहरू", vi: "Lựa chọn khác", ko: "다른 옵션", uk: "Інші варіанти", it: "Altre opzioni",
};

export function resolvePublicRenderOrigin(config: {
  releaseId?: string;
  appBaseUrl?: string;
  publicSiteUrl?: string;
}): string {
  const candidates = /^staging(?:-|$)/i.test(config.releaseId ?? "")
    ? [config.appBaseUrl, config.publicSiteUrl]
    : [config.publicSiteUrl];

  for (const value of candidates) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
    } catch {
      // Continue to the next deployment setting or the public site default.
    }
  }
  return CORPORATE_FACTS.canonicalUrl;
}

export function parsePublicWebRenderMode(value: unknown): PublicWebRenderMode {
  const normalized = String(value ?? "").trim().toLocaleLowerCase("en-US");
  return normalized === "allowlist" || normalized === "all"
    ? normalized
    : "off";
}

export function parsePublicWebRenderAllowlist(value: unknown): Set<string> {
  const entries = String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) =>
      item.length >= 4
      && item.length <= MAX_RENDER_PATH_LENGTH
      && item.startsWith("/")
      && !item.includes("//")
      && !item.includes("?")
      && !item.includes("#")
      && !item.includes(".."),
    )
    .slice(0, MAX_ALLOWLIST_ENTRIES);
  return new Set(entries);
}

export function matchPublicCatalogRenderPath(
  rawPath: unknown,
): PublicCatalogRenderRoute | null {
  const path = String(rawPath ?? "");
  if (path.length > MAX_RENDER_PATH_LENGTH || path.includes("//")) return null;
  const segments = path.split("/").filter(Boolean);
  const locale = segments[0] as ProgramSupportedLocale;
  if (!PROGRAM_SUPPORTED_LOCALES.includes(locale)) return null;
  if (segments.length === 1) {
    return { kind: "page_detail", locale, path, slug: "home" };
  }
  if (segments.length === 2 && segments[1] === "countries") {
    return { kind: "country_list", locale, path };
  }
  if (segments.length === 2 && segments[1] === "programs") {
    return { kind: "program_list", locale, path };
  }
  if (segments.length === 2 && ["about", "contact", "blog"].includes(segments[1])) {
    return { kind: "page_detail", locale, path, slug: segments[1] };
  }
  if (segments.length === 3 && segments[1] === "programs") {
    return {
      kind: "program_detail",
      locale,
      path,
      routeKey: segments[2],
      identity: parsePublicCatalogRouteKey(segments[2]),
    };
  }
  if (segments.length === 3 && segments[1] === "universities") {
    return {
      kind: "university_detail",
      locale,
      path,
      routeKey: segments[2],
      identity: parsePublicCatalogRouteKey(segments[2]),
    };
  }
  if (segments.length === 3 && segments[1] === "cities") {
    return {
      kind: "city_detail",
      locale,
      path,
      routeKey: segments[2],
      identity: parsePublicCatalogRouteKey(segments[2]),
    };
  }
  if (
    segments.length === 3
    && (segments[1] === "destinations" || segments[1] === "countries")
    && segments[2].length <= 180
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(segments[2])
  ) {
    return {
      kind: "destination_detail",
      locale,
      path,
      slug: segments[2],
    };
  }
  if (segments.length === 3 && segments[1] === "guides") {
    return {
      kind: "article_detail",
      locale,
      path,
      routeKey: segments[2],
      identity: parsePublicCatalogRouteKey(segments[2]),
    };
  }
  if (
    segments.length === 2
    && segments[1].length <= 180
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(segments[1])
    && !isReservedPublicPageSlug(segments[1])
  ) {
    return {
      kind: "page_detail",
      locale,
      path,
      slug: segments[1],
    };
  }
  return null;
}

export function shouldRenderPublicCatalogPath(input: {
  path: unknown;
  mode: unknown;
  allowlist: unknown;
}): PublicCatalogRenderRoute | null {
  const route = matchPublicCatalogRenderPath(input.path);
  if (!route) return null;
  const mode = parsePublicWebRenderMode(input.mode);
  if (mode === "off") return null;
  if (mode === "allowlist") {
    const allowlist = parsePublicWebRenderAllowlist(input.allowlist);
    if (!allowlist.has(route.path)) return null;
  }
  return route;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SSR_UNIVERSITY_TYPE_LABELS: Record<string, Partial<Record<ProgramSupportedLocale, string>>> = {
  public: { en: "Public", tr: "Devlet", ar: "حكومية", fr: "Publique", ru: "Государственный", fa: "دولتی", zh: "公立", hi: "सार्वजनिक", es: "Pública", id: "Negeri" },
  private: { en: "Private", tr: "Özel", ar: "خاصة", fr: "Privée", ru: "Частный", fa: "خصوصی", zh: "私立", hi: "निजी", es: "Privada", id: "Swasta" },
  foundation: { en: "Foundation", tr: "Vakıf" },
};
function ssrCountryName(name: string, countryCode: string | null | undefined, locale: ProgramSupportedLocale): string {
  if (locale === "en" && name.trim()) return name.trim();
  const fallbackCodes: Record<string, string> = { turkey: "TR", "türkiye": "TR", "united kingdom": "GB", uk: "GB", canada: "CA", latvia: "LV", "united states": "US", usa: "US", "united arab emirates": "AE", uae: "AE" };
  const code = countryCode?.trim().toUpperCase() || fallbackCodes[name.trim().toLocaleLowerCase("en-US")];
  if (!code || !/^[A-Z]{2}$/.test(code)) return name;
  try { return new Intl.DisplayNames([locale], { type: "region" }).of(code) || name; }
  catch { return name; }
}
function ssrCityName(name: string, country: string, locale: ProgramSupportedLocale): string {
  // Localized entity snapshots own public display names. The renderer must not
  // invent locale-specific spellings that can drift from AI-reviewed content.
  return name;
}
function ssrInstitutionName(name: string, country: string, locale: ProgramSupportedLocale): string {
  return name;
}
function ssrUniversityType(value: string | null | undefined, locale: ProgramSupportedLocale): string | null {
  const key = value?.trim().toLocaleLowerCase("en-US");
  if (!key) return null;
  return SSR_UNIVERSITY_TYPE_LABELS[key]?.[locale] ?? SSR_UNIVERSITY_TYPE_LABELS[key]?.en ?? value!.trim();
}

function ssrProgramName(value: string, locale: ProgramSupportedLocale): string {
  return value;
}
function ssrFieldName(value: string | null | undefined, locale: ProgramSupportedLocale): string | null {
  if (!value) return null;
  if (locale !== "tr") return value;
  return ({ medicine: "Tıp", engineering: "Mühendislik", business: "İşletme", "computer science": "Bilgisayar Bilimleri", "social sciences": "Sosyal Bilimler", "natural sciences": "Fen Bilimleri", health: "Sağlık Bilimleri", law: "Hukuk", arts: "Sanat", education: "Eğitim", architecture: "Mimarlık" } as Record<string, string>)[value.trim().toLocaleLowerCase("en-US")] ?? value;
}
function ssrDegreeName(value: string | null | undefined, locale: ProgramSupportedLocale): string | null {
  if (!value || locale !== "tr") return value ?? null;
  return ({ associate: "Ön Lisans", bachelor: "Lisans", master: "Yüksek Lisans", doctorate: "Doktora", phd: "Doktora", foundation: "Hazırlık" } as Record<string, string>)[value.trim().toLocaleLowerCase("en-US")] ?? value;
}
function ssrDuration(value: string | null | undefined, locale: ProgramSupportedLocale): string | null {
  return value && locale === "tr" ? value.replace(/\bMonths?\b/giu, "Ay").replace(/\bYears?\b/giu, "Yıl") : value ?? null;
}

function renderConsentShell(model: PublicCatalogRenderModel): string {
  const copy = model.consentCopy;
  if (!copy) return "";
  return `<aside class="public-consent-shell fixed bottom-0 left-0 right-0 z-50 bg-background/95 border-t border-border shadow-2xl" role="region" aria-label="${escapeHtml(copy.title)}">
    <div class="max-w-7xl mx-auto px-4 py-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center gap-4">
      <div class="flex-1 min-w-0"><p class="text-sm font-semibold text-foreground leading-snug">${escapeHtml(copy.title)}</p><p class="text-xs text-muted-foreground mt-0.5 leading-relaxed">${escapeHtml(copy.description)}</p></div>
      <div class="flex items-center gap-2 shrink-0 self-end sm:self-auto"><button type="button" data-cookie-consent-choice="essential" class="inline-flex items-center justify-center rounded-lg border border-input bg-background px-3 h-8 text-xs">${escapeHtml(copy.essentialOnly)}</button><button type="button" data-cookie-consent-choice="all" class="inline-flex items-center justify-center rounded-lg bg-primary text-primary-foreground px-4 h-8 text-xs">${escapeHtml(copy.acceptAll)}</button></div>
    </div>
  </aside>`;
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

const HYBRID_CONTENT_KEYS: Record<DetailContent["kind"], ReadonlySet<string>> = {
  program: new Set(["hero", "overview", "requirements"]),
  university: new Set(["hero", "overview"]),
  destination: new Set(["hero", "overview"]),
  city: new Set(["hero", "overview"]),
};
const templateNumber = (value: unknown, locale: string) => typeof value === "number" && Number.isFinite(value) ? new Intl.NumberFormat(locale).format(value) : null;
const templateList = (value: unknown) => Array.isArray(value) ? value.map(item => typeof item === "string" ? item : item && typeof item === "object" && "name" in item ? String(item.name) : "").filter(Boolean).join(" · ") || null : null;
const templateWeather = (weather: PublicCityWeatherSnapshot | null | undefined, locale: string): Record<string, string | null> => ({
  "weather.temperature": weather ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(weather.temperatureC)}°C` : null,
  "weather.feelsLike": weather ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(weather.feelsLikeC)}°C` : null,
  "weather.description": weather?.description ?? null,
  "weather.humidity": weather ? `${new Intl.NumberFormat(locale).format(weather.humidityPercent)}%` : null,
  "weather.windSpeed": weather?.windSpeedMps == null ? null : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(weather.windSpeedMps)} m/s`,
});
function detailTemplateVariablesForModel(model: PublicCatalogRenderModel): Record<string, string | null> {
  if (model.kind === "destination_detail") return {
    "destination.name": ssrCountryName(model.destination.name, model.destination.countryCode, model.locale), "destination.country": ssrCountryName(model.destination.country, model.destination.countryCode, model.locale),
    "destination.shortDescription": model.description, "destination.description": model.description,
    "destination.language": model.destination.language, "destination.currency": model.destination.currency,
    "destination.climate": model.destination.climate, "destination.livingCost": model.destination.livingCost,
    "destination.visaInfo": model.destination.visaInfo, "destination.workPermit": model.destination.workPermit,
    "stats.universityCount": templateNumber(model.destination.universityCount, model.locale),
    "stats.programCount": templateNumber(model.destination.programCount, model.locale),
    "stats.cityCount": templateNumber(model.destination.cityLinks?.length ?? model.destination.popularCities.length, model.locale),
  };
  if (model.kind === "city_detail") return {
    "city.name": ssrCityName(model.city.name, model.city.country, model.locale), "city.country": ssrCountryName(model.city.country, null, model.locale), "city.description": model.city.description,
    "city.universityCount": templateNumber(model.city.universityCount, model.locale), "city.programCount": templateNumber(model.city.programCount, model.locale),
    "city.programLanguages": templateList(model.city.programLanguages), "city.transportModes": templateList(model.city.transportModes),
    "city.campusGeography": model.city.campusGeography ?? null, "city.climateSummary": model.city.externalFacts?.climateSummary ?? null,
    "city.climateAverage": model.city.externalFacts?.climateAnnualAverageC == null ? null : `${new Intl.NumberFormat(model.locale, { maximumFractionDigits: 1 }).format(model.city.externalFacts.climateAnnualAverageC)}°C`,
    "city.housingSummary": model.city.externalFacts?.housingSummary ?? null, "city.housingFormats": templateList(model.city.externalFacts?.housingFormats),
    ...templateWeather(model.city.weather, model.locale),
  };
  if (model.kind === "university_detail") return {
    "university.name": ssrInstitutionName(model.university.name, model.university.country, model.locale), "university.country": ssrCountryName(model.university.country, null, model.locale), "university.city": model.university.city ? ssrCityName(model.university.city, model.university.country, model.locale) : null,
    "university.type": ssrUniversityType(model.university.universityType, model.locale), "stats.programCount": templateNumber(model.university.programCount, model.locale),
    ...templateWeather(model.university.weather, model.locale),
  };
  if (model.kind === "program_detail") {
    const tuition = model.program.verifiedTuition ? publicMinorAmount(model.program.verifiedTuition.amountMinor, model.program.verifiedTuition.currencyCode) : model.program.tuitionFee;
    const currency = model.program.verifiedTuition?.currencyCode ?? model.program.currency;
    const money = (value: number | null | undefined) => value == null || !currency ? null : new Intl.NumberFormat(model.locale, { style: "currency", currency }).format(value);
    return {
      "program.name": ssrProgramName(model.program.name, model.locale), "program.degree": ssrDegreeName(model.program.degree, model.locale), "program.field": ssrFieldName(model.program.field, model.locale),
      "program.language": model.program.language, "program.duration": ssrDuration(model.program.duration, model.locale), "program.tuitionFee": money(tuition),
      "program.discountedFee": money(model.program.discountedFee), "program.scholarship": money(model.program.scholarship), "program.currency": currency,
      "program.applicationFee": money(model.program.applicationFee), "program.enrollmentFee": money(model.program.enrollmentFee), "program.depositFee": money(model.program.depositFee),
      "program.advancedFee": money(model.program.advancedFee), "program.languageFee": money(model.program.languageFee),
      "program.requirements": model.program.requirements ?? null, "program.refundProcess": model.program.refundProcess ?? null,
      "university.name": ssrInstitutionName(model.program.universityName, model.program.country, model.locale), "university.country": ssrCountryName(model.program.country, null, model.locale), "university.city": model.program.city ? ssrCityName(model.program.city, model.program.country, model.locale) : null,
      "stats.intakeCount": templateNumber(model.intakes?.length ?? 0, model.locale), "stats.relatedProgramCount": templateNumber(model.relatedPrograms.length, model.locale),
    };
  }
  return {};
}

function localizeTurkishDetailText(value: string, model: PublicCatalogRenderModel): string {
  return value;
}

function localizeDetailContent(content: DetailContent, model: PublicCatalogRenderModel): DetailContent {
  if (model.locale !== "tr") return content;
  const text = (value: string | undefined) => value === undefined ? undefined : localizeTurkishDetailText(value, model);
  return {
    ...content,
    seo: content.seo ? Object.fromEntries(Object.entries(content.seo).map(([key, value]) => [key, text(value) ?? ""])) as DetailContent["seo"] : undefined,
    templateSections: content.templateSections?.map(item => ({ ...item, title: text(item.title), body: text(item.body) })),
    sections: content.sections.map(section => ({
      ...section,
      title: text(section.title) ?? "",
      body: text(section.body),
      hero: section.hero ? Object.fromEntries(Object.entries(section.hero).map(([key, item]) => [key, typeof item === "string" && !key.endsWith("Href") && !key.endsWith("Color") ? text(item) : item])) : undefined,
      cards: section.cards?.map(item => ({ ...item, title: text(item.title) ?? "", body: text(item.body) ?? "" })),
      table: section.table ? { columns: section.table.columns.map(item => text(item) ?? ""), rows: section.table.rows.map(row => row.map(item => text(item) ?? "")) } : undefined,
      steps: section.steps?.map(item => ({ title: text(item.title) ?? "", body: text(item.body) ?? "" })),
      images: section.images?.map(item => ({ ...item, alt: text(item.alt) ?? "", caption: text(item.caption) })),
      questions: section.questions?.map(item => ({ question: text(item.question) ?? "", answer: text(item.answer) ?? "" })),
      sources: section.sources.map(item => ({ ...item, label: text(item.label) ?? "" })),
    })),
  };
}
function detailContentForModel(model: PublicCatalogRenderModel): DetailContent | null {
  const content = parseDetailContent(model.editorial);
  const entityId = model.kind === "program_detail" ? model.program.id : model.kind === "university_detail" ? model.university.id
    : model.kind === "city_detail" ? model.city.id : model.kind === "destination_detail" ? model.destination.catalogCountryId : null;
  if (!content || content.locale !== model.locale || content.entityId !== entityId || `${content.kind}_detail` !== model.kind) return null;
  const resolved = resolveDetailTemplateContent(content, detailTemplateVariablesForModel(model));
  return resolved ? localizeDetailContent(resolved, model) : null;
}

function isPublicEditorInstruction(value: string | null | undefined): boolean {
  const text = String(value ?? "").trim();
  if (!text) return false;
  return /^(?:Edit the .+ section for .+ from this page\.|(?:Current )?.+ for .+ (?:is|are) (?:shown together with|supplied from) the (?:current )?(?:connected )?source records\.|Bu sayfadan .+ için .+ bölümünü düzenleyin\.|.+ için mevcut içerik ve katalog kayıtları birlikte gösterilir\.)$/iu.test(text);
}

function renderDetailContentSection(section: DetailContentSection, wrapped: boolean): string {
  const cardsClass = section.key === "climate" ? "detail-climate-ribbon" : section.key === "housing" ? "detail-housing-strip" : ["services", "support"].includes(section.key) ? "detail-service-grid" : "detail-editorial-cards";
  const cards = section.cards?.map((card, index) => `<article><span class="detail-editorial-index">${String(index + 1).padStart(2, "0")}</span><h3>${card.href ? `<a href="${escapeHtml(card.href)}" rel="noopener noreferrer">${escapeHtml(card.title)}</a>` : escapeHtml(card.title)}</h3><p>${escapeHtml(card.body)}</p></article>`).join("") || "";
  const images = section.images?.slice(0, 3).map(image => `<figure><img loading="lazy" decoding="async" src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}" width="800" height="560" /></figure>`).join("") || "";
  const table = section.table ? `<div class="detail-editorial-table" role="region" aria-label="${escapeHtml(section.title)}" tabindex="0"><table><caption>${escapeHtml(section.title)}</caption><thead><tr>${section.table.columns.map(column => `<th scope="col">${escapeHtml(column)}</th>`).join("")}</tr></thead><tbody>${section.table.rows.map(row => `<tr>${row.map((cell,index) => index ? `<td>${escapeHtml(cell)}</td>` : `<th scope="row">${escapeHtml(cell)}</th>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
  const steps = section.steps ? `<ol class="detail-editorial-steps">${section.steps.map((step, index) => `<li><span>${index + 1}</span><div><h3>${escapeHtml(step.title)}</h3><p>${escapeHtml(step.body)}</p></div></li>`).join("")}</ol>` : "";
  const faq = section.questions?.length ? `<div class="detail-editorial-faq">${section.questions.map(item => `<details><summary>${escapeHtml(item.question)}</summary><p>${escapeHtml(item.answer)}</p></details>`).join("")}</div>` : "";
  const evidence = section.sources.length > 0 && section.reviewedOn
    ? `<footer class="detail-editorial-evidence">${section.sources.map(source => `<cite><a href="${escapeHtml(source.url)}" rel="noopener noreferrer">${escapeHtml(source.label)}</a></cite>`).join(" · ")} <time datetime="${section.reviewedOn}">${section.reviewedOn}</time></footer>`
    : "";
  const publicBody = isPublicEditorInstruction(section.body) ? "" : section.body;
  const storyBody = section.cards?.[0]?.body || publicBody;
  const storyAttribution = section.cards?.[0]?.title || "";
  const storyImage = section.images?.[0];
  const inner = section.key === "studentStory" && storyBody
    ? `<div class="detail-wrap detail-editorial-content detail-student-story"><div class="detail-editorial-heading"><h2>${escapeHtml(section.title)}</h2></div><div class="detail-story-quote${storyImage ? " has-media" : ""}">${storyImage ? `<figure><img loading="lazy" decoding="async" src="${escapeHtml(storyImage.src)}" alt="${escapeHtml(storyImage.alt)}" width="900" height="650" /></figure>` : ""}<div class="detail-story-copy"><span class="detail-story-mark" aria-hidden="true">“</span><blockquote><p>${escapeHtml(storyBody)}</p>${storyAttribution ? `<cite>${escapeHtml(storyAttribution)}</cite>` : ""}</blockquote></div></div></div>`
    : `<div class="detail-wrap detail-editorial-content"><div class="detail-editorial-heading"><h2>${escapeHtml(section.title)}</h2></div>${publicBody ? `<p class="detail-prose detail-editorial-intro">${escapeHtml(publicBody)}</p>` : ""}${images ? `<div class="detail-editorial-gallery">${images}</div>` : ""}${cards ? `<div class="${cardsClass}">${cards}</div>` : ""}${table}${steps}${faq}${evidence}</div>`;
  const layoutKey = `editorial-${section.key}`;
  const band = ["services", "support"].includes(section.key) ? " detail-band" : "";
  return wrapped ? `<section data-detail-section="${escapeHtml(layoutKey)}" id="${escapeHtml(layoutKey)}" class="detail-section detail-editorial-section is-${escapeHtml(section.key)}${band}">${inner}</section>` : inner;
}
/** Mirrors visitor-visible static CMS content without copying catalogue facts. */
function renderDetailContent(model: PublicCatalogRenderModel): string {
  const content = detailContentForModel(model);
  if (!content) return "";
  return content.sections.filter(section => !HYBRID_CONTENT_KEYS[content.kind].has(section.key))
    .map(section => renderDetailContentSection(section, true)).join("");
}
function mergeHybridDetailContent(shell: string, model: PublicCatalogRenderModel): string {
  const content = detailContentForModel(model);
  if (!content) return shell;
  for (const section of content.sections.filter(entry => HYBRID_CONTENT_KEYS[content.kind].has(entry.key))) {
    const pattern = new RegExp(`(<section\\s+data-detail-section=["']${section.key}["'][^>]*>[\\s\\S]*?)(<\\/section>)`);
    if (pattern.test(shell)) shell = shell.replace(pattern, `$1${renderDetailContentSection(section, false)}$2`);
    else shell = shell.replace("</main>", `<section data-detail-section="${escapeHtml(section.key)}" id="${escapeHtml(section.key)}" class="mt-10">${renderDetailContentSection(section, false)}</section></main>`);
  }
  return shell;
}

function replaceMeta(
  html: string,
  attribute: "name" | "property",
  key: string,
  value: string,
): string {
  const escaped = escapeHtml(value);
  const pattern = new RegExp(`<meta\\s+${attribute}=["']${key}["'][^>]*>`, "i");
  const tag = `<meta ${attribute}="${key}" content="${escaped}" />`;
  return pattern.test(html) ? html.replace(pattern, tag) : html.replace("</head>", `  ${tag}\n</head>`);
}

const OG_LOCALE_COUNTRY: Record<ProgramSupportedLocale, string> = {
  en: "GB", tr: "TR", ar: "SA", fr: "FR", ru: "RU", fa: "IR", zh: "CN", hi: "IN",
  es: "ES", id: "ID", ur: "PK", tk: "TM", ky: "KG", kk: "KZ", uz: "UZ", tg: "TJ",
  bn: "BD", pt: "PT", ne: "NP", vi: "VN", ko: "KR", uk: "UA", it: "IT",
};

function absolutePublicImage(value: string | undefined, siteUrl: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, `${siteUrl}/`);
    return url.protocol === "https:" || (url.protocol === "http:" && url.origin === siteUrl) ? url.href : null;
  } catch {
    return null;
  }
}

function renderProgramList(model: Extract<PublicCatalogRenderModel, { kind: "program_list" }>): string {
  const copy = RENDER_COPY[model.locale];
  const cards = model.programs.map((program) => `
      <article class="rounded-2xl border border-border bg-card p-5">
        <p class="text-sm text-primary">${escapeHtml(ssrInstitutionName(program.universityName, program.country, model.locale))}</p>
        <h2 class="mt-2 text-xl font-bold"><a href="${escapeHtml(program.canonicalPath)}">${escapeHtml(ssrProgramName(program.name, model.locale))}</a></h2>
        <p class="mt-2 text-muted-foreground">${escapeHtml([ssrDegreeName(program.degree, model.locale), ssrFieldName(program.field, model.locale), ssrDuration(program.duration, model.locale), program.language].filter(Boolean).join(" · "))}</p>
        <p class="mt-2 text-sm text-muted-foreground">${escapeHtml([program.city ? ssrCityName(program.city, program.country, model.locale) : null, ssrCountryName(program.country, null, model.locale)].filter(Boolean).join(", "))}</p>
      </article>`).join("");
  return `<main data-public-render-shell="program-list">
    <header class="pt-24 pb-6 bg-gradient-to-br from-primary/5 via-accent/5 to-primary/5 text-center">
      <div class="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h1 class="text-4xl md:text-5xl font-display font-bold text-foreground mb-4">${escapeHtml(model.title)}</h1>
        <p class="text-lg text-muted-foreground max-w-2xl mx-auto">${escapeHtml(model.description)}</p>
      </div>
    </header>
    <section class="mx-auto mt-8 grid max-w-7xl gap-5 px-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-3 lg:px-8"><p class="sr-only">${model.total.toLocaleString(model.locale)} ${escapeHtml(copy.programs.toLocaleLowerCase(model.locale))}</p>${cards}</section>
  </main>`;
}

function renderCountryList(model: Extract<PublicCatalogRenderModel, { kind: "country_list" }>): string {
  const copy = RENDER_COPY[model.locale];
  const cards = model.countries.map((country) => `
      <article class="rounded-2xl border border-border bg-card p-5">
        <p class="text-sm font-semibold text-primary">${escapeHtml(country.code)}</p>
        <h2 class="mt-2 text-xl font-bold"><a href="${escapeHtml(country.canonicalPath)}">${escapeHtml(country.name)}</a></h2>
        <p class="mt-3 text-sm text-muted-foreground">${country.universityCount.toLocaleString(model.locale)} ${escapeHtml(copy.institutionType.toLocaleLowerCase(model.locale))} · ${country.programCount.toLocaleString(model.locale)} ${escapeHtml(copy.programs.toLocaleLowerCase(model.locale))}</p>
      </article>`).join("");
  return `<main data-public-render-shell="country-list">
    <header class="pt-24 pb-16 bg-gradient-to-br from-primary/5 via-accent/5 to-primary/5 text-center">
      <div class="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h1 class="text-4xl md:text-6xl font-display font-bold text-foreground mb-6">${escapeHtml(model.title)}</h1>
        <p class="text-xl text-muted-foreground max-w-2xl mx-auto">${escapeHtml(model.description)}</p>
      </div>
    </header>
    <section class="mx-auto mt-8 grid max-w-7xl gap-5 px-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-3 lg:px-8">${cards}</section>
  </main>`;
}

function normalizedCurrency(value: unknown): string | null {
  const currency = String(value ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function formatMinorPrice(
  amountMinor: unknown,
  currencyCode: unknown,
  locale: ProgramSupportedLocale,
): string | null {
  const amount = publicMinorAmount(amountMinor, currencyCode);
  const currency = publicCurrency(currencyCode);
  if (amount === null || !currency) return null;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString(locale)} ${currency}`;
  }
}

function formatMajorPrice(amount: number | null | undefined, currencyCode: unknown, locale: ProgramSupportedLocale): string | null {
  if (amount == null || !Number.isFinite(amount) || amount < 0) return null;
  const currency = normalizedCurrency(currencyCode) || "USD";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toLocaleString(locale)} ${currency}`;
  }
}

function locationHierarchy(value: { country?: string; city?: string | null; countryPath?: string | null; cityPath?: string | null }): string {
  const link = (label: string | null | undefined, path: string | null | undefined) => {
    if (!label) return "";
    const safe = path ? safePublicUrl(path) : null;
    return safe ? `<a href="${escapeHtml(safe)}">${escapeHtml(label)}</a>` : escapeHtml(label);
  };
  return [link(value.country, value.countryPath), link(value.city, value.cityPath)].filter(Boolean).join(" / ");
}

function renderWeatherSnapshot(weather: PublicCityWeatherSnapshot | null | undefined, cityName: string, locale: string): string {
  if (!weather) return "";
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const copy = locale === "tr"
    ? { weather: "Hava", stored: "Saklanan şehir hava durumu", stale: "Genel görünüm · saklanan son veri", feels: "Hissedilen", range: "Günün aralığı", humidity: "Nem", wind: "Rüzgâr", source: "Veri kaynağı" }
    : { weather: "Weather", stored: "Stored city weather", stale: "General outlook · latest stored data", feels: "Feels like", range: "Daily range", humidity: "Humidity", wind: "Wind", source: "Data source" };
  const metric = (label: string, value: string) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
  return `<section data-detail-section="weather" id="weather" class="detail-section" aria-label="${escapeHtml(`${copy.weather} · ${cityName}`)}"><div class="detail-wrap">
    <p class="detail-eyebrow">${escapeHtml(weather.isStale ? copy.stale : copy.stored)}</p>
    <h2>${escapeHtml(cityName)} · ${escapeHtml(weather.description)}</h2>
    <p><strong>${escapeHtml(`${number.format(weather.temperatureC)}°C`)}</strong></p>
    <dl class="detail-weather-metrics">
      ${metric(copy.feels, `${number.format(weather.feelsLikeC)}°C`)}
      ${metric(copy.range, `${number.format(weather.minimumC)}°C / ${number.format(weather.maximumC)}°C`)}
      ${metric(copy.humidity, `${number.format(weather.humidityPercent)}%`)}
      ${weather.windSpeedMps === null ? "" : metric(copy.wind, `${number.format(weather.windSpeedMps)} m/s`)}
    </dl>
    <footer>${escapeHtml(copy.source)}: <a href="https://openweathermap.org/" rel="noopener noreferrer">${escapeHtml(weather.attribution)}</a></footer>
  </div></section>`;
}

function renderProgramDetail(model: Extract<PublicCatalogRenderModel, { kind: "program_detail" }>): string {
  const program = model.program;
  const programName = ssrProgramName(program.name, model.locale);
  const universityName = ssrInstitutionName(program.universityName, program.country, model.locale);
  const requirements = publicCatalogRequirements(program.requirements, { canonicalPath: model.canonicalPath, id: program.id });
  const copy = RENDER_COPY[model.locale];
  const otherOptions = OTHER_OPTIONS_COPY[model.locale];
  const prices = model.prices ?? [];
  const verifiedTuition = program.verifiedTuition || prices.find((item) => item.componentType === "TUITION") || null;
  const tuition = projectPublicTuition(program, prices.length ? prices : verifiedTuition ? [{ ...verifiedTuition, componentType: "TUITION" }] : []);
  const price = tuition ? `${tuition.isFrom ? "From " : ""}${new Intl.NumberFormat(model.locale, { style: "currency", currency: tuition.currency }).format(tuition.amount)}${tuition.verified ? "" : " (catalogue price; not verified)"}` : null;
  const intakes = (model.intakes ?? []).map((intake) => `
      <article class="rounded-xl border border-border/60 p-4">
        <h3 class="font-semibold">${escapeHtml(intake.intakeKey)} · ${escapeHtml(String(intake.academicYear))}</h3>
        <p class="mt-2 text-sm text-muted-foreground">${escapeHtml([intake.startsOn ? `Starts ${intake.startsOn}` : "", intake.applicationDeadlineAt ? `Deadline ${intake.applicationDeadlineAt.slice(0, 10)}` : "", intake.campusName || ""].filter(Boolean).join(" · "))}</p>
      </article>`).join("");
  const feeKey = (componentType: string) => {
    const normalized = componentType.toUpperCase();
    if (["APPLICATION", "APPLICATION_FEE"].includes(normalized)) return "application";
    if (["ENROLMENT", "ENROLMENT_FEE", "ENROLLMENT", "ENROLLMENT_FEE"].includes(normalized)) return "enrollment";
    if (["DEPOSIT", "DEPOSIT_FEE"].includes(normalized)) return "deposit";
    if (["ADVANCE", "ADVANCE_FEE", "ADVANCED_FEE"].includes(normalized)) return "advance";
    if (["SERVICE", "SERVICE_FEE"].includes(normalized)) return "service";
    if (["LANGUAGE", "LANGUAGE_FEE"].includes(normalized)) return "language";
    if (["DISCOUNT", "DISCOUNTED_FEE", "DISCOUNTED_TUITION"].includes(normalized)) return "discounted";
    if (normalized === "SCHOLARSHIP") return "scholarship";
    if (normalized === "TUITION") return "tuition";
    return normalized;
  };
  const feeLabel = (componentType: string) => {
    const key = feeKey(componentType);
    const labels = model.locale === "tr"
      ? { tuition: "Öğrenim Ücreti", discounted: "İndirimli Ücret", scholarship: "Burs", application: "Başvuru Ücreti", enrollment: "Kayıt Ücreti", deposit: "Depozito", advance: "Ön Ödeme", service: "Hizmet Ücreti", language: "Dil Ücreti" }
      : { tuition: "Tuition Fee", discounted: "Discounted Fee", scholarship: "Scholarship", application: "Application Fee", enrollment: "Enrolment Fee", deposit: "Deposit Fee", advance: "Advance Fee", service: "Service Fee", language: "Language Fee" };
    return labels[key as keyof typeof labels] || componentType.replaceAll("_", " ").toLowerCase().replace(/(^|\s)\S/g, value => value.toUpperCase());
  };
  const verifiedFeeKeys = new Set(prices.map(item => feeKey(item.componentType)));
  const verifiedPriceRows = prices.map((item) => {
    const formatted = formatMinorPrice(item.amountMinor, item.currencyCode, model.locale) || "—";
    return `<div><dt>${escapeHtml(feeLabel(item.componentType))}</dt><dd>${escapeHtml(formatted)}</dd></div>`;
  }).join("");
  const legacyPriceRows = [
    { key: "tuition", type: "TUITION", value: program.tuitionFee },
    { key: "discounted", type: "DISCOUNTED_TUITION", value: program.discountedFee },
    { key: "scholarship", type: "SCHOLARSHIP", value: program.scholarship },
    { key: "application", type: "APPLICATION_FEE", value: program.applicationFee },
    { key: "enrollment", type: "ENROLMENT_FEE", value: program.enrollmentFee },
    { key: "deposit", type: "DEPOSIT_FEE", value: program.depositFee },
    { key: "advance", type: "ADVANCED_FEE", value: program.advancedFee },
    { key: "language", type: "LANGUAGE_FEE", value: program.languageFee },
  ].filter(item => item.value != null && item.value >= 0 && !verifiedFeeKeys.has(item.key))
    .map(item => {
      const formatted = formatMajorPrice(item.value, program.currency, model.locale);
      return formatted ? `<div><dt>${escapeHtml(feeLabel(item.type))}</dt><dd>${escapeHtml(formatted)}</dd></div>` : "";
    }).join("");
  const fullProgramLabel = model.locale === "tr" ? "Tüm Program" : "Full Program";
  const fullProgramPriceRows = [
    { type: "TUITION", value: program.fullProgramTuitionFee },
    { type: "DISCOUNTED_TUITION", value: program.fullProgramDiscountedFee },
    { type: "ENROLMENT_FEE", value: program.fullProgramEnrollmentFee },
    { type: "LANGUAGE_FEE", value: program.fullProgramLanguageFee },
  ].map(item => {
    const formatted = formatMajorPrice(item.value, program.currency, model.locale);
    return formatted ? `<div><dt>${escapeHtml(fullProgramLabel + " " + feeLabel(item.type))}</dt><dd>${escapeHtml(formatted)}</dd></div>` : "";
  }).join("");
  const feeContent = `${verifiedPriceRows}${legacyPriceRows}${fullProgramPriceRows}`;
  const related = model.relatedPrograms.map((item) => `<article class="rounded-2xl border border-border p-5"><p class="text-sm text-primary">${escapeHtml(ssrInstitutionName(item.universityName, program.country, model.locale))}</p><h3 class="mt-2 text-lg font-bold"><a href="${escapeHtml(item.canonicalPath)}">${escapeHtml(ssrProgramName(item.name, model.locale))}</a></h3><p class="mt-2 text-muted-foreground">${escapeHtml([ssrDegreeName(item.degree, model.locale), ssrFieldName(item.field, model.locale)].filter(Boolean).join(" · "))}</p></article>`).join("");
  return `<main data-public-render-shell="program-detail" class="mx-auto max-w-7xl px-4 py-24">
    <nav aria-label="Breadcrumb"><a href="/${escapeHtml(model.locale)}/programs">${escapeHtml(copy.programs)}</a> / <span>${escapeHtml(programName)}</span></nav>
    <nav class="mt-8 flex gap-5" aria-label="${escapeHtml(programName)}"><a href="#overview">${escapeHtml(copy.degree)}</a>${feeContent ? `<a href="#fees">${escapeHtml(copy.tuition)}</a>` : ""}${program.refundProcess ? `<a href="#refund-process">${model.locale === "tr" ? "Ücret İade Süreci" : "Refund Process"}</a>` : ""}${related ? `<a href="#related">${escapeHtml(otherOptions)}</a>` : ""}</nav>
    <article id="overview" class="mt-8">
      <p class="text-sm text-primary"><a href="${escapeHtml(program.universityPath)}">${escapeHtml(universityName)}</a></p>
      <h1 class="mt-3 text-4xl font-bold">${escapeHtml(programName)}</h1>
      <nav aria-label="Location">${locationHierarchy(program)}</nav>
      ${program.universityIsActive === false ? `<button type="button" disabled aria-disabled="true">Applications closed</button>` : `<a data-application-cta href="/${escapeHtml(model.locale)}/programs?programId=${program.id}">Apply</a>`}
      <p class="mt-4 text-muted-foreground">${escapeHtml(model.description)}</p>
      <dl class="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div><dt>${escapeHtml(copy.degree)}</dt><dd>${escapeHtml(ssrDegreeName(program.degree, model.locale) || "—")}</dd></div>
        <div><dt>${escapeHtml(copy.field)}</dt><dd>${escapeHtml(ssrFieldName(program.field, model.locale) || "—")}</dd></div>
        <div><dt>${escapeHtml(copy.duration)}</dt><dd>${escapeHtml(ssrDuration(program.duration, model.locale) || "—")}</dd></div>
        <div><dt>${escapeHtml(copy.language)}</dt><dd>${escapeHtml(program.language || "—")}</dd></div>
        <div><dt>${escapeHtml(copy.location)}</dt><dd>${escapeHtml([program.city ? ssrCityName(program.city, program.country, model.locale) : null, ssrCountryName(program.country, null, model.locale)].filter(Boolean).join(", "))}</dd></div>
        <div><dt>${escapeHtml(copy.tuition)}</dt><dd>${price === null ? "—" : escapeHtml(price)}</dd></div>
      </dl>
    </article>
    ${requirements ? `<section data-detail-section="requirements" id="requirements" class="mt-10"><h2>Requirements</h2><p>${escapeHtml(requirements)}</p></section>` : ""}
    ${intakes ? `<section data-detail-section="intakes" id="intakes" class="mt-10"><h2 class="text-2xl font-bold">Available intakes</h2><div class="mt-5 grid gap-4 sm:grid-cols-2">${intakes}</div></section>` : ""}
    ${feeContent ? `<section data-detail-section="fees" id="fees" class="mt-10" aria-label="${escapeHtml(copy.tuition)}"><h2 class="text-2xl font-bold">${escapeHtml(copy.tuition)}</h2><dl class="mt-5 grid gap-4 sm:grid-cols-2">${feeContent}</dl></section>` : ""}
    ${program.refundProcess ? `<section data-detail-section="refund-process" id="refund-process" class="mt-10"><h2 class="text-2xl font-bold">${model.locale === "tr" ? "Ücret İade Süreci" : "Refund Process"}</h2><p class="mt-4 whitespace-pre-line">${escapeHtml(program.refundProcess)}</p></section>` : ""}
    ${related ? `<section data-detail-section="related" id="related" class="mt-12" aria-label="${escapeHtml(otherOptions)}"><h2 class="text-2xl font-bold">${escapeHtml(otherOptions)}</h2><div class="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">${related}</div></section>` : ""}
  </main>`;
}

function renderUniversityDetail(model: Extract<PublicCatalogRenderModel, { kind: "university_detail" }>): string {
  const university = model.university;
  const copy = RENDER_COPY[model.locale];
  const universityName = ssrInstitutionName(university.name, university.country, model.locale);
  const universityCity = university.city ? ssrCityName(university.city, university.country, model.locale) : null;
  const universityCountry = ssrCountryName(university.country, null, model.locale);
  const programs = university.programs.map((program) => `
      <article class="rounded-2xl border border-border bg-card p-5">
        <h3 class="text-lg font-bold"><a href="${escapeHtml(program.canonicalPath)}">${escapeHtml(ssrProgramName(program.name, model.locale))}</a></h3>
        <p class="mt-2 text-muted-foreground">${escapeHtml([ssrDegreeName(program.degree, model.locale), ssrFieldName(program.field, model.locale)].filter(Boolean).join(" · "))}</p>
      </article>`).join("");
  return `<main data-public-render-shell="university-detail" class="mx-auto max-w-7xl px-4 py-24">
    <nav aria-label="Breadcrumb"><a href="/${escapeHtml(model.locale)}/countries">${escapeHtml(copy.countries)}</a> / <span>${escapeHtml(universityName)}</span></nav>
    <nav class="mt-8 flex gap-5" aria-label="${escapeHtml(universityName)}"><a href="#overview">${escapeHtml(copy.institutionType)}</a><a href="#programs">${escapeHtml(copy.programs)}</a></nav>
    <article id="overview" class="mt-8">
      <p class="text-sm text-primary">${escapeHtml([universityCity, universityCountry].filter(Boolean).join(", "))}</p>
      <h1 class="mt-3 text-4xl font-bold">${escapeHtml(universityName)}</h1>
      <nav aria-label="Location">${locationHierarchy(university)}</nav>
      <p class="mt-4 text-muted-foreground">${escapeHtml(model.description)}</p>
      <section data-detail-section="facts" id="facts"><dl class="mt-8 grid gap-4 sm:grid-cols-3">
        <div><dt>${escapeHtml(copy.institutionType)}</dt><dd>${escapeHtml(ssrUniversityType(university.universityType, model.locale) || "—")}</dd></div>
        <div><dt>${escapeHtml(copy.location)}</dt><dd>${escapeHtml([universityCity, universityCountry].filter(Boolean).join(", "))}</dd></div>
        <div><dt>${escapeHtml(copy.programs)}</dt><dd>${escapeHtml(String(university.programCount))}</dd></div>
        ${university.weather ? `<div><dt>${model.locale === "tr" ? "Hava durumu" : "Weather"}</dt><dd>${escapeHtml(`${Math.round(university.weather.temperatureC)}°C · ${university.weather.description}`)}</dd></div>` : ""}
      </dl></section>
    </article>
    ${renderWeatherSnapshot(university.weather, university.city || university.country, model.locale)}
    <section data-detail-section="programs" id="programs" class="mt-10"><h2 class="text-2xl font-bold">${escapeHtml(copy.programs)}</h2><div class="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">${programs}</div></section>
  </main>`;
}

function renderDestinationDetail(model: Extract<PublicCatalogRenderModel, { kind: "destination_detail" }>): string {
  const destination = model.destination;
  const copy = RENDER_COPY[model.locale];
  const countryName = ssrCountryName(destination.name, destination.countryCode, model.locale);
  const heroTitle = detailContentForModel(model)?.sections.find(section => section.key === "hero")?.title?.trim() || countryName;
  const universities = destination.universities.map((university) => `
      <article class="rounded-2xl border border-border bg-card p-5">
        <h2 class="text-lg font-bold"><a href="${escapeHtml(university.canonicalPath)}">${escapeHtml(ssrInstitutionName(university.name, destination.country, model.locale))}</a></h2>
        <p class="mt-2 text-muted-foreground">${escapeHtml([ssrUniversityType(university.universityType, model.locale), university.city ? ssrCityName(university.city, destination.country, model.locale) : null].filter(Boolean).join(" · "))}</p>
      </article>`).join("");
  const cities = destination.popularCities.map((city) => {
    const path = destination.cityLinks?.find(link => link.name === city)?.canonicalPath;
    return `<li>${locationHierarchy({ city: ssrCityName(city, destination.country, model.locale), cityPath: path })}</li>`;
  }).join("");
  return `<main data-public-render-shell="destination-detail" class="mx-auto max-w-7xl px-4 py-24">
    <nav aria-label="Breadcrumb"><a href="/${escapeHtml(model.locale)}/countries">${escapeHtml(copy.countries)}</a> / <span>${escapeHtml(countryName)}</span></nav>
    <article class="mt-8">
      <p class="text-sm text-primary">${escapeHtml(countryName)}</p>
      <h1 class="mt-3 text-4xl font-bold">${escapeHtml(heroTitle)}</h1>
      <p class="mt-4 text-muted-foreground">${escapeHtml(model.description)}</p>
      <section data-detail-section="facts" id="facts"><dl class="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div><dt>${escapeHtml(copy.location)}</dt><dd>${escapeHtml(countryName)}</dd></div>
        <div><dt>${escapeHtml(copy.programs)}</dt><dd>${escapeHtml(String(destination.programCount))}</dd></div>
        <div><dt>${escapeHtml(copy.language)}</dt><dd>${escapeHtml(destination.language || "—")}</dd></div>
        <div><dt>${escapeHtml(copy.tuition)}</dt><dd>${escapeHtml(destination.currency || "—")}</dd></div>
      </dl></section>
      ${cities ? `<section data-detail-section="cities" id="cities"><ul class="mt-8 flex flex-wrap gap-3" aria-label="${escapeHtml(copy.location)}">${cities}</ul></section>` : ""}
    </article>
    <section data-detail-section="universities" class="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-label="${escapeHtml(countryName)}">${universities}</section>
  </main>`;
}

function renderCityDetail(model: Extract<PublicCatalogRenderModel, { kind: "city_detail" }>): string {
  const city = model.city;
  const copy = RENDER_COPY[model.locale];
  const cityName = ssrCityName(city.name, city.country, model.locale);
  const countryName = ssrCountryName(city.country, null, model.locale);
  const cityFactCopy = model.locale === "tr" ? { weather: "Hava durumu", transport: "Ulaşım", campus: "Kampüs", housing: "Konaklama" } : { weather: "Weather", transport: "Transport", campus: "Campus", housing: "Housing" };
  const sourceFacts = [
    city.programLanguages?.length ? [copy.language, city.programLanguages.join(" · ")] : null,
    city.weather ? [cityFactCopy.weather, `${Math.round(city.weather.temperatureC)}°C · ${city.weather.description}`] : null,
    city.transportModes?.length ? [cityFactCopy.transport, city.transportModes.join(" · ")] : null,
    city.campusGeography ? [cityFactCopy.campus, city.campusGeography] : null,
    city.externalFacts?.housingSummary ? [cityFactCopy.housing, city.externalFacts.housingSummary] : null,
  ].filter((item): item is [string, string] => Boolean(item));
  const heroFacts = sourceFacts.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("");
  const universities = city.universities.map((university) => {
    const universityName = ssrInstitutionName(university.name, city.country, model.locale);
    const identity = university.logoUrl
      ? `<img src="${escapeHtml(university.logoUrl)}" alt="" class="detail-card-media-image" loading="lazy" decoding="async">`
      : `<span class="detail-card-identity is-university" aria-hidden="true"></span>`;
    return `<a href="${escapeHtml(university.canonicalPath)}" class="detail-catalog-card is-university has-media">
        <div class="detail-card-media is-contain">${identity}<span class="detail-card-arrow" aria-hidden="true">↗</span></div>
        <div class="detail-card-content"><p class="detail-eyebrow">${escapeHtml(ssrUniversityType(university.universityType, model.locale) || cityName)}</p><h3>${escapeHtml(universityName)}</h3></div>
      </a>`;
  }).join("");
  const programs = city.programs.map((program) => `
      <article class="rounded-2xl border border-border bg-card p-5">
        <p class="text-sm text-primary">${escapeHtml(ssrInstitutionName(program.universityName, city.country, model.locale))}</p>
        <h3 class="mt-2 text-lg font-bold"><a href="${escapeHtml(program.canonicalPath)}">${escapeHtml(ssrProgramName(program.name, model.locale))}</a></h3>
        <p class="mt-2 text-muted-foreground">${escapeHtml([ssrDegreeName(program.degree, model.locale), ssrFieldName(program.field, model.locale)].filter(Boolean).join(" · "))}</p>
      </article>`).join("");
  return `<main data-public-render-shell="city-detail" class="public-detail detail-city">
    <section data-detail-section="hero"><div class="detail-hero is-city">
      <div class="detail-wrap detail-hero-top"><nav class="detail-breadcrumbs" aria-label="Breadcrumb"><a href="/${escapeHtml(model.locale)}/countries">${escapeHtml(copy.countries)}</a><span aria-hidden="true"> / </span>${city.countryPath ? `<a href="${escapeHtml(city.countryPath)}">${escapeHtml(countryName)}</a><span aria-hidden="true"> / </span>` : `<span>${escapeHtml(countryName)}</span><span aria-hidden="true"> / </span>`}<span>${escapeHtml(cityName)}</span></nav></div>
      <div class="detail-wrap detail-hero-main"><div>
        <div class="detail-cover-label"><span>${escapeHtml(copy.location)}</span></div>
        <h1>${escapeHtml(cityName)}</h1>
        ${city.countryPath ? `<a class="detail-hero-link" href="${escapeHtml(city.countryPath)}">${escapeHtml(countryName)}</a>` : `<p class="detail-hero-lead">${escapeHtml(countryName)}</p>`}
        ${heroFacts ? `<dl class="detail-city-coverstrip">${heroFacts}</dl>` : ""}
      </div><aside class="detail-destination-summary" aria-label="${escapeHtml(copy.programs)}">
        <p class="detail-eyebrow">${escapeHtml(copy.programs)}</p>
        <div class="detail-country-stats"><div><strong>${escapeHtml(String(city.universityCount))}</strong><span>${escapeHtml(copy.institutionType)}</span></div><div><strong>${escapeHtml(String(city.programCount))}</strong><span>${escapeHtml(copy.programs)}</span></div></div>
        <p class="detail-summary-caption">${escapeHtml(`${cityName} · ${countryName}`)}</p>
      </aside></div>
    </div></section>
    <article class="detail-section is-sky"><div class="detail-wrap">
      <section data-detail-section="facts" id="facts"><dl class="mt-8 grid gap-4 sm:grid-cols-3">
        <div><dt>${escapeHtml(copy.location)}</dt><dd>${escapeHtml(`${cityName}, ${countryName}`)}</dd></div>
        <div><dt>${escapeHtml(copy.institutionType)}</dt><dd>${escapeHtml(String(city.universityCount))}</dd></div>
        <div><dt>${escapeHtml(copy.programs)}</dt><dd>${escapeHtml(String(city.programCount))}</dd></div>
      </dl></section></div>
    </article>
    ${renderWeatherSnapshot(city.weather, cityName, model.locale)}
    ${universities ? `<section data-detail-section="universities" class="mt-12"><h2 class="text-2xl font-bold">${escapeHtml(copy.institutionType)}</h2><div class="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">${universities}</div></section>` : ""}
    ${programs ? `<section data-detail-section="programs" class="mt-12"><h2 class="text-2xl font-bold">${escapeHtml(copy.programs)}</h2><div class="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">${programs}</div></section>` : ""}
  </main>`;
}

function articlePlainText(value: string): string {
  return value
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function renderArticleDetail(model: Extract<PublicCatalogRenderModel, { kind: "article_detail" }>): string {
  const article = model.article;
  const presentation = blogPresentation(article.body, article.editorial);
  const reading = blogReadingTools(sanitizePublicHtmlSection(presentation.body));
  const { window } = new JSDOM(reading.body);
  const outline = blogChapterLinks(Array.from(window.document.body.querySelectorAll("h2[id]"))
    .filter(heading => !heading.closest(BLOG_NON_CHAPTER))
    .map(heading => ({ id: heading.id, title: heading.textContent ?? "" })),
    [article.authorName ?? "", article.editorial?.reviewerName ?? ""]);
  window.close();
  const labels=blogReadingLabels[model.locale]!;
  const worksheet=`/api/public/web/guides/${encodeURIComponent(model.canonicalPath.split('/').pop()!)}/worksheet.csv?locale=${encodeURIComponent(model.locale)}`;
  const related = model.relatedArticles.length > 0
    ? `<section class="mt-14" aria-label="Related guides"><h2 class="text-2xl font-bold">Related guides</h2><div class="mt-5 grid gap-4 sm:grid-cols-2">${model.relatedArticles.map((item) => `<article><a href="${escapeHtml(item.canonicalPath)}" class="font-semibold">${escapeHtml(item.title)}</a>${item.excerpt ? `<p>${escapeHtml(item.excerpt)}</p>` : ""}</article>`).join("")}</div></section>`
    : "";
  return `<main data-public-render-shell="article-detail" class="mx-auto max-w-3xl px-4 py-24">
    <nav aria-label="Breadcrumb"><a href="/${escapeHtml(model.locale)}/blog">Blog</a> / ${(article.categories ?? []).map(category => `<a href="${escapeHtml(category.canonicalPath)}">${escapeHtml(category.name)}</a> / `).join("")}<span>${escapeHtml(article.title)}</span></nav>
    <article class="mt-8">
      <header>
        <h1 class="text-4xl font-bold">${escapeHtml(article.title)}</h1>
        <p class="mt-3 text-sm text-muted-foreground"><time datetime="${escapeHtml(article.publishedAt)}">${escapeHtml(article.publishedAt.slice(0, 10))}</time>${article.readTime ? ` · ${article.readTime} min` : ""}</p>
        ${!article.editorial?.shortAnswer && article.excerpt ? `<p class="mt-5 text-lg text-muted-foreground">${escapeHtml(article.excerpt)}</p>` : ""}
      </header>
      ${article.imageUrl && safePublicImageUrl(article.imageUrl) ? `<img src="${escapeHtml(article.imageUrl)}" alt="${escapeHtml(article.editorial?.imageAlt || article.title)}" width="1200" height="675" fetchpriority="high" class="mt-6 aspect-video w-full rounded-2xl object-cover" />` : ""}
      ${article.authorName ? `<p>${escapeHtml(article.authorName)}</p>` : ""}
      ${article.editorial?.shortAnswer ? `<p class="mt-6 text-lg">${escapeHtml(article.editorial.shortAnswer)}</p>` : ""}
      ${outline.length ? `<nav aria-label="${escapeHtml(labels.contents)}" class="guide-contents mt-7 rounded-2xl border p-5"><strong>${escapeHtml(labels.contents)}</strong><ul>${outline.map(item=>`<li><a href="#${item.id}">${escapeHtml(item.title)}</a></li>`).join('')}</ul></nav>` : ''}
      ${reading.csv ? `<a href="${escapeHtml(worksheet)}" download class="mt-5 inline-flex rounded-full border px-5 py-2.5">${escapeHtml(labels.download)}</a>` : ''}
      <div class="guide-html mt-10 leading-7">${reading.body}</div>
      ${presentation.faq.length ? `<section class="mt-8">${presentation.faq.map(item => `<details><summary>${escapeHtml(item.question)}</summary><p>${escapeHtml(item.answer)}</p></details>`).join("")}</section>` : ""}
      ${presentation.sourceUrls.length ? `<ul>${presentation.sourceUrls.map(url => `<li><a href="${escapeHtml(url)}" rel="noopener noreferrer">${escapeHtml(article.editorial?.sourceLabels?.[url]||url)}</a></li>`).join("")}</ul>` : ""}
      ${article.editorial?.reviewerName ? `<p>${escapeHtml(article.editorial.reviewerName)}${article.editorial.reviewedOn ? " · " + escapeHtml(article.editorial.reviewedOn) : ""}</p>` : ""}
    </article>
    ${related}
  </main>`;
}

function safePublicUrl(value: unknown): string | null {
  const url = String(value ?? "").trim();
  if (!url || url.length > 2_048 || /[\u0000-\u001f\u007f]/.test(url)) return null;
  if (url.startsWith("/") && !url.startsWith("//") && !url.includes("..")) return url;
  if (url.startsWith("#")) return url;
  try {
    const parsed = new URL(url);
    return ["https:", "mailto:", "tel:"].includes(parsed.protocol) ? url : null;
  } catch {
    return null;
  }
}

function safePublicImageUrl(value: unknown): string | null {
  const url = safePublicUrl(value);
  return url && !url.startsWith("mailto:") && !url.startsWith("tel:") && !url.startsWith("#")
    ? url
    : null;
}

function pageItems(value: unknown, maximum = 24): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.slice(0, maximum).filter((item): item is Record<string, unknown> => (
      item !== null && typeof item === "object" && !Array.isArray(item)
    ))
    : [];
}

function pageText(value: unknown, maximum = 2_000): string {
  return String(typeof value === "string" || typeof value === "number" ? value : "")
    .slice(0, maximum)
    .trim();
}

const PUBLIC_HTML_SECTION_TAGS = new Set([
  "p", "br", "strong", "em", "b", "i", "u", "a", "ul", "ol", "li", "h2", "h3", "h4", "h5", "h6",
  "blockquote", "code", "pre", "span", "hr", "div", "section", "article", "aside", "header", "footer", "main", "nav",
  "figure", "figcaption", "img", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "dl", "dt", "dd",
  "details", "summary",
]);
const PUBLIC_HTML_SECTION_ATTRS = new Set([
  "href", "src", "alt", "title", "class", "id", "width", "height", "loading", "colspan", "rowspan", "scope", "open",
  "aria-label", "aria-labelledby", "aria-describedby", "aria-hidden", "hidden",
]);
const PUBLIC_HTML_SECTION_FORBIDDEN = new Set([
  "script", "style", "iframe", "object", "embed", "form", "input", "button", "textarea", "select", "option", "svg", "math",
]);

export function sanitizePublicHtmlSection(value: unknown): string {
  const source = typeof value === "string" ? value.slice(0, 200_000) : "";
  const body = new JSDOM(`<!doctype html><body>${source}</body>`).window.document.body;
  for (const element of Array.from(body.querySelectorAll("*"))) {
    const tag = element.tagName.toLowerCase();
    if (PUBLIC_HTML_SECTION_FORBIDDEN.has(tag)) {
      element.remove();
      continue;
    }
    if (!PUBLIC_HTML_SECTION_TAGS.has(tag)) {
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (!PUBLIC_HTML_SECTION_ATTRS.has(name) || name.startsWith("on")) element.removeAttribute(attribute.name);
    }
    const href = element.getAttribute("href");
    if (href && !safePublicUrl(href)) element.removeAttribute("href");
    const src = element.getAttribute("src");
    if (src && !safePublicImageUrl(src)) element.removeAttribute("src");
    const className = element.getAttribute("class");
    if (className && !/^[a-zA-Z0-9_\-\s]{1,512}$/.test(className)) element.removeAttribute("class");
    const id = element.getAttribute("id");
    if (id && !/^[a-zA-Z][a-zA-Z0-9_\-:.]{0,127}$/.test(id)) element.removeAttribute("id");
    for (const name of ["width", "height", "colspan", "rowspan"] as const) {
      const current = element.getAttribute(name);
      if (current && !/^\d{1,4}$/.test(current)) element.removeAttribute(name);
    }
  }
  return body.innerHTML;
}

function spacerHeightClass(value: unknown): string {
  // Keep the same literal sizes in PublicPage.tsx so Tailwind emits their CSS.
  const classes = [
    "h-[8px]", "h-[16px]", "h-[24px]", "h-[32px]", "h-[40px]",
    "h-[48px]", "h-[56px]", "h-[64px]", "h-[72px]", "h-[80px]",
    "h-[88px]", "h-[96px]", "h-[104px]", "h-[112px]", "h-[120px]",
    "h-[128px]", "h-[136px]", "h-[144px]", "h-[152px]", "h-[160px]",
  ];
  const requestedHeight = Number(value);
  const height = Math.min(160, Math.max(8, Number.isFinite(requestedHeight) ? requestedHeight : 48));
  return classes[Math.round(height / 8) - 1];
}

function renderPublicPageBlockBody(block: PublicPageBlock, index: number): string {
  const content = block.content;
  if (block.blockType === WEBSITE_SOURCE_BLOCK) return renderWebsiteSourceContent(content);
  if (block.blockType === "hero" && content.variant === "source-page") return renderWebsiteSourceHeading(content);
  const serviceEditorial = renderServiceEditorial(content, { escape: escapeHtml, image: safePublicImageUrl, url: safePublicUrl });
  if (serviceEditorial !== null) return serviceEditorial;
  const editorial = renderReusableEditorial(content, { escape: escapeHtml, image: safePublicImageUrl, url: safePublicUrl });
  if (editorial !== null) return editorial;
  if (block.blockType === "home_fallback_hero") {
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const badge = pageText(content.badge, 200);
    const href = safePublicUrl(content.ctaUrl);
    const label = pageText(content.ctaLabel, 200);
    const secondaryHref = safePublicUrl(content.secondaryUrl);
    const secondaryLabel = pageText(content.secondaryLabel, 200);
    const signals = pageItems(content.signals, 5);
    const journeySignals = signals.length ? signals : [{ label: "Explore", detail: "Destinations and programs" }, { label: "Prepare", detail: "Requirements and documents" }, { label: "Progress", detail: "Milestones and next actions" }];
    const journey = journeySignals.map((signal, signalIndex) => `<article><span>${String(signalIndex + 1).padStart(2, "0")}</span><div><strong>${escapeHtml(pageText(signal.label, 120))}</strong><p>${escapeHtml(pageText(signal.detail, 240))}</p></div>${signalIndex < journeySignals.length - 1 ? `<i aria-hidden="true"></i>` : ""}</article>`).join("");
    return `<section class="home-future-hero relative overflow-hidden"><div class="home-future-aurora" aria-hidden="true"></div><div class="home-future-hero-grid relative z-10 mx-auto grid max-w-7xl items-center gap-14 px-4 py-20 sm:px-6 lg:grid-cols-[1.08fr_.92fr] lg:px-8 lg:py-28"><div class="home-future-hero-copy">${badge ? `<div class="home-future-badge">${escapeHtml(badge)}</div>` : ""}<h1 class="font-display text-5xl font-bold leading-[1.02] tracking-[-.055em] sm:text-6xl lg:text-7xl">${escapeHtml(title)}</h1>${subtitle ? `<p class="mt-7 max-w-2xl text-lg leading-8 text-white/70 sm:text-xl">${escapeHtml(subtitle)}</p>` : ""}<div class="cms-action-row mt-10 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">${href && label ? `<a class="inline-flex items-center justify-center rounded-full px-8 h-14 text-base font-medium bg-primary text-primary-foreground" href="${escapeHtml(href)}">${escapeHtml(label)}</a>` : ""}${secondaryHref && secondaryLabel ? `<a class="inline-flex items-center justify-center rounded-full border border-white/25 bg-white/5 px-8 h-14 text-base text-white" href="${escapeHtml(secondaryHref)}">${escapeHtml(secondaryLabel)}</a>` : ""}</div></div><aside class="home-journey-console"><div class="home-console-head"><p>${escapeHtml(pageText(content.signalTitle, 300) || "Student journey")}</p>${content.signalSubtitle ? `<span>${escapeHtml(pageText(content.signalSubtitle, 500))}</span>` : ""}</div><div class="home-console-flow">${journey}</div></aside></div></section>`;
  }
  if (block.blockType === "home_fallback_stats") {
    const stats = pageItems(content.stats, 12).map((item) => `<div class="space-y-2"><h3 class="text-4xl md:text-5xl font-bold font-display text-primary">${escapeHtml(pageText(item.value, 100))}</h3><p class="text-muted-foreground font-medium">${escapeHtml(pageText(item.label, 200))}</p></div>`).join("");
    return `<section class="py-20 bg-card border-y border-border/50"><div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8"><div class="grid grid-cols-2 md:grid-cols-4 gap-8 text-center">${stats}</div></div></section>`;
  }
  if (block.blockType === "home_fallback_features") {
    const cards = pageItems(content.cards, 12).map((item) => `<article class="glass-card p-8 rounded-3xl"><h3 class="text-xl font-bold font-display mb-3">${escapeHtml(pageText(item.title, 300))}</h3><p class="text-muted-foreground leading-relaxed">${escapeHtml(pageText(item.description, 2_000))}</p></article>`).join("");
    return `<section class="py-24 bg-background"><div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8"><div class="text-center max-w-3xl mx-auto mb-16"><h2 class="text-3xl md:text-4xl font-bold font-display mb-4">${escapeHtml(pageText(content.title, 500))}</h2>${content.subtitle ? `<p class="text-lg text-muted-foreground">${escapeHtml(pageText(content.subtitle, 2_000))}</p>` : ""}</div><div class="grid md:grid-cols-3 gap-8">${cards}</div></div></section>`;
  }
  if (block.blockType === "hero") {
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const badge = pageText(content.badge, 200);
    const href = safePublicUrl(content.ctaUrl);
    const label = pageText(content.ctaLabel, 200);
    const secondaryHref = safePublicUrl(content.secondaryUrl);
    const secondaryLabel = pageText(content.secondaryLabel, 200);
    const background = safePublicImageUrl(content.backgroundImage);
    return `<section class="relative overflow-hidden px-4 py-24 text-center">${background ? `<img src="${escapeHtml(background)}" alt="" class="absolute inset-0 h-full w-full object-cover opacity-15" loading="eager" />` : ""}<div class="relative mx-auto max-w-5xl">${badge ? `<p class="text-sm font-semibold text-primary">${escapeHtml(badge)}</p>` : ""}<h1 class="mt-3 font-display text-4xl font-bold md:text-6xl">${escapeHtml(title)}</h1>${subtitle ? `<p class="mx-auto mt-5 max-w-3xl text-lg text-muted-foreground">${escapeHtml(subtitle)}</p>` : ""}<div class="mt-8 flex flex-wrap justify-center gap-3">${href && label ? `<a class="inline-flex rounded-full bg-primary px-6 py-3 font-semibold text-primary-foreground" href="${escapeHtml(href)}">${escapeHtml(label)}</a>` : ""}${secondaryHref && secondaryLabel ? `<a class="inline-flex rounded-full border border-current px-6 py-3 font-semibold" href="${escapeHtml(secondaryHref)}">${escapeHtml(secondaryLabel)}</a>` : ""}</div></div></section>`;
  }
  if (block.blockType === "rich_text") {
    const body = articlePlainText(pageText(content.content, 200_000));
    return `<section class="mx-auto max-w-3xl px-4 py-10"><div class="whitespace-pre-line leading-7">${escapeHtml(body)}</div></section>`;
  }
  if (block.blockType === "html_content") {
    const title = pageText(content.title, 500);
    const html = sanitizePublicHtmlSection(content.html);
    return `<section class="cms-layout-section cms-html-content-section">${title ? `<h2 class="cms-html-content-title">${escapeHtml(title)}</h2>` : ""}<div class="cms-html-content">${html}</div></section>`;
  }
  if (block.blockType === "stats_strip") {
    const stats = pageItems(content.stats, 12).map((item) => `<div><strong class="text-3xl">${escapeHtml(pageText(item.value, 100))}</strong><p>${escapeHtml(pageText(item.label, 200))}</p></div>`).join("");
    return `<section class="mx-auto grid max-w-6xl gap-6 px-4 py-10 text-center sm:grid-cols-2 lg:grid-cols-4">${stats}</section>`;
  }
  if (block.blockType === "catalog_grid") {
    const layout = content.layout === "list" ? "grid grid-cols-1 gap-5" : content.layout === "carousel"
      ? "flex gap-5 overflow-x-auto snap-x snap-mandatory pb-4 [&>article]:min-w-[min(85vw,320px)] [&>article]:snap-start"
      : Number(content.columns) === 2 ? "grid gap-5 sm:grid-cols-2" : Number(content.columns) === 4 ? "grid gap-5 sm:grid-cols-2 lg:grid-cols-4" : "grid gap-5 sm:grid-cols-2 lg:grid-cols-3";
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const source = pageText(content.source, 32);
    const headingId = `catalog-grid-title-${index}`;
    const cards = pageItems(content.items, 24).map((item) => {
      const href = safePublicUrl(item.canonicalPath);
      const itemTitle = pageText(item.title, 500);
      const description = pageText(item.description, 2_000);
      const card = `<h3 class="text-lg font-bold">${escapeHtml(itemTitle)}</h3>${description ? `<p class="mt-2 text-muted-foreground">${escapeHtml(description)}</p>` : ""}`;
      return `<article class="rounded-2xl border border-border bg-card p-5">${href ? `<a class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2" href="${escapeHtml(href)}">${card}</a>` : card}</article>`;
    }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-12" aria-labelledby="${headingId}" data-catalog-source="${escapeHtml(source)}"><h2 id="${headingId}" class="text-3xl font-bold">${escapeHtml(title)}</h2>${subtitle ? `<p class="mt-3 text-muted-foreground">${escapeHtml(subtitle)}</p>` : ""}<div class="mt-7 ${layout}"${content.layout === "carousel" ? ' tabindex="0"' : ""}>${cards}</div></section>`;
  }
  if (block.blockType === "media_text") {
    const image = safePublicImageUrl(content.imageUrl);
    const href = safePublicUrl(content.ctaUrl);
    const media = `<div class="overflow-hidden rounded-3xl bg-secondary/60">${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(pageText(content.altText, 300))}" class="h-full min-h-80 w-full object-cover" loading="lazy" />` : `<div class="flex min-h-80 items-center justify-center text-sm text-muted-foreground">Image</div>`}</div>`;
    const editorial = `<div class="flex flex-col justify-center py-4">${content.eyebrow ? `<p class="text-sm font-semibold uppercase tracking-[0.18em] text-primary">${escapeHtml(pageText(content.eyebrow, 200))}</p>` : ""}<h2 class="mt-3 font-display text-3xl font-bold md:text-5xl">${escapeHtml(pageText(content.title, 500))}</h2>${content.body ? `<p class="mt-5 text-lg leading-8 text-muted-foreground">${escapeHtml(pageText(content.body, 4_000))}</p>` : ""}${href && content.ctaLabel ? `<p class="mt-7"><a href="${escapeHtml(href)}" class="inline-flex rounded-full bg-primary px-6 py-3 font-semibold text-primary-foreground">${escapeHtml(pageText(content.ctaLabel, 200))}</a></p>` : ""}</div>`;
    return `<section class="mx-auto grid max-w-6xl gap-10 px-4 py-16 md:grid-cols-2 md:items-stretch">${content.imagePosition === "right" ? `${editorial}${media}` : `${media}${editorial}`}</section>`;
  }
  if (block.blockType === "image_gallery") {
    const columns = content.columns === "2" ? "sm:grid-cols-2" : content.columns === "4" ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2 lg:grid-cols-3";
    const images = pageItems(content.images, 24).map((item) => { const image = safePublicImageUrl(item.imageUrl); const href = safePublicUrl(item.linkUrl); const figure = `<figure class="overflow-hidden rounded-2xl border bg-card"><div class="aspect-[4/3] overflow-hidden bg-secondary/60">${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(pageText(item.altText, 300))}" class="h-full w-full object-cover" loading="lazy" />` : ""}</div>${item.caption ? `<figcaption class="p-4 text-sm font-medium">${escapeHtml(pageText(item.caption, 300))}</figcaption>` : ""}</figure>`; return href ? `<a href="${escapeHtml(href)}">${figure}</a>` : figure; }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-16"><h2 class="font-display text-3xl font-bold md:text-4xl">${escapeHtml(pageText(content.title, 500))}</h2>${content.subtitle ? `<p class="mt-3 text-lg text-muted-foreground">${escapeHtml(pageText(content.subtitle, 2_000))}</p>` : ""}<div class="mt-8 grid gap-5 ${columns}">${images}</div></section>`;
  }
  if (block.blockType === "process_steps") {
    const steps = pageItems(content.steps, 12).map((item, itemIndex) => `<li class="rounded-3xl border bg-card p-7 shadow-sm"><span class="text-sm font-bold tracking-[0.18em] text-primary">${escapeHtml(pageText(item.number, 32) || String(itemIndex + 1).padStart(2, "0"))}</span><h3 class="mt-5 text-xl font-bold">${escapeHtml(pageText(item.title, 300))}</h3><p class="mt-3 leading-7 text-muted-foreground">${escapeHtml(pageText(item.description, 2_000))}</p></li>`).join("");
    return `<section class="bg-secondary/35 px-4 py-16"><div class="mx-auto max-w-6xl"><h2 class="font-display text-3xl font-bold md:text-4xl">${escapeHtml(pageText(content.title, 500))}</h2>${content.subtitle ? `<p class="mt-3 text-lg text-muted-foreground">${escapeHtml(pageText(content.subtitle, 2_000))}</p>` : ""}<ol class="mt-10 grid gap-5 md:grid-cols-3">${steps}</ol></div></section>`;
  }
  if (block.blockType === "quote_banner") {
    const portrait = safePublicImageUrl(content.imageUrl);
    return `<section class="mx-auto max-w-6xl px-4 py-16"><blockquote class="rounded-[2rem] bg-slate-950 px-8 py-12 text-white md:px-14"><div class="flex flex-col gap-8 md:flex-row md:items-center">${portrait ? `<img src="${escapeHtml(portrait)}" alt="" class="h-20 w-20 shrink-0 rounded-full object-cover" loading="lazy" />` : ""}<div><p class="font-display text-2xl font-semibold leading-relaxed md:text-4xl">“${escapeHtml(pageText(content.quote, 4_000))}”</p>${content.author || content.role ? `<footer class="mt-6 text-sm text-white/70"><strong class="text-white">${escapeHtml(pageText(content.author, 200))}</strong>${content.role ? ` · ${escapeHtml(pageText(content.role, 300))}` : ""}</footer>` : ""}</div></div></blockquote></section>`;
  }
  if (block.blockType === "team_grid") {
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const members = pageItems(content.members, 24).map((item) => {
      const name = pageText(item.name, 200) || "Team member";
      const role = pageText(item.role, 200);
      const bio = pageText(item.bio, 2_000);
      const photo = safePublicImageUrl(item.photo);
      return `<article class="rounded-2xl border border-border p-5 text-center">${photo ? `<img src="${escapeHtml(photo)}" alt="${escapeHtml(name)}" class="mx-auto h-24 w-24 rounded-full object-cover" loading="lazy" />` : ""}<h3 class="mt-4 font-semibold">${escapeHtml(name)}</h3>${role ? `<p class="text-sm text-primary">${escapeHtml(role)}</p>` : ""}${bio ? `<p class="mt-2 text-sm text-muted-foreground">${escapeHtml(bio)}</p>` : ""}</article>`;
    }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-12"><h2 class="text-center text-3xl font-bold">${escapeHtml(title)}</h2>${subtitle ? `<p class="mt-3 text-center text-muted-foreground">${escapeHtml(subtitle)}</p>` : ""}<div class="mt-7 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">${members}</div></section>`;
  }
  if (block.blockType === "office_list") {
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const offices = pageItems(content.offices, 24).map((item) => {
      const name = pageText(item.name, 300) || "Office";
      const city = pageText(item.city, 200);
      const address = pageText(item.address, 2_000);
      const phone = pageText(item.phone, 100);
      const email = pageText(item.email, 320);
      return `<article class="rounded-2xl border border-border p-6"><h3 class="text-xl font-semibold">${escapeHtml(name)}</h3>${city ? `<p class="mt-1 text-primary">${escapeHtml(city)}</p>` : ""}${address ? `<p class="mt-3 text-muted-foreground">${escapeHtml(address)}</p>` : ""}${phone || email ? `<p class="mt-3 text-sm">${escapeHtml([phone, email].filter(Boolean).join(" "))}</p>` : ""}</article>`;
    }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-12"><h2 class="text-center text-3xl font-bold">${escapeHtml(title)}</h2>${subtitle ? `<p class="mt-3 text-center text-muted-foreground">${escapeHtml(subtitle)}</p>` : ""}<div class="mt-7 grid gap-5 md:grid-cols-2">${offices}</div></section>`;
  }
  if (block.blockType === "logo_grid") {
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const logos = pageItems(content.logos, 40).map((item) => {
      const name = pageText(item.name, 200) || "Partner";
      const image = safePublicImageUrl(item.imageUrl);
      const href = safePublicUrl(item.linkUrl);
      const visual = image
        ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(name)}" class="h-16 w-32 object-contain" loading="lazy" />`
        : `<span>${escapeHtml(name)}</span>`;
      return href
        ? `<a href="${escapeHtml(href)}" class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"${href.startsWith("http") ? ` rel="noopener noreferrer"` : ""}>${visual}</a>`
        : `<div>${visual}</div>`;
    }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-12"><h2 class="text-center text-3xl font-bold">${escapeHtml(title)}</h2>${subtitle ? `<p class="mt-3 text-center text-muted-foreground">${escapeHtml(subtitle)}</p>` : ""}<div class="mt-7 flex flex-wrap items-center justify-center gap-8">${logos}</div></section>`;
  }
  if (block.blockType === "testimonials") {
    const title = pageText(content.title, 500);
    const subtitle = pageText(content.subtitle, 2_000);
    const testimonials = pageItems(content.items, 24).map((item) => {
      const quote = pageText(item.content, 4_000);
      const name = pageText(item.name, 200);
      const role = pageText(item.role, 200);
      return `<blockquote class="rounded-2xl border border-border bg-card p-6"><p class="text-lg">${quote ? `“${escapeHtml(quote)}”` : ""}</p>${name || role ? `<footer class="mt-4 text-sm text-muted-foreground">${escapeHtml([name, role].filter(Boolean).join(" · "))}</footer>` : ""}</blockquote>`;
    }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-12"><h2 class="text-center text-3xl font-bold">${escapeHtml(title)}</h2>${subtitle ? `<p class="mt-3 text-center text-muted-foreground">${escapeHtml(subtitle)}</p>` : ""}<div class="mt-7 grid gap-5 md:grid-cols-2">${testimonials}</div></section>`;
  }
  if (block.blockType === "spacer_divider") {
    return `<div aria-hidden="true" class="mx-auto max-w-6xl px-4 ${spacerHeightClass(content.height)}">${content.showDivider ? "<hr />" : ""}</div>`;
  }
  if (block.blockType === "feature_cards" || block.blockType === "icon_cards") {
    const cards = pageItems(content.cards, 24).map((item) => {
      const href = safePublicUrl(item.linkUrl);
      const title = pageText(item.title, 300);
      const description = pageText(item.description, 2_000);
      const card = `<h3 class="text-xl font-bold">${escapeHtml(title)}</h3><p class="mt-2 text-muted-foreground">${escapeHtml(description)}</p>`;
      return `<article class="rounded-2xl border border-border p-6">${href ? `<a href="${escapeHtml(href)}">${card}</a>` : card}</article>`;
    }).join("");
    return `<section class="mx-auto max-w-6xl px-4 py-12"><h2 class="text-center text-3xl font-bold">${escapeHtml(pageText(content.title, 500))}</h2>${content.subtitle ? `<p class="mt-3 text-center text-muted-foreground">${escapeHtml(pageText(content.subtitle, 2_000))}</p>` : ""}<div class="mt-8 grid gap-5 md:grid-cols-3">${cards}</div></section>`;
  }
  if (block.blockType === "cta_banner") {
    const href = safePublicUrl(content.ctaUrl);
    const label = pageText(content.ctaLabel, 200);
    return `<section class="mx-auto my-10 max-w-6xl rounded-3xl bg-primary px-6 py-14 text-center text-primary-foreground"><h2 class="text-3xl font-bold">${escapeHtml(pageText(content.title, 500))}</h2><p class="mt-3">${escapeHtml(pageText(content.subtitle, 2_000))}</p>${href && label ? `<p class="mt-7"><a class="rounded-full bg-background px-6 py-3 text-foreground" href="${escapeHtml(href)}">${escapeHtml(label)}</a></p>` : ""}</section>`;
  }
  if (block.blockType === "faq") {
    const items = pageItems(content.items, 50).map((item) => `<details class="rounded-xl border border-border p-5"><summary class="font-semibold">${escapeHtml(pageText(item.question, 500))}</summary><p class="mt-3 text-muted-foreground">${escapeHtml(pageText(item.answer, 4_000))}</p></details>`).join("");
    return `<section class="mx-auto max-w-3xl px-4 py-12"><h2 class="text-3xl font-bold">${escapeHtml(pageText(content.title, 500))}</h2><div class="mt-7 space-y-3">${items}</div></section>`;
  }
  if (block.blockType === "section_title") {
    return `<section class="mx-auto max-w-6xl px-4 py-10 text-center"><h2 class="text-3xl font-bold">${escapeHtml(pageText(content.title, 500))}</h2>${content.subtitle ? `<p class="mt-3 text-muted-foreground">${escapeHtml(pageText(content.subtitle, 2_000))}</p>` : ""}</section>`;
  }
  return "";
}

function publicPageBlockStyle(block: PublicPageBlock): string {
  const appearance = { ...block.content, ...block.settings };
  const declarations: string[] = [];
  const color = (variable: string, value: unknown) => {
    const normalized = pageText(value, 16);
    if (/^#[0-9a-f]{6}$/i.test(normalized)) declarations.push(`${variable}:${normalized}`);
  };
  if (appearance.useThemeColors === false) {
    color("--cms-section-bg", appearance.sectionBackgroundColor);
    color("--cms-section-text", appearance.sectionTextColor);
    color("--cms-section-accent", appearance.sectionAccentColor);
    color("--cms-card-bg", appearance.cardBackgroundColor);
    color("--cms-section-border", appearance.sectionBorderColor);
    color("--cms-section-button-bg", appearance.sectionButtonColor);
    color("--cms-section-button-text", appearance.sectionButtonTextColor);
    const width = pageText(appearance.sectionWidth, 16);
    if (["760px", "960px", "1260px", "100%"].includes(width)) declarations.push(`--cms-section-max:${width}`);
    const padding = Number(appearance.sectionPadding);
    if (Number.isFinite(padding)) declarations.push(`--cms-section-padding:${Math.min(160, Math.max(0, padding))}px`);
    if (block.blockType === "hero") {
      color("--cms-hero-start", appearance.backgroundColor);
      color("--cms-hero-end", appearance.gradientColor);
      color("--cms-hero-text", appearance.textColor);
      color("--cms-hero-overlay", appearance.overlayColor);
      color("--cms-button-bg", appearance.primaryButtonColor);
      color("--cms-button-text", appearance.primaryButtonTextColor);
      const opacity = appearance.overlay === false ? 0 : Number(appearance.overlayOpacity);
      if (Number.isFinite(opacity)) declarations.push(`--cms-hero-overlay-opacity:${Math.min(100, Math.max(0, opacity)) / 100}`);
    }
  } else if (block.blockType === "hero" && appearance.overlay === false) {
    declarations.push("--cms-hero-overlay-opacity:0");
  }
  return declarations.join(";");
}

function renderPublicPageBlock(block: PublicPageBlock, index: number): string {
  const body = renderPublicPageBlockBody(block, index);
  if (!body) return "";
  const style = publicPageBlockStyle(block);
  const preset = pageText(block.content.sectionPreset || block.content.variant, 100);
  const rendered = `<div class="cms-editorial-block"${preset ? ` data-section-preset="${escapeHtml(preset)}"` : ""} data-cms-block="${escapeHtml(block.blockType)}"${style ? ` style="${escapeHtml(style)}"` : ""}>${body}</div>`;
  return preset.startsWith("home-") && block.content.sectionPreset ? `<div class="home-future-page cms-reusable-home">${rendered}</div>` : rendered;
}

const CMS_TEXT_TOKEN = /\{\{\s*(site\.name|page\.(?:title|slug|locale)|date\.year)\s*(?:\|\s*([^{}]{1,160}?))?\s*\}\}/g;
function resolvePublicPageValue<T>(value: T, context: { title: string; slug: string; locale: string }): T {
  if (typeof value === "string") {
    const values: Record<string, string> = { "site.name": "Find And Study", "page.title": context.title, "page.slug": context.slug, "page.locale": context.locale, "date.year": String(new Date().getFullYear()) };
    return value.replace(CMS_TEXT_TOKEN, (_token, key: string, fallback?: string) => values[key]?.trim() || fallback?.trim() || "").replace(/[ \t]{2,}/g, " ").trim() as T;
  }
  if (Array.isArray(value)) return value.map(item => resolvePublicPageValue(item, context)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolvePublicPageValue(item, context)])) as T;
  return value;
}

function renderPageDetail(model: Extract<PublicCatalogRenderModel, { kind: "page_detail" }>): string {
  const context = { title: model.page.title, slug: model.page.slug, locale: model.locale };
  const blocks = model.page.blocks.map((block, index) => renderPublicPageBlock({ ...block, content: resolvePublicPageValue(block.content, context) }, index)).join("");
  return `<main class="public-cms-page" data-public-render-shell="page-detail" data-public-page-version="${model.page.versionNumber}">${blocks || `<section class="mx-auto max-w-3xl px-4 py-24"><h1 class="text-4xl font-bold">${escapeHtml(model.page.title)}</h1></section>`}</main>`;
}

function renderNotFound(model: Extract<PublicCatalogRenderModel, { kind: "not_found" }>): string {
  return `<main data-public-render-shell="not-found" class="mx-auto max-w-3xl px-4 py-32 text-center"><h1 class="text-3xl font-bold">${escapeHtml(model.title)}</h1><p class="mt-3 text-muted-foreground">${escapeHtml(model.description)}</p></main>`;
}

function detailFaqNode(model: PublicCatalogRenderModel, pageUrl: string): Record<string, unknown> | null {
  const hidden = new Set(model.detailLayout?.hidden ?? []);
  const questions = detailContentForModel(model)?.sections
    .filter(section => !hidden.has(section.key) && !hidden.has(`editorial-${section.key}`))
    .flatMap(section => section.questions ?? [])
    .map(item => ({ question: item.question.trim(), answer: item.answer.trim() })) ?? [];
  return websiteFaqNode(pageUrl, questions);
}

function detailBreadcrumbNode(model: Extract<PublicCatalogRenderModel, { kind: "program_detail" | "university_detail" | "destination_detail" | "city_detail" }>, siteUrl: string, entityName: string) {
  const pageUrl = `${siteUrl}${model.canonicalPath}`;
  const collection = model.kind === "program_detail"
    ? { name: RENDER_COPY[model.locale].programs, path: `/${model.locale}/programs` }
    : { name: RENDER_COPY[model.locale].countries, path: `/${model.locale}/countries` };
  return websiteBreadcrumbNode(pageUrl, [
    { name: collection.name, url: siteUrl + collection.path },
    { name: entityName, url: pageUrl },
  ]);
}

function detailWebPageNode(input: {
  model: Extract<PublicCatalogRenderModel, { kind: "program_detail" | "university_detail" | "destination_detail" | "city_detail" }>;
  siteUrl: string;
  entityId: string;
  entityName: string;
  heroImage?: string | null;
  faqId?: string | null;
}) {
  const pageUrl = `${input.siteUrl}${input.model.canonicalPath}`;
  const provenance = detailMachineProvenance(input.model);
  return {
    "@type": "WebPage",
    "@id": `${pageUrl}#webpage`,
    name: input.model.title,
    description: input.model.description,
    url: pageUrl,
    inLanguage: input.model.locale,
    mainEntity: { "@id": input.entityId },
    breadcrumb: { "@id": `${pageUrl}#breadcrumb` },
    isPartOf: { "@id": `${input.siteUrl}/#website` },
    ...(provenance.reviewedOn ? {
      dateModified: provenance.reviewedOn,
      lastReviewed: provenance.reviewedOn,
    } : {}),
    ...(provenance.sources.length ? {
      isBasedOn: provenance.sources,
      citation: provenance.sources,
    } : {}),
    ...(input.heroImage ? { primaryImageOfPage: { "@type": "ImageObject", url: input.heroImage } } : {}),
    ...(input.faqId ? { hasPart: { "@id": input.faqId } } : {}),
  };
}

function detailSiteNodes(siteUrl: string) {
  return websiteSiteSchemaNodes(siteUrl, buildOrganizationSchema(siteUrl));
}

function detailMachineProvenance(model: PublicCatalogRenderModel): {
  reviewedOn: string | null;
  sources: Array<{ "@type": "CreativeWork"; name: string; url: string }>;
} {
  const sections = detailContentForModel(model)?.sections ?? [];
  const reviewedOn = sections
    .map(section => section.reviewedOn?.trim())
    .filter((value): value is string => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value)))
    .sort()
    .at(-1) ?? null;
  const uniqueSources = new Map<string, { "@type": "CreativeWork"; name: string; url: string }>();
  for (const section of sections) {
    for (const source of section.sources ?? []) {
      const url = source.url.trim();
      if (!uniqueSources.has(url)) uniqueSources.set(url, {
        "@type": "CreativeWork",
        name: source.label.trim(),
        url,
      });
    }
  }
  return { reviewedOn, sources: [...uniqueSources.values()].slice(0, 24) };
}

function structuredData(model: PublicCatalogRenderModel, siteUrl: string): unknown {
  if (model.kind === "program_detail") {
    const program = model.program;
    const prices = model.prices ?? [];
    const verifiedTuition = program.verifiedTuition || prices.find((item) => item.componentType === "TUITION") || null;
    const tuition = projectPublicTuition(program, prices.length ? prices : verifiedTuition ? [{ ...verifiedTuition, componentType: "TUITION" }] : []);
    const price = tuition?.verified && !tuition.isFrom ? tuition.amount : null;
    const currency = tuition?.currency ?? null;
    const pageUrl = `${siteUrl}${model.canonicalPath}`;
    const entityId = `${pageUrl}#course`;
    const entityName = ssrProgramName(program.name, model.locale);
    const providerName = ssrInstitutionName(program.universityName, program.country, model.locale);
    const heroImage = absolutePublicImage(detailContentForModel(model)?.sections.find(section => section.key === "hero")?.images?.[0]?.src, siteUrl);
    const faq = detailFaqNode(model, pageUrl);
    const course = {
      "@type": "Course",
      "@id": entityId,
      name: entityName,
      description: model.description,
      url: pageUrl,
      provider: {
        "@type": "CollegeOrUniversity",
        "@id": `${siteUrl}${program.universityPath}#institution`,
        name: providerName,
        url: `${siteUrl}${program.universityPath}`,
      },
      ...(program.degree ? { educationalLevel: ssrDegreeName(program.degree, model.locale) } : {}),
      ...(program.field ? { about: program.field } : {}),
      ...(program.language ? { inLanguage: program.language } : {}),
      ...(program.duration ? { timeRequired: program.duration } : {}),
      ...(model.intakes?.length ? {
        hasCourseInstance: model.intakes.slice(0, 12).map(intake => ({
          "@type": "CourseInstance",
          courseMode: intake.deliveryMode,
          ...(intake.startsOn ? { startDate: intake.startsOn } : {}),
          ...(intake.applicationDeadlineAt ? { applicationDeadline: intake.applicationDeadlineAt } : {}),
          ...(intake.campusName ? { location: intake.campusName } : {}),
        })),
      } : {}),
      ...(price !== null && currency && program.universityIsActive !== false ? {
        offers: {
          "@type": "Offer",
          price,
          priceCurrency: currency,
        },
      } : {}),
    };
    return {
      "@context": "https://schema.org",
      "@graph": [
        ...detailSiteNodes(siteUrl),
        course,
        detailWebPageNode({ model, siteUrl, entityId, entityName, heroImage, faqId: faq ? `${pageUrl}#faq` : null }),
        detailBreadcrumbNode(model, siteUrl, entityName),
        ...(faq ? [faq] : []),
      ],
    };
  }
  if (model.kind === "program_list" || model.kind === "country_list") {
    const canonicalUrl = siteUrl + model.canonicalPath;
    const listId = canonicalUrl + "#catalogue";
    const entries = model.kind === "program_list"
      ? model.programs.map(program => ({ name: ssrProgramName(program.name, model.locale), path: program.canonicalPath }))
      : model.countries.map(country => ({ name: country.name, path: country.canonicalPath }));
    const page = websitePageStructuredData({
      template: null, canonicalUrl, title: model.title,
      pageType: "CollectionPage", description: model.description, locale: model.locale,
      publisher: { name: CORPORATE_FACTS.name, url: siteUrl }, organization: buildOrganizationSchema(siteUrl), blocks: [],
    });
    const [webPage, ...related] = page["@graph"];
    return {
      ...page,
      "@graph": [{ ...webPage, mainEntity: { "@id": listId } }, {
        "@type": "ItemList",
        "@id": listId,
        numberOfItems: model.kind === "program_list" ? model.total : entries.length,
        itemListElement: entries.map((entry, index) => ({
          "@type": "ListItem",
          position: index + 1,
          url: siteUrl + entry.path,
          name: entry.name,
        })),
      }, ...related],
    };
  }
  if (model.kind === "university_detail") {
    const university = model.university;
    const pageUrl = `${siteUrl}${model.canonicalPath}`;
    const entityId = `${pageUrl}#institution`;
    const entityName = ssrInstitutionName(university.name, university.country, model.locale);
    const heroImage = absolutePublicImage(detailContentForModel(model)?.sections.find(section => section.key === "hero")?.images?.[0]?.src, siteUrl);
    const faq = detailFaqNode(model, pageUrl);
    return {
      "@context": "https://schema.org",
      "@graph": [...detailSiteNodes(siteUrl), {
        "@type": "CollegeOrUniversity",
        "@id": entityId,
        name: entityName,
        description: model.description,
        url: pageUrl,
        ...(heroImage ? { image: heroImage } : {}),
        address: {
          "@type": "PostalAddress",
          ...(university.city ? { addressLocality: ssrCityName(university.city, university.country, model.locale) } : {}),
          addressCountry: ssrCountryName(university.country, null, model.locale),
        },
        hasOfferCatalog: {
          "@type": "OfferCatalog",
          numberOfItems: university.programCount,
          itemListElement: university.programs.map((program, index) => ({
            "@type": "ListItem",
            position: index + 1,
            url: `${siteUrl}${program.canonicalPath}`,
            name: ssrProgramName(program.name, model.locale),
          })),
        },
      }, detailWebPageNode({ model, siteUrl, entityId, entityName, heroImage, faqId: faq ? `${pageUrl}#faq` : null }), detailBreadcrumbNode(model, siteUrl, entityName), ...(faq ? [faq] : [])],
    };
  }
  if (model.kind === "destination_detail") {
    const destination = model.destination;
    const destinationName = ssrCountryName(destination.name, destination.countryCode, model.locale);
    const heroImage = absolutePublicImage(detailContentForModel(model)?.sections.find(section => section.key === "hero")?.images?.[0]?.src, siteUrl);
    const pageUrl = `${siteUrl}${model.canonicalPath}`;
    const entityId = `${pageUrl}#destination`;
    const faq = detailFaqNode(model, pageUrl);
    return {
      "@context": "https://schema.org",
      "@graph": [
        ...detailSiteNodes(siteUrl),
        {
          "@type": "TouristDestination",
          "@id": entityId,
          name: destinationName,
          description: model.description,
          url: `${siteUrl}${model.canonicalPath}`,
          inLanguage: model.locale,
          ...(heroImage ? { image: heroImage } : {}),
          touristType: {
            "@type": "Audience",
            audienceType: "International students",
          },
        },
        {
          "@type": "ItemList",
          "@id": `${pageUrl}#institutions`,
          numberOfItems: destination.universityCount,
          itemListElement: destination.universities.map((university, index) => ({
            "@type": "ListItem",
            position: index + 1,
            url: `${siteUrl}${university.canonicalPath}`,
            name: ssrInstitutionName(university.name, destination.country, model.locale),
          })),
        },
        detailWebPageNode({ model, siteUrl, entityId, entityName: destinationName, heroImage, faqId: faq ? `${pageUrl}#faq` : null }),
        detailBreadcrumbNode(model, siteUrl, destinationName),
        ...(faq ? [faq] : []),
      ],
    };
  }
  if (model.kind === "city_detail") {
    const city = model.city;
    const cityName = ssrCityName(city.name, city.country, model.locale);
    const countryName = ssrCountryName(city.country, null, model.locale);
    const pageUrl = `${siteUrl}${model.canonicalPath}`;
    const entityId = `${pageUrl}#city`;
    const heroImage = absolutePublicImage(detailContentForModel(model)?.sections.find(section => section.key === "hero")?.images?.[0]?.src, siteUrl);
    const faq = detailFaqNode(model, pageUrl);
    return {
      "@context": "https://schema.org",
      "@graph": [
        ...detailSiteNodes(siteUrl),
        {
          "@type": "City",
          "@id": entityId,
          name: cityName,
          description: model.description,
          url: `${siteUrl}${model.canonicalPath}`,
          ...(heroImage ? { image: heroImage } : {}),
          containedInPlace: {
            "@type": "Country",
            ...(city.countryPath ? { "@id": `${siteUrl}${city.countryPath}#destination`, url: `${siteUrl}${city.countryPath}` } : {}),
            name: countryName,
          },
        },
        {
          "@type": "ItemList",
          "@id": `${pageUrl}#institutions`,
          numberOfItems: city.universityCount,
          itemListElement: city.universities.map((university, index) => ({
            "@type": "ListItem",
            position: index + 1,
            url: `${siteUrl}${university.canonicalPath}`,
            name: ssrInstitutionName(university.name, city.country, model.locale),
          })),
        },
        detailWebPageNode({ model, siteUrl, entityId, entityName: cityName, heroImage, faqId: faq ? `${pageUrl}#faq` : null }),
        detailBreadcrumbNode(model, siteUrl, cityName),
        ...(faq ? [faq] : []),
      ],
    };
  }
  if (model.kind === "article_detail") {
    const article = blogArticleStructuredData({ ...model.article, title: model.article.title,
      siteUrl, canonicalPath: model.canonicalPath, locale: model.locale, description: model.description });
    return { ...article, "@graph": [...article["@graph"], ...detailSiteNodes(siteUrl)] };
  }
  if (model.kind === "page_detail") {
    return websitePageStructuredData({
      template: model.page.template, canonicalUrl: siteUrl + model.canonicalPath, title: model.page.title,
      pageType: model.page.slug === "about" ? "AboutPage" : model.page.slug === "contact" ? "ContactPage" :
        model.page.slug === "blog" ? "Blog" : undefined,
      description: model.description, locale: model.locale, publisher: { name: CORPORATE_FACTS.name, url: siteUrl },
      organization: buildOrganizationSchema(siteUrl), publishedAt: model.page.id > 0 ? model.page.publishedAt : undefined,
      blocks: model.page.blocks.map(block => ({ ...block, content: resolvePublicPageValue(block.content, {
        title: model.page.title, slug: model.page.slug, locale: model.locale,
      }) })),
    });
  }
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: model.title,
    url: `${siteUrl}${model.canonicalPath}`,
  };
}

export function withPublicRenderOrigin(html: string, siteUrl: string): string {
  return replaceMeta(html, "name", "public-site-origin", siteUrl);
}

export function renderPublicCatalogHtml(input: {
  indexHtml: string;
  model: PublicCatalogRenderModel;
  siteUrl: string;
  nonce: string;
  preloadHrefs?: string[];
  pageStyleHrefs?: string[];
  seoTechnicalPolicy?: WebsiteSeoTechnicalPolicy;
}): string {
  const siteUrl = input.siteUrl.replace(/\/$/, "");
  const detailSeo = detailContentForModel(input.model)?.seo;
  const managedSeo = input.model.kind === "page_detail" ? input.model.page.seo : undefined;
  const model = detailSeo
    ? { ...input.model, title: detailSeo.title, description: detailSeo.description } as PublicCatalogRenderModel
    : input.model;
  const canonicalUrl = `${siteUrl}${model.canonicalPath}`;
  let html = withPublicRenderOrigin(input.indexHtml, siteUrl)
    .replace(/<html\s+lang=["'][^"']+["']([^>]*)>/i, `<html lang="${model.locale}"${["ar", "fa", "ur"].includes(model.locale) ? " dir=\"rtl\"" : ""}$1>`)
    .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(model.title)}</title>`)
    .replace(/<link\s+rel=["']canonical["'][^>]*>/i, `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`)
    .replace(/<script\b/g, `<script nonce="${escapeHtml(input.nonce)}"`);

  html = html.replace(/\s*<link\s+[^>]*rel=["']alternate["'][^>]*hreflang=["'][^"']+["'][^>]*>/gi, "");

  html = replaceMeta(html, "name", "description", model.description);
  html = replaceMeta(html, "name", "robots", websiteRobotsDirective({
    indexable: model.indexable,
    policy: input.seoTechnicalPolicy,
  }));
  html = replaceMeta(html, "property", "og:title", detailSeo?.ogTitle || (typeof managedSeo?.ogTitle === "string" ? managedSeo.ogTitle : model.title));
  html = replaceMeta(html, "property", "og:description", detailSeo?.ogDescription || (typeof managedSeo?.ogDescription === "string" ? managedSeo.ogDescription : model.description));
  html = replaceMeta(html, "property", "og:url", canonicalUrl);
  html = replaceMeta(html, "property", "og:locale", `${model.locale}_${OG_LOCALE_COUNTRY[model.locale]}`);
  const template = model.kind === "page_detail" ? findWebsiteSourceTemplate(model.page.template) : undefined;
  const isArticle = model.kind === "article_detail" || (template && "schema" in template && template.schema !== "Service");
  html = replaceMeta(html, "property", "og:type", isArticle ? "article" : "website");
  html = replaceMeta(html, "name", "twitter:card", "summary_large_image");
  html = replaceMeta(html, "name", "twitter:title", detailSeo?.twitterTitle || (typeof managedSeo?.twitterTitle === "string" ? managedSeo.twitterTitle : model.title));
  html = replaceMeta(html, "name", "twitter:description", detailSeo?.twitterDescription || (typeof managedSeo?.twitterDescription === "string" ? managedSeo.twitterDescription : model.description));
  const heroMedia = detailContentForModel(model)?.sections.find(section => section.key === "hero")?.images?.[0];
  const articleImage = model.kind === "article_detail" ? safePublicImageUrl(model.article.imageUrl) : null;
  const ogImage = absolutePublicImage(safePublicImageUrl(managedSeo?.ogImageUrl) || articleImage || heroMedia?.src, siteUrl)
    || siteUrl + "/opengraph.jpg";
  const imageAlt = heroMedia?.alt?.trim() || `${model.title} — Find And Study`;
  html = replaceMeta(html, "property", "og:image", ogImage);
  html = replaceMeta(html, "property", "og:image:alt", imageAlt);
  html = replaceMeta(html, "name", "twitter:image", absolutePublicImage(safePublicImageUrl(managedSeo?.twitterImageUrl) || undefined, siteUrl) || ogImage);
  html = replaceMeta(html, "name", "twitter:image:alt", imageAlt);

  let shell = model.kind === "country_list"
    ? renderCountryList(model)
    : model.kind === "program_list"
      ? renderProgramList(model)
    : model.kind === "program_detail"
      ? renderProgramDetail(model)
      : model.kind === "university_detail"
        ? renderUniversityDetail(model)
        : model.kind === "destination_detail"
          ? renderDestinationDetail(model)
          : model.kind === "city_detail"
            ? renderCityDetail(model)
            : model.kind === "article_detail"
              ? renderArticleDetail(model)
              : model.kind === "page_detail"
                ? renderPageDetail(model)
                : renderNotFound(model);
  shell = mergeHybridDetailContent(shell, model);
  shell = shell.replace("</main>", `${renderDetailContent(model)}</main>`);
  if(model.contentLinks?.length){
    const links=model.contentLinks;
    const html=`<section data-content-links class="mx-auto my-8 w-full max-w-7xl px-4 sm:px-6"><h2 class="text-2xl font-bold">${escapeHtml(contentNetworkTitles[model.locale]??'')}</h2><div class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">${links.map(link=>`<a class="rounded-2xl border p-5 font-semibold" href="${escapeHtml(link.canonicalPath)}">${escapeHtml(link.title)} →</a>`).join('')}</div></section><script id="public-content-links" type="application/json">${JSON.stringify({path:model.canonicalPath,locale:model.locale,links}).replace(/</g,'\\u003c')}</script>`;
    shell=shell.replace('</main>',html+'</main>');
  }
  const appearanceRules: string[] = [];
  if (model.detailLayout) {
    const layout = model.detailLayout;
    const pagePresentation = detailContentPresentationOverrides(model.editorial);
    const sections = new Map<string, string>();
    shell = shell.replace(/<section data-detail-section="([a-zA-Z-]+)"[\s\S]*?<\/section>/g, (markup, key) => {
      const setting: DetailSectionPresentation = { ...(layout.presentation?.[key] ?? {}), ...(pagePresentation[key] ?? {}) };
      const attributes = Object.keys(setting).length
        ? `${setting.tone ? ` data-template-tone="${escapeHtml(setting.tone)}"` : ""}${setting.width ? ` data-template-width="${escapeHtml(setting.width)}"` : ""}${setting.spacing ? ` data-template-spacing="${escapeHtml(setting.spacing)}"` : ""}${setting.align ? ` data-template-align="${escapeHtml(setting.align)}"` : ""}${setting.minHeight ? ` data-template-min-height="${escapeHtml(setting.minHeight)}"` : ""}`
        : "";
      if (Object.keys(setting).length && !layout.hidden.includes(key)) {
        const declarations: string[] = [];
        if (setting.backgroundColor) declarations.push(`background-color:${setting.backgroundColor}`);
        if (setting.textColor) declarations.push(`color:${setting.textColor}`);
        if (setting.accentColor) declarations.push(`--detail-section-accent:${setting.accentColor}`, `--detail-accent:${setting.accentColor}`);
        const overlay = setting.overlayColor && setting.overlayOpacity !== undefined
          ? `rgba(${parseInt(setting.overlayColor.slice(1, 3), 16)},${parseInt(setting.overlayColor.slice(3, 5), 16)},${parseInt(setting.overlayColor.slice(5, 7), 16)},${setting.overlayOpacity / 100})`
          : null;
        const image = setting.backgroundImageUrl ? `url(${JSON.stringify(setting.backgroundImageUrl).replace(/</g, "\\3c ")})` : null;
        if (overlay || image) declarations.push(`background-image:${[overlay ? `linear-gradient(${overlay},${overlay})` : null, image].filter(Boolean).join(",")}`);
        if (setting.backgroundImageFit) declarations.push(`background-size:${setting.backgroundImageFit}`);
        if (setting.backgroundImagePosition) declarations.push(`background-position:${setting.backgroundImagePosition}`);
        if (setting.backgroundImageRepeat) declarations.push(`background-repeat:${setting.backgroundImageRepeat}`);
        if (declarations.length) appearanceRules.push(`.public-detail>[data-detail-section="${key}"]{${declarations.join(";")}}`);
      }
      sections.set(key, attributes ? markup.replace("<section ", `<section${attributes} `) : markup);
      return "";
    });
    const ordered = layout.sections.filter(key => !layout.hidden.includes(key)).map(key => sections.get(key) ?? "").join("");
    shell = shell.replace("</main>", `${ordered}</main>`);
    for (const key of layout.hidden) shell = shell.replace(new RegExp(`<a href="#${key}"[^>]*>[\\s\\S]*?<\\/a>`, "g"), "");
  }
  const configuredAlternatePaths = (
    model.kind === "program_detail"
    || model.kind === "university_detail"
    || model.kind === "destination_detail"
    || model.kind === "city_detail"
    || model.kind === "article_detail"
    || model.kind === "page_detail"
  )
    ? model.alternatePaths
    : {};
  const alternatePaths = {
    ...configuredAlternatePaths,
    [model.locale]: configuredAlternatePaths[model.locale] ?? model.canonicalPath,
  };
  const hreflangLinks = PROGRAM_SUPPORTED_LOCALES.flatMap((locale) => {
    const path = alternatePaths[locale];
    return path
      ? [`  <link rel="alternate" hreflang="${locale}" href="${escapeHtml(`${siteUrl}${path}`)}" />`]
      : [];
  });
  const xDefaultLocale = (input.seoTechnicalPolicy?.xDefaultLocale ?? "en") as ProgramSupportedLocale;
  const xDefaultPath = alternatePaths[xDefaultLocale] ?? alternatePaths.en ?? alternatePaths[model.locale];
  if (xDefaultPath) {
    hreflangLinks.push(`  <link rel="alternate" hreflang="x-default" href="${escapeHtml(`${siteUrl}${xDefaultPath}`)}" />`);
  }
  const preloadLinks = [...new Set(input.preloadHrefs ?? [])]
    .filter((href) => /^\/assets\/[A-Za-z0-9._-]+\.js$/.test(href))
    .slice(0, 16)
    .map((href) => `  <link rel="modulepreload" crossorigin href="${escapeHtml(href)}" />`);
  const appearanceStyle = appearanceRules.length ? `  <style nonce="${escapeHtml(input.nonce)}" data-detail-appearance>${appearanceRules.join("")}</style>\n` : "";
  const priorityImage = articleImage || (model.kind === "page_detail" && model.page.slug === "home"
    ? "/images/hero-world-map.svg" : null);
  const imagePreload = priorityImage ? `  <link rel="preload" as="image" href="${escapeHtml(priorityImage)}" fetchpriority="high" />\n` : "";
  // Reuse the public, published projection on the first client mount.
  const delivery = template && model.kind === "page_detail" && model.page.id > 0 ? safeJson({
    data: model.page,
    meta: { locale: model.locale, title: model.title, description: model.description,
      indexable: model.indexable, canonicalPath: model.canonicalPath, alternatePaths: model.alternatePaths },
  }) : "";
  const deliveryScript = delivery && delivery.length <= 48_000
    ? `  <script id="public-source-page-delivery" nonce="${escapeHtml(input.nonce)}" type="application/json">${delivery}</script>\n`
    : "";
  const sourceStyles = deliveryScript ? [...new Set(input.pageStyleHrefs ?? [])]
    .filter(href => /^\/assets\/[A-Za-z0-9._-]+\.css$/.test(href) && !html.includes(`href="${href}"`))
    .slice(0, 6).map(href => `  <link rel="stylesheet" href="${href}" />\n`).join("") : "";
  const extraHead = `  <meta name="csp-nonce" content="${escapeHtml(input.nonce)}" />\n  <meta name="public-render" content="ssr-isr-pilot" />\n${imagePreload}${preloadLinks.join("\n")}${preloadLinks.length ? "\n" : ""}${hreflangLinks.join("\n")}${hreflangLinks.length ? "\n" : ""}${appearanceStyle}${sourceStyles}${deliveryScript}  <script nonce="${escapeHtml(input.nonce)}" type="application/ld+json" data-public-json-ld-url="${escapeHtml(canonicalUrl)}" data-public-json-ld="ssr">${safeJson(structuredData(model, siteUrl))}</script>\n`;
  const rootMarker = deliveryScript ? "data-public-source-render-root" : "data-public-render-shell-root";
  if (deliveryScript) {
    const brand = escapeHtml(CORPORATE_FACTS.name);
    shell = `<header class="border-b bg-background"><div class="mx-auto flex h-20 max-w-7xl items-center px-4 sm:px-6 lg:px-8"><a href="/${model.locale}" class="inline-flex items-center"><img src="/api/settings/branding/logo?variant=header" alt="${brand}" width="220" height="48" class="h-12 w-40 object-contain sm:w-[220px]" /></a></div></header>${shell}`;
  }
  return html
    .replace("</head>", `${extraHead}${model.detailLayout ? `<script id="public-detail-layout" nonce="${escapeHtml(input.nonce)}" type="application/json">${safeJson(model.detailLayout)}</script>` : ""}</head>`)
    .replace(/<div\s+id=["']root["']\s*><\/div>/i, `<div id="root" ${rootMarker}="true">${shell}${renderConsentShell(model)}</div>`);
}

export function publicCatalogCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self'",
    `style-src-elem 'self' 'nonce-${nonce}'`,
    "style-src-attr 'none'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self' https:",
    "frame-src 'self' https://maps.google.com https://www.google.com/maps",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
