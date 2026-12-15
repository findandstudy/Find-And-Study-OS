import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseWebsitePageDraft, parseWebsiteCatalogPreview, prepareWebsitePageDraft } from "../src/lib/websitePageAuthoring";
import { inspectWebsitePageBlockLinks, inspectWebsitePageMetadata, inspectWebsitePageTranslations } from "../src/lib/websitePagePublicationPreflight";
import { __setSafeOutboundRequestOverrideForTests } from "../src/lib/safeOutboundRequest";
import { WEBSITE_SOURCE_TEMPLATES, renderWebsiteSourceContent, websiteSourceSchema } from "@workspace/api-zod/website-source-page";

const base = { title: "Study in Türkiye", slug: "study-in-turkiye", locale: "tr" };

test("publication identifies facts awaiting verification in content, metadata and translations", () => {
  const proof = inspectWebsitePageBlockLinks([
    { content: { answer: "Confirm {{VERIFY: date}} with the institution." } },
    { content: { html: "<p>&#123;&#123;verify&#125;&#125;</p>" } },
    { content: { title: "{{page.title}} and the verification process" } },
  ]);
  assert.deepEqual(proof.blockers.map(issue => issue.code), ["NEEDS_DATA", "NEEDS_DATA"]);
  assert.equal(inspectWebsitePageMetadata({ metaDescription: "{{VERIFY: amount}}" })[0]?.code, "NEEDS_DATA");
  const translation = inspectWebsitePageTranslations([], { tr: {
    fields: { metaTitle: "{{VERIFY: resmî ad}}" }, blocks: [{ content: { description: "{{VERIFY}}" } }],
  } });
  assert.deepEqual(translation.blockers.map(issue => issue.code), ["NEEDS_DATA", "NEEDS_DATA"]);
  assert.match(translation.blockers[0].message, /^translations\.tr\.fields\.metaTitle/);
});

test("all source templates remain ordinary drafts and catalogue templates reference live data", async () => {
  for (const template of WEBSITE_SOURCE_TEMPLATES) {
    const draft = await prepareWebsitePageDraft({
      ...base, starter: template.id, country: "Turkey",
      sourceText: "## Başvuru takvimi\nÜniversitenin yayımladığı takvimi kontrol ederek güncel başvuru dönemini seçin.\nAdayların program sayfasında belirtilen belgeleri başvuruya eklemesi gerekir.",
    });
    assert.equal(draft.page.template, template.id);
    assert.equal(draft.page.status, "draft");
    assert.equal(draft.page.robotsIndex, false);
    const grid = draft.blocks.find(block => block.blockType === "catalog_grid");
    if ("catalogue" in template) {
      assert.deepEqual(grid?.content, { title: "Kataloğu inceleyin", source: template.catalogue, limit: 6, country: "Turkey", city: "" });
    } else {
      assert.equal(grid, undefined);
    }
    assert.match(renderWebsiteSourceContent(draft.blocks[1].content), /Kısa yanıt/);
    assert.match(draft.page.metaDescription!, /başvuru dönemini seçin/);
    assert.doesNotMatch(renderWebsiteSourceContent(draft.blocks[1].content), /Erişim tarihi/);
  }
});

test("a fetched source yields linked evidence, a direct answer and an editable FAQ", async () => {
  const url = "https://school.example/admission";
  __setSafeOutboundRequestOverrideForTests(async (requested, policy) => {
    assert.equal(requested, url);
    assert.deepEqual(policy.allowedProtocols, ["https:"]);
    assert.deepEqual(policy.allowedPorts, [443]);
    return {
      ok: true, status: 200, headers: { "content-type": "text/html" }, url,
      body: Buffer.from("<title>Example University · Admission</title><main><nav>Unrelated menu</nav>"
        + "<h2>How do students apply?</h2><p>Applicants send their completed form and a current transcript to the admissions office.</p>"
        + "<h2>Application calendar</h2><p>The admissions office confirms document requirements for each intake before the application opens.</p></main>"),
    };
  });
  try {
    const draft = await prepareWebsitePageDraft({ ...base, locale: "en", starter: "source-guide", sourceUrl: url });
    const evidence = draft.blocks.find(block => block.blockType === "source_article")!;
    const markup = renderWebsiteSourceContent(evidence.content);
    assert.match(markup, /current transcript/);
    assert.match(markup, /<h[2-6]>Application calendar<\/h[2-6]>/);
    assert.match(markup, /href="https:\/\/school\.example\/admission"/);
    assert.match(markup, /<time datetime="\d{4}-\d{2}-\d{2}">/);
    assert.doesNotMatch(markup, /Unrelated menu/);
    const faq = draft.blocks.find(block => block.blockType === "faq")!;
    assert.equal((faq.content.items as { question: string }[])[0].question, "How do students apply?");
    const schema = websiteSourceSchema({
      template: draft.page.template, title: draft.page.title, locale: "en", description: draft.page.metaDescription!,
      canonicalUrl: "https://staging.findandstudy.com/en/study-in-turkiye",
      publisher: { name: "Find & Study", url: "https://staging.findandstudy.com" }, blocks: draft.blocks,
    });
    assert.equal(schema?.mainEntity?.["@type"], "Article");
    assert.deepEqual(schema?.citation, [url]);
    assert.ok(!Object.hasOwn(schema!.mainEntity!, "datePublished"));
  } finally {
    __setSafeOutboundRequestOverrideForTests(null);
  }
});

