import assert from "node:assert/strict";
import test from "node:test";
import { blogPublicationDate } from "../src/lib/blogPublicationDate";
import { blogPresentation, blogCategoryTrail, blogCategoryPath, blogEditorialSchema, readBlogEditorial, blogArticleStructuredData } from "@workspace/api-zod";
import { renderPublicCatalogHtml } from "../src/lib/publicCatalogRenderContract";

const categories = [
  { id: 1, parentId: null, name: "TEST Study", slug: "test-study" },
  { id: 2, parentId: 1, name: "TEST Applications", slug: "test-applications" },
  { id: 3, parentId: 2, name: "TEST Documents", slug: "test-documents" },
];

test("publication writes preserve JSON dates and reject invalid dates before SQL", () => {
  assert.equal(blogPublicationDate("2026-11-29T06:17:00.000Z")?.toISOString(), "2026-11-29T06:17:00.000Z");
  assert.equal(blogPublicationDate("2026-11-29T09:17:00+03:00")?.toISOString(), "2026-11-29T06:17:00.000Z");
  assert.equal(blogPublicationDate(null), null);
  assert.equal(blogPublicationDate(undefined), undefined);
  for (const value of ["", "not a date", "2026-99-99T06:17:00Z", 0, {}, "2026-11-29T06:17"]) assert.throws(() => blogPublicationDate(value));
});

test("category hierarchy is ordered, preserves flat categories and stops cycles", () => {
  assert.equal(blogCategoryPath(categories, 3), "TEST Study / TEST Applications / TEST Documents");
  assert.equal(blogCategoryPath(categories, 1), "TEST Study");
  assert.deepEqual(blogCategoryTrail(categories, null), []);
  assert.deepEqual(blogCategoryTrail([{ ...categories[0]!, parentId: 2 }, categories[1]!], 2), []);
});

test("editorial validation rejects unsafe sources and incomplete questions", () => {
  assert.equal(blogEditorialSchema.safeParse({ sourceUrls: ["javascript:alert(1)"] }).success, false);
  assert.equal(blogEditorialSchema.safeParse({ faq: [{ question: "TEST?", answer: "" }] }).success, false);
  assert.deepEqual(readBlogEditorial({ canonicalUrl: "/en/guides/test-1" }), {});
  assert.deepEqual(readBlogEditorial(null), {});
});

test("article and breadcrumb schema uses visible editorial data without fabricated ratings or FAQs", () => {
  const data = blogArticleStructuredData({
    siteUrl: "https://example.test", canonicalPath: "/en/guides/test-1", locale: "en",
    title: "TEST Guide", description: "TEST description", publishedAt: "2026-11-29T00:00:00Z",
    updatedAt: "2026-11-29T01:00:00Z", authorName: "TEST Author", imageUrl: "/test.png",
    categories: [{ name: "TEST Study", canonicalPath: "/en/blog?category=test-study" }],
    editorial: { focusKeyword: "TEST keyword", articleType: "BlogPosting", sourceUrls: ["https://example.test/evidence"] },
  });
  const json = JSON.stringify(data);
  assert.match(json, /BlogPosting/);
  assert.match(json, /BreadcrumbList/);
  assert.match(json, /TEST keyword/);
  assert.match(json, /TEST Author/);
  assert.match(json, /https:\/\/example.test\/test.png/);
  assert.doesNotMatch(json, /aggregateRating|FAQPage/);
});

test("server HTML includes the same summary, questions, sources and hierarchy as the article projection", () => {
  const html = renderPublicCatalogHtml({
    indexHtml: '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
    siteUrl: "https://example.test", nonce: "test",
    model: {
      kind: "article_detail", locale: "en", canonicalPath: "/en/guides/test-1",
      title: "TEST Guide", description: "TEST description", indexable: false, alternatePaths: {},
      social: { robotsFollow: true, ogTitle: null, ogDescription: null, ogImageUrl: null,
        twitterTitle: null, twitterDescription: null, twitterImageUrl: null },
      relatedArticles: [], article: {
        id: 1, title: "TEST Guide", body: "<p>TEST body</p>", excerpt: null,
        publishedAt: "2026-11-29T00:00:00Z", updatedAt: "2026-11-29T01:00:00Z", readTime: 1,
        categories: [{ name: "TEST Study", canonicalPath: "/en/blog?category=test-study" }],
        editorial: { shortAnswer: "TEST concise answer", faq: [{ question: "TEST question?", answer: "TEST answer" }],
          sourceUrls: ["https://example.test/evidence"] },
      },
    },
  });
  assert.match(html, /TEST concise answer/);
  assert.match(html, /TEST question/);
  assert.match(html, /https:\/\/example.test\/evidence/);
  assert.match(html, /BreadcrumbList/);
});


test("legacy FAQ and references appear once without discarding distinct questions or citations", () => {
  const editorial = {faq:[{question:"How?",answer:"Use records."},{question:"When?",answer:"Check dates."}],sourceUrls:["https://example.test/evidence"]};
  const p=blogPresentation('<section><h2>FAQ</h2><h3>How?</h3><p>Use records.</p></section><section><h2>References</h2><ul><li><a href="https://example.test/evidence">Evidence</a></li></ul></section>',editorial);
  assert.equal(p.faq.length,1);assert.equal(p.faq[0]?.question,"When?");assert.deepEqual(p.sourceUrls,[]);
  assert.equal(editorial.sourceUrls.length,1);
  assert.deepEqual(blogPresentation('<p>Read <a href="https://example.test/evidence">this source</a>.</p>',editorial).sourceUrls,editorial.sourceUrls);
});
test("workflow label cleanup preserves ordinary text and a shared deterministic read time", () => {
  assert.equal(blogPresentation('<article><p><strong>Draft planning guide</strong></p><p>Keep this article.</p></article>').body,'<article><p>Keep this article.</p></article>');
  assert.match(blogPresentation('<p>Review your draft application carefully.</p>').body,/draft application/);
  assert.equal(blogPresentation('<p>'+Array(401).fill('word').join(' ')+'</p>').readTime,3);
});
