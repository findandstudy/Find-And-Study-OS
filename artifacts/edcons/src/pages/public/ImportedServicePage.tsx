import { useI18n } from "@/hooks/use-i18n";
import type { ImportedPublicPage, ImportedServiceProfile } from "@/lib/website/importedPublicPage";
import { STUDENT_SERVICES, serviceDetailBlock, serviceImage, servicePageBlocks } from "@/lib/website/studentServices";
import { CmsBlock, CmsPageCanvas } from "./PublicPage";
import "./guideEditorial.css";

const serviceLabels: Record<string, { services: string; contactTitle: string; contact: string }> = {
  en: { services: "Our services", contactTitle: "Plan your next step", contact: "Talk to our team" },
  tr: { services: "Hizmetlerimiz", contactTitle: "Birlikte planlayalım", contact: "Ekibimizle görüşün" },
  az: { services: "Xidmətlərimiz", contactTitle: "Növbəti addımı planlaşdıraq", contact: "Komandamızla əlaqə saxlayın" },
  ar: { services: "خدماتنا", contactTitle: "خطّط لخطوتك التالية", contact: "تواصل مع فريقنا" },
  fa: { services: "خدمات ما", contactTitle: "برای گام بعدی برنامه‌ریزی کنید", contact: "با تیم ما تماس بگیرید" },
  fr: { services: "Nos services", contactTitle: "Préparons la suite ensemble", contact: "Contactez notre équipe" },
  ru: { services: "Наши услуги", contactTitle: "Спланируем следующие шаги", contact: "Свяжитесь с нашей командой" },
};

export default function ImportedServicePage({ page, service }: { page: ImportedPublicPage; service: ImportedServiceProfile }) {
  const { lang, t } = useI18n();
  const labels = serviceLabels[page.locale] ?? serviceLabels.en;
  const [banner, directory] = servicePageBlocks("services", lang);
  const isDirectory = service.slug === "services";
  const title = isDirectory && !service.intro?.length ? labels.services : page.heading;
  const nativeService = STUDENT_SERVICES.find(item => item.slug === service.slug);
  const detail = serviceDetailBlock(service.slug, lang, {
    title,
    intro: page.description,
    imageUrl: nativeService ? serviceImage(nativeService) : page.cover?.src,
    altText: nativeService ? title : page.cover?.alt || title,
    sidebarTitle: labels.services,
    menuItems: service.links.map(link => ({ title: link.title, url: link.path })),
    currentUrl: window.location.pathname,
    contactTitle: labels.contactTitle,
    contactLabel: labels.contact,
    contactText: "",
  });
  const serviceCards = {
    ...directory,
    content: {
      ...directory.content,
      eyebrow: "",
      title: "",
      subtitle: "",
      cards: service.links.map(link => ({
        title: link.title, description: link.excerpt, linkUrl: link.path, imageUrl: link.image,
      })),
    },
  };
  return (
    <CmsPageCanvas>
      <CmsBlock index={0} block={{ ...banner, content: { ...banner.content, title, breadcrumbLabel: t("nav.home") } }} />
      {isDirectory && service.intro?.length ? (
        <div className="mx-auto max-w-6xl space-y-3 px-4 pt-8 text-base leading-relaxed sm:px-6">
          {service.intro.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        </div>
      ) : null}
      {isDirectory ? <CmsBlock index={1} block={serviceCards} />
        : <CmsBlock index={1} block={detail} serviceArticleHtml={page.contentHtml} />}
    </CmsPageCanvas>
  );
}
