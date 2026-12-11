import { isReservedPublicPageSlug, parsePublicCatalogPageBlockSource } from "./publicCatalogRenderContract";
import { PROGRAM_SUPPORTED_LOCALES, type ProgramSupportedLocale } from "./programTranslationContract";
import { STUDENT_SERVICES, canonicalServiceSlug, serviceCopy, servicePageBlocks } from "@workspace/api-zod/student-services";
import { findWebsiteSourceTemplate } from "@workspace/api-zod/website-source-page";
import { buildWebsiteSourceDraft } from "./websiteSourceDraft";

/** Authoring input only: never accepts catalogue facts, publication state or actor IDs. */
export function parseWebsitePageDraft(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid page draft");
  const body = input as Record<string, unknown>;
  const starter = body.starter ?? "blank";
  const sourceTemplate = findWebsiteSourceTemplate(starter);
  const allowed = new Set(["title", "slug", "locale", "starter", "country", "city",
    ...(sourceTemplate ? ["sourceUrl", "sourceText"] : [])]);
  if (Object.keys(body).some(key => !allowed.has(key))) throw new Error("Unsupported page field");
  const title = text(body.title, 200);
  const slug = text(body.slug, 150);
  if (!title) throw new Error("Page title is required");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || isReservedPublicPageSlug(slug)
    || PROGRAM_SUPPORTED_LOCALES.includes(slug as ProgramSupportedLocale)) {
    throw new Error("Use a unique lowercase page address; system routes are reserved");
  }
  const locale = authoringLocale(body.locale ?? "en");
  const serviceSlug = starter === "student-services" ? "services" : typeof starter === "string" && starter.startsWith("student-service:") ? starter.slice("student-service:".length) : null;
  if (serviceSlug !== null) {
    const service = STUDENT_SERVICES.find(s=>canonicalServiceSlug(s.slug)===serviceSlug);
    if(serviceSlug!=="services"&&!service)throw new Error("Invalid service starter");
    if(!["en","tr"].includes(locale))throw new Error("Service starters support English and Turkish; translate the saved draft for other languages");
    const other=locale==="en"?"tr":"en", translatedTitle=service?serviceCopy(service,other).name:other==="tr"?"Hizmetlerimiz":"Our Services";
    const description=service?serviceCopy(service,locale).summary:locale==="tr"?"Find And Study ile transfer, sigorta, SIM kart, konaklama, tercüme ve öğrenci hizmet paketlerini keşfedin.":"Explore Find And Study student services: airport transfers, health insurance, SIM cards, accommodation, translation and service packages.";
    const translatedDescription=service?serviceCopy(service,other).summary:other==="tr"?"Find And Study öğrenci hizmetlerini keşfedin: karşılama, konaklama, sigorta, iletişim ve belge desteği.":"Explore Find And Study support for your arrival, accommodation, insurance, connectivity and document preparation.";
    return {page:{title,slug,locale,template:"default",status:"draft",robotsIndex:false,robotsFollow:true,metaTitle:`${title} | Find And Study`,metaDescription:description,translationsJson:{[other]:{title:translatedTitle,metaTitle:`${translatedTitle} | Find And Study`,metaDescription:translatedDescription,blocks:servicePageBlocks(serviceSlug,other)}}},blocks:servicePageBlocks(serviceSlug,locale)};
  }
  const source = starter === "blank" || sourceTemplate ? null : parsePublicCatalogPageBlockSource(starter);
  if (starter !== "blank" && !source && !sourceTemplate) throw new Error("Invalid page starter");
  const country = text(body.country ?? "", 120);
  const city = text(body.city ?? "", 120);
  const blocks = source ? [{
      blockType: "hero", content: { title }, settings: {}, sortOrder: 0, isVisible: true,
    }, {
      blockType: "catalog_grid", content: { title, source, limit: 6, country, city },
      settings: {}, sortOrder: 1, isVisible: true,
    }] : [];
  return {
    page: {
      title,
      slug,
      locale,
      template: sourceTemplate?.id ?? "default",
      status: "draft",
      robotsIndex: false,
      robotsFollow: true,
    },
    blocks,
  };
}

export async function prepareWebsitePageDraft(input: unknown) {
  const draft = parseWebsitePageDraft(input);
  const template = findWebsiteSourceTemplate(draft.page.template);
  if (!template) return draft;
  const request = input as Record<string, unknown>;
  const { blocks, seo } = await buildWebsiteSourceDraft({
    request, template, title: draft.page.title, locale: draft.page.locale,
    country: text(request.country ?? "", 120), city: text(request.city ?? "", 120),
  });
  return { page: { ...draft.page, ...seo }, blocks };
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f]/.test(value)) throw new Error("Invalid text field");
  return value.trim();
}

function authoringLocale(value: unknown): ProgramSupportedLocale {
  if (typeof value !== "string" || !PROGRAM_SUPPORTED_LOCALES.includes(value as ProgramSupportedLocale)) throw new Error("Unsupported locale");
  return value as ProgramSupportedLocale;
}

export function parseWebsiteCatalogPreview(input: Record<string, unknown>) {
  const source = parsePublicCatalogPageBlockSource(input.source);
  if (!source || typeof input.source !== "string") throw new Error("Invalid catalogue source");
  const rawLimit = input.limit ?? "6";
  if (typeof rawLimit !== "string" || !/^\d{1,6}$/.test(rawLimit) || Number(rawLimit) < 1) throw new Error("Preview limit must be a positive integer");
  const limit = Math.min(12, Number(rawLimit)); // Legacy saved values are bounded, not rejected.
  const ids: Record<string, number> = {};
  for (const key of ["countryId", "cityId", "universityId"]) {
    if (input[key] === undefined || input[key] === "") continue;
    if (typeof input[key] !== "string" || !/^[1-9]\d{0,8}$/.test(input[key] as string)) throw new Error(`Invalid ${key}`);
    ids[key] = Number(input[key]);
  }
  return {
    config: { source, limit, country: text(input.country ?? "", 120), city: text(input.city ?? "", 120), ...ids,
      degree: text(input.degree ?? "", 120), language: text(input.language ?? "", 120), institutionType: text(input.institutionType ?? "", 120) },
    locale: authoringLocale(input.locale ?? "en"),
  };
}
