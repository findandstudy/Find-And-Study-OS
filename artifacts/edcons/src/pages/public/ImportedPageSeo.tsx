import { CheckCircle2, ChevronDown, CircleAlert } from "lucide-react";
import type { ImportedPublicPage, ImportedSeoIssue } from "@/lib/website/importedPublicPage";

const issueCopy: Record<ImportedSeoIssue, { en: string; tr: string }> = {
  "missing-title": { en: "The SEO title is missing.", tr: "SEO başlığı eksik." },
  "shared-title": { en: "Another page in this language uses the same SEO title.", tr: "Aynı dilde başka bir sayfa bu SEO başlığını kullanıyor." },
  "missing-description": { en: "The meta description is missing.", tr: "Meta açıklaması eksik." },
  "shared-description": { en: "Another page in this language uses the same meta description.", tr: "Aynı dilde başka bir sayfa bu meta açıklamasını kullanıyor." },
  "main-heading": { en: "The page needs one main heading.", tr: "Sayfanın tek bir ana başlığı (H1) olmalı." },
  canonical: { en: "The canonical URL needs review.", tr: "Canonical adresi incelenmeli." },
  "language-links": { en: "At least one language pairing in the source needs review.", tr: "Kaynakta yer alan en az bir dil eşleşmesi incelenmeli." },
  "empty-content": { en: "The initial HTML contains no readable page content.", tr: "İlk HTML yanıtında okunabilir sayfa içeriği yok." },
  "shared-content": { en: "Another page in this language repeats this page’s editorial text.", tr: "Bu sayfanın metni aynı dilde başka bir sayfada da kullanılıyor." },
};

const labels = {
  en: {
    heading: "SEO checks", checks: "Checks passed", review: "Needs review", title: "SEO title",
    description: "Meta description", canonical: "Canonical URL", old: "Original URL",
    languages: "Verified translations", words: "Words in the initial content",
    indexing: "Search indexing", stage: "Disabled on staging", missing: "Missing",
  },
  tr: {
    heading: "SEO kontrolü", checks: "Kontroller geçti", review: "İnceleme gerekli", title: "SEO başlığı",
    description: "Meta açıklaması", canonical: "Canonical adres", old: "Eski adres",
    languages: "Doğrulanan dil karşılıkları", words: "İlk içerikteki kelime sayısı",
    indexing: "Dizine ekleme", stage: "Staging’de kapalı", missing: "Eksik",
  },
};

export const seoReviewAnchor = "seo-quality";

export function SeoReviewStatus({ issues, locale }: { issues: ImportedSeoIssue[]; locale: "en" | "tr" }) {
  const needsReview = issues.length > 0;
  const Icon = needsReview ? CircleAlert : CheckCircle2;
  const color = needsReview
    ? "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
    : "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200";

  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${color}`}>
    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    {needsReview ? labels[locale].review : labels[locale].checks}
  </span>;
}

export function ImportedPageSeo({ page }: { page: ImportedPublicPage }) {
  const seo = page.seo;
  if (!seo) return null;
  const locale = page.locale === "tr" ? "tr" : "en";
  const copy = labels[locale];
  const translations = Object.keys(page.alternates).filter((language) => language !== page.locale).length;
  const fields = [
    { label: copy.title, value: seo.title },
    { label: copy.description, value: page.description },
    { label: copy.canonical, value: seo.canonical, dir: "ltr" },
    ...(page.originalPath ? [{ label: copy.old, value: page.originalPath, dir: "ltr" }] : []),
    { label: copy.languages, value: translations.toLocaleString(locale) },
    { label: copy.words, value: seo.words.toLocaleString(locale) },
    { label: copy.indexing, value: copy.stage },
  ];

  return <section className="mx-auto w-full max-w-6xl px-4 pb-10 pt-5 sm:px-6" lang={locale} dir="ltr">
    <details id={seoReviewAnchor} open={window.location.hash === `#${seoReviewAnchor}` || undefined}
      className="group scroll-mt-24 overflow-hidden rounded-xl border border-border bg-card">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        {copy.heading}
        <SeoReviewStatus issues={seo.issues} locale={locale} />
        <ChevronDown className="ms-auto h-4 w-4 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="space-y-4 border-t border-border p-4 sm:p-5">
        {seo.issues.length > 0 && <ul className="list-disc space-y-1 ps-5 text-sm text-foreground">
          {seo.issues.map((issue) => <li key={issue}>{issueCopy[issue][locale]}</li>)}
        </ul>}
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          {fields.map(({ label, value, dir }) => <div key={label} className="min-w-0">
            <dt className="font-medium">{label}</dt>
            <dd dir={dir ?? "auto"} className="mt-1 break-words text-muted-foreground">{value || copy.missing}</dd>
          </div>)}
        </dl>
      </div>
    </details>
  </section>;
}