test("bad or insufficient source material fails without a draft and unsafe citation data is excluded", async () => {
  await assert.rejects(prepareWebsitePageDraft({ ...base, starter: "source-service", sourceUrl: "http://school.example/info" }), { code: "INVALID_PAGE_SOURCE" });
  await assert.rejects(prepareWebsitePageDraft({ ...base, starter: "source-guide", sourceText: "Tiny note." }), { code: "PAGE_SOURCE_INSUFFICIENT" });
  await assert.rejects(prepareWebsitePageDraft({ ...base, starter: "source-guide", status: "published" }), /Unsupported page field/);
  assert.equal(renderWebsiteSourceContent({ sources: [{ title: "Invalid", url: "mailto:hello@example.test" }] }), "");
  assert.match(renderWebsiteSourceContent({ answer: "A < B" }), /A &lt; B/);
});
test("new pages always start draft and noindex, with no fabricated catalogue facts or SEO copy", () => {
  const result = parseWebsitePageDraft({ ...base, starter: "programs", country: "Turkey" });
  assert.equal(result.page.status, "draft");
  assert.equal(result.page.robotsIndex, false);
  assert.equal(result.page.metaTitle, undefined);
  assert.equal(result.page.metaDescription, undefined);
  assert.equal(result.page.ogTitle, undefined);
  assert.equal(result.blocks[0].blockType, "hero");
  assert.deepEqual(result.blocks[1].content, { title: base.title, source: "programs", limit: 6, country: "Turkey", city: "" });
  assert.equal(parseWebsitePageDraft(base).blocks.length, 0);
});
test("draft creation cannot inject publication, actors, IDs, facts or blocks", () => {
  for (const key of ["id", "createdBy", "status", "publishedAt", "robotsIndex", "template", "blocks", "items", "tuition", "translationsJson"]) {
    assert.throws(() => parseWebsitePageDraft({ ...base, [key]: "injected" }));
  }
});
test("draft addresses reject reserved routes, locale prefixes and invalid paths", () => {
  for (const slug of ["admin", "programs", "tr", "api", "about", "", "../hello", "hello/world", "Mixed-Case", "x".repeat(151)]) {
    assert.throws(() => parseWebsitePageDraft({ ...base, slug }));
  }
});
test("all four catalogue starters reference the existing catalogue", () => {
  for (const starter of ["programs", "universities", "destinations", "cities"]) {
    assert.equal(parseWebsitePageDraft({ ...base, starter }).blocks[1].content.source, starter);
  }
  assert.throws(() => parseWebsitePageDraft({ ...base, starter: "sql" }));
});
test("preview accepts only bounded known sources, filters and the supported locales", () => {
  const result = parseWebsiteCatalogPreview({ source: "programs", country: " Türkiye ", locale: "ar", limit: "12" });
  assert.equal(result.config.country, "Türkiye");
  assert.equal(result.locale, "ar");
  assert.equal(parseWebsiteCatalogPreview({ source: "programs", limit: "66" }).config.limit, 12);
  for (const bad of [{ source: "users" }, { source: ["programs"] }, { countryId: "NaN" }, { limit: "0" }, { limit: "NaN" }, { limit: "1.5" }, { locale: "xx" }, { country: "x".repeat(121) }, { city: {} }]) {
    assert.throws(() => parseWebsiteCatalogPreview({ source: "programs", ...bad }));
  }
});
test("preview keeps legacy strings and validates stable catalogue IDs independently", () => {
  const { config } = parseWebsiteCatalogPreview({ source: "programs", country: "TR", city: "London", countryId: "1", cityId: "2", universityId: "3", degree: "Bachelor", language: "English", limit: "66" });
  assert.equal(config.countryId, 1);
  assert.equal(config.cityId, 2);
  assert.equal(config.universityId, 3);
  assert.equal(config.country, "TR");
  assert.equal(config.city, "London");
  assert.equal(config.limit, 12);
  for (const countryId of ["-1", "1.2", ["1"], {}, "1000000000"]) assert.throws(() => parseWebsiteCatalogPreview({ source: "cities", countryId }));
});
test("publication inspection blocks unsafe links and reports media accessibility", () => {
  const result = inspectWebsitePageBlockLinks([{ content: { ctaUrl: "javascript:alert(1)", cards: [{ imageUrl: "http://example.com/logo.png", name: "" }, { photo: "/safe.jpg", name: "Advisor" }] } }]);
  assert.deepEqual(result.blockers.map(issue => issue.code), ["UNSAFE_OR_INVALID_URL"]);
  assert.ok(result.warnings.some(issue => issue.code === "INSECURE_HTTP_URL"));
  assert.ok(result.warnings.some(issue => issue.code === "MEDIA_LABEL_MISSING"));
  const safe = inspectWebsitePageBlockLinks([{ content: { href: "/contact", imageUrl: "https://example.com/logo.png", alt: "Example" } }]);
  assert.equal(safe.blockers.length, 0);
  assert.equal(safe.warnings.length, 0);
});
test("translations cannot override canonical catalogue facts and use the same media checks", () => {
  const source = [{ blockType: "catalog", content: { source: "programs", universityId: 7, title: "Programs" } }];
  const changedFact = inspectWebsitePageTranslations(source, { tr: { blocks: [{ blockType: "catalog", content: { source: "programs", universityId: 8, title: "Programlar" } }] } });
  assert.deepEqual(changedFact.blockers.map(issue => issue.code), ["TRANSLATION_FACTUAL_OVERRIDE"]);
  const safeTranslation = inspectWebsitePageTranslations(source, { tr: { blocks: [{ blockType: "catalog", content: { source: "programs", universityId: 7, title: "Programlar", imageUrl: "https://example.com/program.jpg", alt: "Program" } }] } });
  assert.equal(safeTranslation.blockers.length, 0);
  assert.equal(safeTranslation.warnings.length, 0);
});
test("authoring wiring preserves admin authorization, public read projection and atomic draft writes", () => {
  const routes = readFileSync(new URL("../src/routes/website.ts", import.meta.url), "utf8");
  assert.match(routes, /router.get\("\/website\/catalog-preview", crmAction\("catalog\.view"\), \.\.\.adminOnly/);
  assert.match(routes, /Cache-Control", "private, no-store/);
  assert.match(routes, /readPublicCatalogBlockItems\(preview.config, preview.locale\)/);
  assert.match(routes, /db.transaction\(async tx/);
  assert.match(routes, /status\(409\)/);
  assert.match(routes, /router.post\("\/website\/pages\/drafts", crmAction\("catalog\.edit"\), \.\.\.adminOnly, createPageDraft\)/);
  assert.match(routes, /typeof expectedUpdatedAt !== "string"/);
  assert.match(routes, /\.for\("update"\)/);
  assert.match(routes, /current\.updatedAt\.toISOString\(\) !== expectedUpdatedAt/);
  assert.match(routes, /PAGE_REVISION_CONFLICT/);
  assert.match(routes, /\/website\/pages\/:id\/request-review/);
  assert.match(routes, /status: "in_review"/);
  assert.match(routes, /current\.status !== "in_review"/);
  assert.match(routes, /current\.updatedBy === req\.user\?\.id/);
  assert.match(routes, /approval: \{ digest, authorId: current\.updatedBy, reviewerId: req\.user\?\.id, mode: current\.updatedBy === req\.user\?\.id \? "STAGING_EXPLICIT_SINGLE_ADMIN" : "DUAL_REVIEW", preflight: preflight\.publication \}/);
  assert.match(routes, /\/website\/pages\/:id\/publication-preflight/);
  assert.match(routes, /VISIBLE_CONTENT_REQUIRED/);
  assert.match(routes, /PUBLICATION_PREFLIGHT_FAILED/);
  assert.match(routes, /buildPagePublicationPreflight\(current, blocks\)/);
  assert.match(routes, /invalidationScopes: \["public-page-render", "public-web-discovery"\]/);
  assert.match(routes, /sitemapEligible: page\.robotsIndex/);
  assert.match(routes, /preflight\.digest !== preflightDigest/);
  assert.match(routes, /PREFLIGHT_DIGEST_CONFLICT/);
  assert.match(routes, /expiresAt: new Date\(checkedAt\.getTime\(\) \+ 10 \* 60 \* 1000\)/);
  assert.match(routes, /\/website\/pages\/:id\/request-changes/);
  assert.match(routes, /outcome: "CHANGES_REQUESTED"/);
  assert.match(routes, /reviewedRevision: expectedUpdatedAt/);
  assert.match(routes, /CANONICAL_CONFLICT/);
  assert.match(routes, /ne\(websitePagesTable\.id, pageId\)/);
  assert.match(routes, /kind: "DRAFT_SAVED"/);
  assert.match(routes, /draftVersion/);
  assert.match(routes, /canonicalUrl: typeof metaSnap\.canonicalUrl/);
  assert.match(routes, /twitterImageUrl: typeof metaSnap\.twitterImageUrl/);
  assert.match(routes, /inspectWebsitePageTranslations\(blocks, translationsJson\)/);
  assert.match(routes, /Translated catalogue facts must match the source page/);
});
