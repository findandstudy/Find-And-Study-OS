import assert from "node:assert/strict";
import test from "node:test";
import { blogPublicationDate } from "../src/lib/blogPublicationDate";
import { selectContentLinks, contentNetworkTitles, type ContentNode } from '@workspace/api-zod';
import { readLocalizedBlogEditorial } from '@workspace/api-zod';
import { bindBlogInternalLinks, blogLinkedReferences, blogLinkBindings, resolveBlogBodyLinks, blogSourceText, BLOG_AI_LIMITS } from '../src/lib/blogAiDraft';
import { blogGuideVisual } from '../src/lib/blogGuideVisual';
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
    editorial: { authorType:"Person", focusKeyword: "TEST keyword", articleType: "BlogPosting", sourceUrls: ["https://example.test/evidence"] },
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

const network:ContentNode[]=[
  {kind:'destination',id:1,title:'Turkey',canonicalPath:'/en/countries/turkey',locale:'en',country:'Turkey'},
  {kind:'city',id:2,title:'Istanbul',canonicalPath:'/en/cities/istanbul-2',locale:'en',country:'Turkey',city:'Istanbul'},
  {kind:'university',id:3,title:'TEST University',canonicalPath:'/en/universities/test-university-3',locale:'en',country:'Turkey',city:'Istanbul',universityId:3},
  {kind:'program',id:4,title:'TEST Medicine',canonicalPath:'/en/programs/test-medicine-4',locale:'en',country:'Turkey',city:'Istanbul',universityId:3},
  {kind:'article',id:5,title:'Preparing for TEST Medicine',canonicalPath:'/en/guides/test-medicine-5',locale:'en',references:[{kind:'destination',id:1},{kind:'city',id:2},{kind:'university',id:3},{kind:'program',id:4}]},
];
test('content links work across all five types and reverse explicit article relationships',()=>{
  assert.equal(selectContentLinks(network[4]!,network).length,4);
  for(const node of network.slice(0,4))assert.ok(selectContentLinks(node,network).some(link=>link.id===5&&link.kind==='article'));
  assert.ok(selectContentLinks(network[2]!,network).some(link=>link.kind==='program'));
  const programmeGuide={...network[4]!,references:[{kind:'program' as const,id:4}]};
  const graph=[...network.slice(0,4),programmeGuide];
  for(const node of graph.slice(0,4))assert.ok(selectContentLinks(node,graph).some(link=>link.kind==='article'));
  assert.equal(selectContentLinks(programmeGuide,graph).length,4);
});
test('content links reject unrelated, other-language, unsafe, self and excluded targets',()=>{
  const source:ContentNode={kind:'article',id:9,title:'How to build a document tracker',canonicalPath:'/en/guides/document-tracker-9',locale:'en'};
  assert.deepEqual(selectContentLinks(source,network),[]);
  assert.deepEqual(selectContentLinks(network[4]!,[{...network[0]!,locale:'tr'},{...network[1]!,canonicalPath:'https://evil.invalid'},network[4]!]),[]);
  assert.ok(!selectContentLinks({...network[4]!,excluded:[{kind:'program',id:4}]},network).some(link=>link.kind==='program'));
  assert.deepEqual(selectContentLinks({...source,automatic:false},network),[]);
});
test('content links stay bounded, unique and localized in all supported interface languages',()=>{
  const selected=selectContentLinks(network[4]!,[...network,...network],2);
  assert.equal(selected.length,2);assert.equal(new Set(selected.map(link=>link.canonicalPath)).size,2);
  assert.equal(Object.keys(contentNetworkTitles).length,23);
  assert.ok(Object.values(contentNetworkTitles).every(label=>label.trim().length>0));
});
test('AI internal anchors resolve only to approved published candidates without losing the copy',()=>{
  const html=bindBlogInternalLinks('<p><a href="/en/countries/invented">Keep this text</a><a href="/en/countries/turkey">Turkey</a><a href="https://www.ucas.com/international">UCAS</a></p>',['/en/countries/turkey']);
  assert.ok(!html.includes('href="/en/countries/invented"'));assert.ok(html.includes('Keep this text'));assert.ok(html.includes('href="/en/countries/turkey"'));assert.ok(html.includes('https://www.ucas.com/international'));
  assert.deepEqual(blogLinkedReferences(html,network),[{kind:'destination',id:1}]);
});
test('article schema identifies editorial teams honestly and provides a real visual',async()=>{
  const data=blogArticleStructuredData({siteUrl:'https://example.test',canonicalPath:'/en/guides/test-1',locale:'en',title:'TEST Guide',description:'TEST',authorName:'TEST Admin',imageUrl:'/api/public/web/guides/test-1/visual.png',editorial:{authorType:'Organization',authorName:'Find And Study'}});
  assert.equal(data['@graph'][0]?.author?.['@type'],'Organization');
  const png=await blogGuideVisual('TEST guide <script>','<h2>Compare documents</h2><h2>Record questions</h2><h2>Plan next steps</h2>');
  assert.equal(png.subarray(1,4).toString(),'PNG');assert.ok(png.length>1000);
});
test('body links follow stable identities after slug changes and disappear on withdrawal',()=>{
  const body='<p><a href="/en/countries/turkey">Turkey</a><a href="/en/programs/old-program-4">Programme</a><a href="https://www.ucas.com/international">UCAS</a></p>';
  const bindings=blogLinkBindings(body,network);
  const changed=network.map(node=>node.kind==='destination'?{...node,canonicalPath:'/en/countries/turkiye'}:node);
  const html=resolveBlogBodyLinks(body,bindings,changed,'en');
  assert.ok(html.includes('href="/en/countries/turkiye"'));assert.ok(html.includes('href="/en/programs/test-medicine-4"'));
  const withdrawn=resolveBlogBodyLinks(body,bindings,[],'en');
  assert.ok(!withdrawn.includes('href="/en/'));assert.ok(withdrawn.includes('Programme'));assert.ok(withdrawn.includes('https://www.ucas.com/international'));
  const translated=resolveBlogBodyLinks(body,bindings,network.map(node=>({...node,locale:'tr',canonicalPath:node.canonicalPath.replace('/en/','/tr/')})),'tr');
  assert.ok(translated.includes('href="/tr/countries/turkey"'));assert.ok(!translated.includes('href="/en/'));
});
test('translations inherit reference identities without copying English FAQ or review claims',()=>{
  const value=readLocalizedBlogEditorial({relatedEntities:[{kind:'program',id:4}],faq:[{question:'English?',answer:'English answer'}],reviewerName:'TEST Reviewer'},{shortAnswer:'Türkçe özet'});
  assert.deepEqual(value.relatedEntities,[{kind:'program',id:4}]);assert.equal(value.shortAnswer,'Türkçe özet');assert.equal(value.faq,undefined);assert.equal(value.reviewerName,undefined);
});
test('source extraction prioritizes main evidence and preserves hard fetch/text ceilings',()=>{
  const text=blogSourceText('<nav>Unrelated marketing</nav><main><nav>Other courses</nav><h1>Application documents</h1><p>Provide a transcript.</p><footer>Unrelated footer</footer></main>');
  assert.match(text,/Provide a transcript/);assert.doesNotMatch(text,/Other courses|Unrelated/);
  assert.ok(blogSourceText('<main>'+ 'word '.repeat(20000)+'</main>').length<=32000);
  assert.equal(BLOG_AI_LIMITS.maxSources,4);assert.equal(BLOG_AI_LIMITS.maxSourceBytes,1048576);
});
