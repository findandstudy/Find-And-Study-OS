import { blogReadingLabels, blogReadingTools } from "@workspace/api-zod";
import { ArrowUpRight, ChevronDown, FileDown, ListTree } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { sanitizePublicHtmlContent } from "@/lib/publicHtmlSanitizer";
import type { ImportedArticleReading, ImportedPublicPage } from "@/lib/website/importedPublicPage";
import { PublicPageHeader } from "./PublicPageHeader";
import "./guideEditorial.css";
import "./importedPriorityArticle.css";

const serviceLabels: Record<string, string> = {
  az: "Digər xidmətlər",
  en: "Other services",
  ru: "Другие услуги",
};

export function ImportedPriorityArticle({ page, reading, worksheetSlot }: {
  page: ImportedPublicPage; reading: ImportedArticleReading; worksheetSlot?: HTMLElement;
}) {
  const { t, localePath } = useI18n();
  const { action, cover, heading } = page;
  const [failedCover, setFailedCover] = useState<string>();
  useEffect(() => {
    const grid = worksheetSlot?.closest<HTMLElement>(".priority-article-grid");
    const image = grid?.querySelector<HTMLImageElement>(".priority-article-cover img");
    if (!grid || !image) return;
    const hideCover = () => {
      const rail = image.closest("aside");
      image.closest("figure")?.remove();
      if (rail && !rail.querySelector("details")) {
        rail.remove();
        grid.dataset.rail = "false";
      }
    };
    if (image.complete && !image.naturalWidth) hideCover();
    image.addEventListener("error", hideCover, { once: true });
    return () => image.removeEventListener("error", hideCover);
  }, [worksheetSlot]);
  const isGuide = page.kind === "guide" || page.kind === "blog";
  const blog = page.locale === "az" ? "Bloq" : t("nav.blog");
  const blogPath = page.articleDirectory ?? localePath("/blog");
  const related = page.service?.links.filter(item => item.path !== window.location.pathname) ?? [];
  const { body, csv } = blogReadingTools(sanitizePublicHtmlContent(page.contentHtml), true);
  const outline = reading.outline && reading.outline.length > 1 ? reading.outline : [];
  const labels = blogReadingLabels[page.locale] ?? blogReadingLabels.en!;
  const displayCover = cover && failedCover !== cover.src ? cover : undefined;
  const hasRail = Boolean(displayCover || outline.length);
  const services = serviceLabels[page.locale] ?? serviceLabels.en;
  const worksheet = isGuide && csv ? (
    <Button className="mt-6 rounded-full" asChild variant="outline">
      <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download="guide-worksheet.csv">
        <FileDown aria-hidden="true" className="size-4" />
        {page.locale === "az" ? "İş vərəqini endirin (CSV)" : labels.download}
      </a>
    </Button>
  ) : null;

  if (worksheetSlot) return createPortal(worksheet, worksheetSlot);

  return (
    <div className="priority-article">
      <PublicPageHeader title={heading} backgroundImage={null} parents={isGuide ? [{ title: blog, url: blogPath }] : []} />
      <div className="priority-article-grid" data-rail={hasRail}>
        <div className="priority-article-intro">
          {reading.intro && <p>{reading.intro}</p>}
          {action && <Button className="priority-article-action rounded-full" asChild>
            <a href={action.href}>{action.label}<ArrowUpRight aria-hidden="true" className="size-4" /></a>
          </Button>}
        </div>

        {hasRail && <aside className="priority-article-rail">
          {outline.length > 0 && <details className="priority-article-outline" open>
            <summary>
              <ListTree aria-hidden="true" className="size-4 shrink-0" />
              <span>{reading.contentsLabel}</span>
              <ChevronDown aria-hidden="true" className="priority-article-chevron size-4 shrink-0" />
            </summary>
            <nav aria-label={reading.contentsLabel}>
              <ul>{outline.map(section => <li key={section.id}>
                <a href={`#${section.id}`}>{section.title}</a>
              </li>)}</ul>
            </nav>
          </details>}
          {displayCover && <figure className="priority-article-cover">
            <img src={displayCover.src} alt={displayCover.alt} width="480" height="300" decoding="async"
              onError={() => setFailedCover(displayCover.src)} />
          </figure>}
        </aside>}

        <article className="priority-article-content">
          <div className="guide-html prose prose-slate max-w-none break-words dark:prose-invert"
            dangerouslySetInnerHTML={{ __html: body }} />
          {worksheet}
        </article>
        {related.length > 0 && <nav className="priority-article-related" aria-label={services}>
          <h2>{services}</h2>
          <ul>{related.map(item => <li key={item.path}>
            <a href={item.path}>{item.title}<ArrowUpRight aria-hidden="true" className="size-4" /></a>
          </li>)}</ul>
        </nav>}
      </div>
    </div>
  );
}
