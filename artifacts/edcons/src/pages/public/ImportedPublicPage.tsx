import { useEffect } from "react";
import { ArrowUpRight } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { sanitizePublicHtmlContent } from "@/lib/publicHtmlSanitizer";
import type { ImportedPublicPage as Page } from "@/lib/website/importedPublicPage";
import { DetailBreadcrumbs } from "./DetailEditorial";
import { detailCopy } from "./detailPresentation";
import { PublicPageHeader } from "./PublicPageHeader";
import { ImportedUniversityDetail } from "./UniversityDetail";
import "./innerPagesVistara.css";

export default function ImportedPublicPage({ page }: { page: Page }) {
  const { lang, t, localePath } = useI18n();
  const { kind, heading, description, cover, action } = page;
  const copy = detailCopy(lang);

  useEffect(() => {
    try {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (id) document.getElementById(id)?.scrollIntoView();
    } catch {
      // Malformed fragments can be ignored without affecting the page.
    }
  }, []);

  if (kind === "university") {
    return (
      <PublicLayout pageLanguages={page.alternates} pageLanguage={page.locale}>
        <ImportedUniversityDetail profile={page.university ?? { name: heading, overview: [description].filter(Boolean) }} />
      </PublicLayout>
    );
  }

  const content = (
    <div className="guide-html prose prose-slate max-w-none break-words dark:prose-invert"
      dangerouslySetInnerHTML={{ __html: sanitizePublicHtmlContent(page.contentHtml) }} />
  );
  const actionButton = action && (
    <Button asChild className="mt-8 rounded-full">
      <a href={action.href}>{action.label}<ArrowUpRight aria-hidden="true" /></a>
    </Button>
  );

  return (
    <PublicLayout pageLanguages={page.alternates} pageLanguage={page.locale}>
      {kind === "program" ? (
        <div className="public-detail detail-program">
          <section data-detail-section="hero">
            <div className="detail-hero">
              <div className="detail-wrap detail-hero-top">
                <DetailBreadcrumbs label={copy.catalogue} items={[
                  { label: t("nav.home"), path: localePath("/") },
                  { label: t("nav.programs"), path: localePath("/programs") },
                  { label: heading },
                ]} />
              </div>
              <div className="detail-wrap detail-hero-main">
                <div className="detail-hero-content">
                  <div className="detail-identity">
                    <p className="detail-eyebrow">{copy.program}</p>
                  </div>
                  <h1>{heading}</h1>
                  {description && <p className="detail-hero-lead">{description}</p>}
                  {actionButton}
                </div>
                {cover && <img src={cover.src} alt={cover.alt} className="mx-auto h-auto max-h-[320px] max-w-full rounded-2xl object-contain" fetchPriority="high" decoding="async" />}
              </div>
            </div>
          </section>
          <section className="detail-section" data-detail-section="overview">
            <article className="detail-wrap">{content}</article>
          </section>
        </div>
      ) : (
        <div className="inner-guide-page">
          <PublicPageHeader title={heading} parents={kind === "guide" ? [{ title: t("nav.blog"), url: localePath("/blog") }] : []} />
          <div className="inner-guide-stage">
            {cover && <figure className="inner-guide-cover"><img src={cover.src} alt={cover.alt} width="800" height="500" loading="lazy" decoding="async" /></figure>}
            <article className="inner-guide-article">
              {description && <p className="inner-guide-lead">{description}</p>}
              {content}
              {actionButton}
            </article>
          </div>
        </div>
      )}
    </PublicLayout>
  );
}
