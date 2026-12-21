import { lazy, useEffect } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Button } from "@/components/ui/button";
import { sanitizePublicHtmlContent } from "@/lib/publicHtmlSanitizer";
import { readImportedReadingSlots, type ImportedPublicPage as Page } from "@/lib/website/importedPublicPage";
import { PublicPageHeader } from "./PublicPageHeader";
import { ImportedPageSeo } from "./ImportedPageSeo";
import { ImportedPriorityArticle } from "./ImportedPriorityArticle";
import { ImportedUniversityDetail } from "./UniversityDetail";
import "./innerPagesVistara.css";
import "./importedPageDirectory.css";
import "./importedPageLayout.css";
import "./importedReadingBlocks.css";

const CountryDetail = lazy(() => import("./CountryDetail"));
const CityDetail = lazy(() => import("./CityDetail"));
const ProgramCatalogue = lazy(() => import("./Programs").then(module => ({ default: module.ProgramCatalogue })));
const GuideArticle = lazy(() => import("./GuideDetail").then(module => ({ default: module.GuideArticle })));
const BlogDirectory = lazy(() => import("./Blog").then(module => ({ default: module.BlogDirectory })));
const ImportedServicePage = lazy(() => import("./ImportedServicePage"));
const ImportedPageDirectory = lazy(() => import("./ImportedPageDirectory"));

export default function ImportedPublicPage({ page }: { page: Page }) {
  const { kind, heading, description, cover, action } = page;
  const readingSlots = page.priorityArticle ? readImportedReadingSlots() : null;

  useEffect(() => {
    try {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (id) document.getElementById(id)?.scrollIntoView();
    } catch {
      // Malformed fragments can be ignored without affecting the page.
    }
  }, []);

  let content;
  if (kind === "directory" && page.directory) {
    content = <ImportedPageDirectory page={page} entries={page.directory} />;
  } else if (kind === "university") {
    content = <ImportedUniversityDetail profile={page.university ?? { name: heading, overview: [description].filter(Boolean) }} />;
  } else if (kind === "destination" && page.location) {
    content = <CountryDetail slug={page.location.catalogueKey} archive={page.location} />;
  } else if (kind === "city" && page.location) {
    content = <CityDetail routeKey={page.location.catalogueKey} archive={page.location} />;
  } else if (kind === "program" && page.program) {
    content = <ProgramCatalogue archive={page.program} archiveEvidence={page.programmeEvidenceHtml
      ? <div className="imported-programme-evidence" dangerouslySetInnerHTML={{ __html: sanitizePublicHtmlContent(page.programmeEvidenceHtml) }} />
      : undefined} />;
  } else if (page.priorityArticle) {
    content = <ImportedPriorityArticle page={page} reading={page.priorityArticle} worksheetSlot={readingSlots?.worksheet} />;
  } else if (kind === "guide" || kind === "blog") {
    content = <GuideArticle article={{
      title: heading, excerpt: description, body: page.contentHtml, imageUrl: cover?.src, imageAlt: cover?.alt, readTime: null,
    }} archive={{ action, directory: page.articleDirectory }} />;
  } else if (kind === "blog-index" && page.blogIndex) {
    content = <BlogDirectory archive={{ ...page.blogIndex, heading }} />;
  } else if (kind === "service" && page.service) {
    content = <ImportedServicePage page={page} service={page.service} />;
  } else {
    content = (
      <div className="inner-guide-page">
        <PublicPageHeader title={heading} />
        <div className="inner-guide-stage">
          {cover && <figure className="inner-guide-cover"><img src={cover.src} alt={cover.alt} width="800" height="500" loading="lazy" decoding="async" /></figure>}
          <article className="inner-guide-article">
            {description && <p className="inner-guide-lead">{description}</p>}
            <div className="guide-html prose prose-slate max-w-none break-words dark:prose-invert"
              dangerouslySetInnerHTML={{ __html: sanitizePublicHtmlContent(page.contentHtml) }} />
            {action && <Button asChild className="mt-8 rounded-full"><a href={action.href}>{action.label}<ArrowUpRight aria-hidden="true" /></a></Button>}
          </article>
        </div>
      </div>
    );
  }

  return (
    <PublicLayout pageLanguages={page.alternates} pageLanguage={page.locale} slots={readingSlots ?? undefined}>
      {kind === "university" || kind === "guide" || kind === "service"
        ? <div className={`imported-layout imported-layout--${kind}`}>{content}</div>
        : content}
      {readingSlots ? createPortal(<ImportedPageSeo page={page} />, readingSlots.seo) : <ImportedPageSeo page={page} />}
    </PublicLayout>
  );
}
