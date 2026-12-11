import {
  WEBSITE_SOURCE_BLOCK, WEBSITE_SOURCE_TEXT_LIMIT, findWebsiteSourceTemplate, websiteSourceUrl,
} from "@workspace/api-zod/website-source-page";
import { readBlogAiSource, type BlogAiSource } from "./blogAiDraft";
import { parseSafeOutboundUrl } from "./safeOutboundRequest";
import { buildWebsiteSeoDraft } from "./websiteSeoDraft";

const COPY: Record<string, [answer: string, sources: string, accessed: string, questions: string, catalogue: string]> = {
  en: ["Quick answer", "Sources", "Accessed", "Questions and answers", "Explore the catalogue"],
  tr: ["Kısa yanıt", "Kaynaklar", "Erişim tarihi", "Sorular ve yanıtlar", "Kataloğu inceleyin"],
  fr: ["En bref", "Sources", "Consulté le", "Questions et réponses", "Explorer le catalogue"],
  ru: ["Краткий ответ", "Источники", "Дата обращения", "Вопросы и ответы", "Смотреть каталог"],
  ar: ["إجابة مختصرة", "المصادر", "تاريخ الاطلاع", "أسئلة وأجوبة", "استكشف الدليل"],
  fa: ["پاسخ کوتاه", "منابع", "تاریخ دسترسی", "پرسش و پاسخ", "مشاهده فهرست"],
};

export class WebsiteSourceDraftError extends Error {
  constructor(readonly code: "INVALID_PAGE_SOURCE" | "PAGE_SOURCE_UNAVAILABLE" | "PAGE_SOURCE_INSUFFICIENT",
    message: string, readonly status: 400 | 422) {
    super(message);
  }
}

function sourceInput(input: Record<string, unknown>) {
  const provided = input.sourceText ?? "";
  const rawUrl = input.sourceUrl ?? "";
  if (typeof provided !== "string" || provided.length > WEBSITE_SOURCE_TEXT_LIMIT || typeof rawUrl !== "string") {
    throw new WebsiteSourceDraftError("INVALID_PAGE_SOURCE", "Provide a public HTTPS URL or paste valid source text", 400);
  }
  let url: string | null = null;
  if (rawUrl.trim()) {
    url = websiteSourceUrl(rawUrl);
    try {
      if (!url) throw new Error("invalid source URL");
      parseSafeOutboundUrl(url, { allowedPorts: [443] });
    } catch {
      throw new WebsiteSourceDraftError("INVALID_PAGE_SOURCE", "Use a public HTTPS source URL", 400);
    }
  }
  return { url, provided: provided.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "").trim() };
}

function excerpt(paragraph: string, locale: string): string {
  if (paragraph.length <= 460) return paragraph;
  const sentences = new Intl.Segmenter(locale, { granularity: "sentence" }).segment(paragraph);
  let answer = "";
  for (const { segment } of sentences) {
    if (answer.length + segment.length > 460) break;
    answer += segment;
  }
  return answer.trim() || paragraph.slice(0, 450).replace(/\s+\S*$/u, "…");
}

function arrangeSourceText(texts: string[], locale: string) {
  const sections: Array<{ heading: string; body: string }> = [];
  const questions: Array<{ question: string; answer: string }> = [];
  const seen = new Set<string>();
  for (const text of texts) {
    let heading = "";
    let question = "";
    for (const raw of text.split(/\r?\n/u)) {
      const line = raw.replace(/\s+/gu, " ").trim();
      const label = line.replace(/^#+\s*/u, "");
      if (label.length < 180 && /[?？؟]$/u.test(label)) {
        question = label.replace(/^(?:Q|S)\s*:\s*/iu, "");
        continue;
      }
      if (line.startsWith("#")) {
        heading = label.slice(0, 180);
        question = "";
        continue;
      }
      const body = line.replace(/^(?:[-*•]\s+|(?:A|C)\s*:\s*)/iu, "");
      if (body.length < 36 || /^(?:https?:\/\/|©)/iu.test(body) || seen.has(body)) continue;
      seen.add(body);
      if (question && questions.length < 6) {
        questions.push({ question, answer: body.slice(0, 1_800) });
      } else if (sections.length < 8) {
        sections.push({ heading, body: body.slice(0, 1_800) });
      }
      heading = "";
      question = "";
      if (sections.length >= 8 && questions.length >= 6) break;
    }
  }
  const answer = excerpt(questions[0]?.answer ?? sections[0]?.body ?? "", locale);
  // A complete answer already visible in the summary needs no duplicate paragraph.
  if (sections[0]?.body === answer) sections.shift();
  return { answer, sections, questions };
}

export async function buildWebsiteSourceDraft(input: {
  request: Record<string, unknown>;
  title: string;
  locale: string;
  template: NonNullable<ReturnType<typeof findWebsiteSourceTemplate>>;
  country: string;
  city: string;
}) {
  const { request, title, locale, template, country, city } = input;
  const { url, provided } = sourceInput(request);
  let source: BlogAiSource | undefined;
  if (url) {
    try {
      source = await readBlogAiSource(url, { preserveSectionHeadings: true });
      if (!websiteSourceUrl(source.url) || !source.text.trim()) throw new Error("unavailable source");
    } catch {
      throw new WebsiteSourceDraftError("PAGE_SOURCE_UNAVAILABLE", "The source could not be read. Paste its text or use another public HTTPS URL.", 422);
    }
  }

  const [answerTitle, sourcesTitle, accessedLabel, questionsTitle, catalogueTitle] = COPY[locale] ?? COPY.en;
  const arranged = arrangeSourceText([provided, source?.text ?? ""], locale);
  if ((url || provided) && !arranged.answer) {
    throw new WebsiteSourceDraftError("PAGE_SOURCE_INSUFFICIENT", "The source needs a meaningful paragraph to prepare a draft.", 422);
  }
  const sources = source ? [{
    url: websiteSourceUrl(source.url)!, title: source.title || new URL(source.url).hostname,
    accessedOn: source.retrievedAt?.slice(0, 10) ?? "",
  }] : [];
  const blocks: Array<{ blockType: string; content: Record<string, unknown>; settings: Record<string, unknown>; sortOrder: number; isVisible: boolean }> = [];
  const add = (blockType: string, content: Record<string, unknown>) => {
    blocks.push({ blockType, content, settings: {}, sortOrder: blocks.length, isVisible: true });
  };
  add("hero", { title, variant: "source-page" });
  add(WEBSITE_SOURCE_BLOCK, {
    title: answerTitle, answer: arranged.answer, sourcesTitle, accessedLabel, sources, sections: arranged.sections,
  });
  if ("catalogue" in template) {
    add("catalog_grid", { title: catalogueTitle, source: template.catalogue, limit: 6, country, city });
  }
  if (arranged.questions.length) {
    add("faq", { title: questionsTitle, source: "manual", items: arranged.questions });
  }
  return { blocks, seo: buildWebsiteSeoDraft({ title, locale, blocks }) };
}
