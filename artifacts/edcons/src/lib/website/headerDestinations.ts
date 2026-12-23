import type { PublicCountryItem } from "./countryDirectory";
import countryNames from "./headerCountryNames.json";

// Browser ICU bundles vary by version and OS. Keep the catalog labels for
// affected locales independent of the visitor's browser language.
const catalogCountryNames: Record<string, Record<string, string>> = countryNames;

export type HeaderLink = {
  key: string;
  href: string;
  label: string;
  target?: string;
  countryCode?: string;
  children?: HeaderLink[];
};

const countryPage = /^\/(?:[a-z]{2}\/)?countries\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/;
const localizedCountryPage = /^\/[a-z]{2}\/countries\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/;
export const headerCountryIndex = /^\/(?:[a-z]{2}\/)?countries\/?$/;

export function isHeaderDestinationGroup(item: { href: string; children?: { href: string }[] }) {
  return headerCountryIndex.test(item.href) && Boolean(item.children?.some(child => headerCountryIndex.test(child.href)));
}

export function mergeHeaderDestinations(
  configured: HeaderLink[],
  active: PublicCountryItem[],
  english: PublicCountryItem[],
  locale: string,
): HeaderLink[] {
  const fallbackByCode = new Map(english.map(item => [item.countryCode?.toUpperCase(), item]));
  const configuredBySlug = new Map(configured.flatMap(link => {
    const slug = countryPage.exec(link.href)?.[1];
    return slug ? [[slug, link] as const] : [];
  }));
  const directory = configured.filter(link => headerCountryIndex.test(link.href));
  const manual = configured.filter(link => !headerCountryIndex.test(link.href) && !countryPage.test(link.href));
  const localNames = new Intl.DisplayNames([locale, "en"], { type: "region", fallback: "none" });
  const destinations = new Map<string, HeaderLink>();
  for (const item of active) {
    const code = item.countryCode?.toUpperCase();
    const fallback = code ? fallbackByCode.get(code)?.canonicalPath : undefined;
    const href = localizedCountryPage.test(item.canonicalPath) ? item.canonicalPath : fallback;
    const slug = href && localizedCountryPage.test(href) ? countryPage.exec(href)?.[1] : undefined;
    if (!href || !slug || destinations.has(slug)) continue;
    const label = code && /^[A-Z]{2}$/.test(code)
      ? catalogCountryNames[locale]?.[code] ?? localNames.of(code) ?? item.name
      : item.name;
    const configuredLink = configuredBySlug.get(slug);
    destinations.set(slug, {
      key: `country-${slug}`,
      label,
      ...configuredLink,
      href,
      countryCode: code && /^[A-Z]{2}$/.test(code) ? code : undefined,
    });
  }
  const collator = new Intl.Collator(locale, { sensitivity: "base" });
  const curated = [...destinations.values()].filter(link => link.children?.length);
  const other = [...destinations.values()].filter(link => !link.children?.length);
  return [...directory, ...curated.sort((a, b) => collator.compare(a.label, b.label)),
    ...other.sort((a, b) => collator.compare(a.label, b.label)), ...manual];
}

export function matchHeaderDestination(link: HeaderLink, query: string) {
  const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ı/g, "i");
  return normalize(`${link.label} ${link.countryCode ?? ""} ${countryPage.exec(link.href)?.[1] ?? ""}`)
    .includes(normalize(query.trim()));
}
