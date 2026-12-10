import { isValidLanguage, type Language } from "@/lib/i18n/index";

export type ImportedPageLanguage = Language | "az";
export type ImportedPageLanguages = Partial<Record<ImportedPageLanguage, string>>;

export type ImportedPublicPage = {
  locale: ImportedPageLanguage;
  kind: "university" | "program" | "guide" | "page";
  heading: string;
  description: string;
  contentHtml: string;
  cover?: { src: string; alt: string };
  action?: { href: string; label: string };
  alternates: ImportedPageLanguages;
};

function isPageLanguage(locale: unknown): locale is ImportedPageLanguage {
  return typeof locale === "string" && (locale === "az" || isValidLanguage(locale));
}

function isLocalPath(value: unknown): value is string {
  return typeof value === "string" && /^\/(?!\/)/.test(value) && !/[\\\u0000-\u001f\u007f]/.test(value);
}

export function readImportedPublicPage(): ImportedPublicPage | null {
  if (typeof window === "undefined" || window.location.hostname !== "staging.findandstudy.com") return null;
  const marker = document.getElementById("staging-imported-page");
  const main = document.querySelector("#root [data-imported-content]");
  const heading = document.querySelector("#root h1")?.textContent?.trim();
  if (!marker?.textContent || !main || !heading) return null;

  try {
    const data = JSON.parse(marker.textContent);
    const path = window.location.pathname.split("/").map(part => encodeURIComponent(decodeURIComponent(part))).join("/");
    if (data?.version !== 1 || data.path !== path || !isPageLanguage(data.locale)
      || !["university", "program", "guide", "page"].includes(data.kind) || typeof data.description !== "string") return null;

    const alternates: ImportedPageLanguages = {};
    for (const [locale, path] of Object.entries(data.alternates ?? {})) {
      if (isPageLanguage(locale) && isLocalPath(path)) alternates[locale] = path;
    }
    const cover = typeof data.cover?.alt === "string" && typeof data.cover?.src === "string"
      && /^\/legacy-site\/media\/[a-f0-9]{64}$/.test(data.cover.src) ? data.cover : undefined;
    const action = typeof data.action?.label === "string" && isLocalPath(data.action?.href) ? data.action : undefined;
    return {
      locale: data.locale,
      kind: data.kind,
      heading,
      description: data.description,
      contentHtml: main.innerHTML,
      cover,
      action,
      alternates,
    };
  } catch {
    return null;
  }
}
