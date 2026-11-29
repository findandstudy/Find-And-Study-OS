# Blog category hierarchy and editorial SEO — 29 November 2026

## Delivered scope
- Nested blog categories, parent selector and full category paths in article assignment and category lists.
- Database/API guards reject self/ancestor cycles, nonexistent parents and deletion of categories containing children or posts. Transaction advisory lock serializes hierarchy writes.
- Public category filters resolve actual stored categories and descendants before fetching published posts.
- Article editor extends existing meta/canonical/robots/social/search-preview controls with focus/related keywords, concise answer, image alt, Article/BlogPosting choice, visible FAQs, HTTPS citations, reviewer and review date. JSON-LD preview uses the same builder as public output.
- Hierarchical breadcrumb and Article/WebPage JSON-LD use visible article fields, author and dates. No invented reviews/ratings or automatic FAQPage eligibility claims.
- AI writing prompt and parser support editorial fields; editing preserves existing AI sources and SEO data. Translated articles keep independent editorial fields.
- All 23 locale dictionaries contain the new UI labels.

## Source and staging
Feature source branch: codex/staging-blog-hierarchy-seo-20261129
Feature commit: d2a5330713d641a53da419b4957b6590e0991c52
Staging integration commit: c91f456253138fa27608e1082117144cbb0066de
Staging base: c9f7dc53cb3ea5c512f59dc23b5f037d4f7151e1
Release: staging-20261129T051230Z-c91f45625313
Image: findandstudy-staging-app:blog-hierarchy-c91f4562
Staging-specific Blog and GuideDetail design differences were preserved during integration. The public source feature branch and staging integration commit therefore differ.

## Validation
- API and frontend TypeScript checks PASS.
- i18n key/placeholder parity across 23 locales PASS.
- Four hierarchy/editorial/structured-data/server-HTML tests PASS.
- Disposable PostgreSQL 16 migration/parent-preservation/self-cycle/ancestor-cycle/invalid-parent/child-delete/post-delete/concurrent-cycle fixture PASS. Fixture container removed.
- Existing frontend build suite 190/190 PASS; full API/frontend builds and public bundle budget PASS.
- New staging checksum backup created before migration. Exact-source least-privilege staging runner applied additive migration0150; ledger151/151, parent column present.
- Guarded deployment PASS; public health200 dbConnected true with exact release, non-root10042:10042 and read-only root filesystem preserved. Staging-only delivery safety settings unchanged.
- Public category endpoint200; anonymous admin category endpoint401. Public Blog page loads in the browser.

## Initial UI acceptance limitation (superseded below)
Admin sessions in both browsers had expired. No authenticated category-create/article-save/reopen UI test was completed on staging. Login required to finish that acceptance. No test article was published and no existing article/category content was modified for verification.
No Google Rich Results external live validation or ranking/AI-citation promise is made. FAQ content is visible reader content; schema is not fabricated to claim eligibility.
Production Apply, real messages, signatures and real AI-generation jobs were not touched.

Management URL: https://staging.findandstudy.com/admin/website/blog
Public URL: https://staging.findandstudy.com/en/blog
Deployment records: /tmp/staging-blog-d2a53307 on the staging host.

## Authenticated UI acceptance completed
User signed in and authorized continuation. All changes below used the browser UI on staging.
- Created TEST Blog UI parent and TEST Applications child. Category paths appeared correctly in listing and article selection. Editing the parent offered neither itself nor its descendant as a parent.
- Updated child description; reopening preserved the parent relationship.
- Created a single synthetic draft with body, excerpt, child category, focus/related keywords, concise answer, image alt, BlogPosting type, reviewer/date, FAQs, HTTPS sources, meta and social fields. Search indexing is off.
- Incomplete FAQ save was rejected without creating a duplicate post. Completed FAQ allowed creation. Updated summary saved. Full reload/reopen preserved the entered fields and draft state.
- Live article, search/social and JSON-LD previews were checked visually. Review date2026-11-29 persisted after normal keyboard interaction.
- Found an actual multiline-source UX defect: Enter immediately removed the trailing newline. Fixed by retaining raw editor text separately from trimmed nonempty persisted URLs. Local TypeScript and staging frontend build/190-test suite/bundle checks PASS.
- Fix feature commit4667c6f2; staging integration2b7e81159b5759a770b9d6cd30b6c26ca1265fdc; release staging-20261129T053414Z-2b7e81159b57; image findandstudy-staging-app:blog-source-2b7e8115. No additional migration.
- Retested Enter followed by typing a second source character by character; both URLs persisted through save, full reload and reopen. Existing keyword, summary, date and FAQ remained intact.
- Exact release health200/dbConnected true and deployment gates PASS.
Two TEST categories and one TEST draft remain for review. No test blog article was published; no AI API generation or real messaging was invoked. Mobile viewport and external Google Rich Results were not tested in this acceptance.

## Real system AI generation UI test — 29 November 2026
User explicitly authorized generating one blog through the staging UI and checking automatic field population. Used Create with AI, English, standard depth, the public https://www.ucas.com/international URL plus general planning notes. Editorial direction named the existing child TEST Applications under TEST Blog UI. No generated fields were manually populated after creation.

Created draft ID2, slug how-to-organise-university-application-documents, title How to Organise Your University Application Documents: A Practical Checklist. The UI reported OpenAI and one web source used. Full page reload and reopening confirmed persistence.

Observed PASS:
- AI assigned the intended child category; editor and JSON-LD breadcrumb contain parent and child.
- Article HTML, excerpt, slug, author assignment, read time generated.
- Focus keyword university application documents, five comma-separated related keywords, concise answer and four question-answer pairs generated.
- Meta title56 characters and description152 characters; OG/Twitter title and description generated and visible in search/social previews.
- Article/WebPage/BreadcrumbList preview generated with saved ID2 canonical path.
- Reviewer/date remained empty as explicitly requested because no human review occurred.
- Cover/social images and image alt remained empty; no image was generated or supplied in this flow. This test does not prove image generation.

Observed defects/limitations (not repaired or masked during this test):
1. AI creation form has no explicit category/subcategory picker. Targeting the existing child worked via editorial direction, but this is not a deterministic user selection control.
2. AI source record and article body reference the successfully read UCAS URL, while the new Source URLs field stays empty after reload. Article JSON-LD citation is consequently absent. Sources are not lost from the source record/body, but the new editorial-source projection is not fully connected.

Draft remains unpublished. No manual source patch, regeneration, code deployment, production action or external student/agent message was performed in this test. Previous UI-save acceptance remains valid; this separate live-provider generation test identified the two remaining integration gaps.

## AI category picker and source mapping closure
User requested fixing both remaining live-generation gaps and staging UI reacceptance.
Feature commit5fc37a81; staging integrationde75d272e9ce0e490aaa7613920a947996d3d477.
Release staging-20261129T061250Z-de75d272e9ce; image findandstudy-staging-app:blog-ai-de75d272.

Changes:
- AI form now has a labelled Category control with Auto plus full stored parent/child paths. Explicit selection is sent as a validated numeric category ID and takes precedence over model category output. Omitted/null preserves existing automatic selection.
- Invalid/missing selected categories are rejected. Before inserting the draft, the category is rechecked under the same hierarchy advisory lock to avoid a concurrent deletion leaving an orphan assignment.
- Editorial sourceUrls are populated server-side from successfully read sources, deduplicated independently of model-produced links. Source records and article body are retained. No old article backfill was performed.
- Existing translated Category/Auto labels were reused. API/UI TypeScript,23-locale key/placeholder checks,4 blog tests,full API/UI builds,190 existing frontend tests and bundle budget PASS. No migration.

UI test:
- Created English article How to Build a University Application Timeline and Document Tracker through Create with AI.
- Chose TEST Blog UI / TEST Applications from the new dropdown BEFORE generation. Editorial direction did not name or request a category.
- Supplied https://www.ucas.com/international plus general planning notes. UI source record confirmed one successfully read web source.
- System generated draftID3,slug university-application-timeline-document-tracker,with selected child,body/excerpt,focus/related keywords,summary,3FAQs,meta title52/meta description159,OG/Twitter text.
- New Source URLs field contained the UCAS URL automatically; no manual source entry or correction after generation.
- JSON-LD Article citation contained the same URL and BreadcrumbList contained Blog → TEST Blog UI → TEST Applications → article.
- Cancel/reload/reopen confirmed the saved category trail, source URL, citation,keyword and summary persisted. Draft remained unpublished.
- Exact-release health200,dbConnected true,guarded deployment PASS; existing staging integration/notification safety settings unchanged.
Both previously reported gaps are closed for new AI generation. Existing draftID2 was preserved unchanged. No production Apply, real messages or signed records were touched.

## Published frontend acceptance — 29 November 2026
User authorized publishing the latest AI draft and checking public hierarchy,SEO and editorial fields. Published ID3 through the admin Publish button; admin row shows Published and an Open public article link.
Public URL: https://staging.findandstudy.com/en/guides/university-application-timeline-document-tracker-3

Verified through public browser UI/DOM:
- Page opens with one H1 and no horizontal overflow at the default desktop viewport.
- Breadcrumb Home → The Blog → TEST Blog UI → TEST Applications → article; parent and child links open their actual category filters. Both return the published child article. Other two test posts remain drafts.
- Summary,author/date,read time,body HTML/table/lists,FAQ disclosures and source URL are visible;FAQ disclosure opens its saved answer.
- Title/description,OG/Twitter fields,canonical and single Article/WebPage/BreadcrumbList JSON-LD graph are present. Keywords,category ancestry,citation,published/modified dates match the saved article. No duplicated schema graph observed.
- Robots noindex,follow remains in place on staging. No indexability changes or external Google rich-result validation performed.
- Cover absent as expected because generation supplied no cover;global OG image fallback used.

Remaining presentation/content issues found (not changed in this publication-only check):
1. Same3FAQs occur in generated body and dedicated FAQ disclosures. First question appears twice in h3/summary DOM.
2. Generated References plus dedicated source output repeat the same reference;3 main UCAS anchors total including inline contextual link.
3. Generated body still starts with Draft planning guide after publication.
4. Blog listing shows5min read while article detail shows6min read.
Published article left open for user review. No new code/runtime deployment,production change or other article publication was performed in this step.

## Permanent presentation fixes — 29 November 2026
Supersedes the four remaining issues above. Feature commits c1c7b85d and f491d6c7 pushed to codex/staging-blog-hierarchy-seo-20261129. Exact staging integration aa018b1b942f441587bf0b1d7183c49c881bdb06; release staging-20261129T063251Z-aa018b1b942f, guarded deployment exit0, HTTP200/dbConnected true. Existing staging design preserved during integration.

- AI prompt puts FAQ only in editorial.faq and references only in source fields; permits contextual inline links and prohibits workflow/draft labels in all output languages.
- Shared blogPresentation used by server HTML, client detail, listing and read model suppresses duplicate FAQ/reference output, removes exact leading standalone workflow labels and computes one reading time. Original editorial citations remain available to JSON-LD. Distinct questions and contextual source links remain.
- Existing ID3 body workflow paragraph and OG draft wording corrected through admin UI. Initial save exposed publishedAt JSON string reaching Drizzle Date serialization (500 t.toISOString). Added publication-date boundary conversion and invalid-date400 validation for blog POST/PUT. UI subsequently returned Post updated; article remained published.
- Tests:7 focused blog/date tests, API/UI TypeScript, API/UI production build,190 frontend build tests,23-locale key/placeholder parity and bundle budget PASS. No UI strings introduced.
- Final refreshed browser UI/DOM: first FAQ question appears once, UCAS anchors2 (contextual link plus single References item), no Draft planning guide, listing/detail both7min read, singleH1, no horizontal overflow. OG description persisted without draft wording; JSON-LD citation retained. Staging noindex,follow preserved. FAQ/source section screenshots inspected.
- No additional live AI generation in this repair turn; future behavior covered by prompt/parser/shared-render changes and regression checks. No migration, production Apply, real communications or other article publication. ID1/ID2 unchanged drafts.

Matching uses normalized question/answer containment and exact source URL comparison; it is not a semantic similarity detector. No external Google rich-result/indexing validation claimed.

## Fresh AI generation and publication acceptance — 29 November 2026
User explicitly requested a new AI article with a child category and publication. Entire workflow used staging admin/public UI; no direct API writes or manual article-body edits.

- Create with AI: topic How to Compare University Entry Requirements Without Missing Important Details; English, Helpful, Standard depth; selected TEST Blog UI / TEST Applications. UCAS https://www.ucas.com/international and general comparison-scope notes supplied. Additional editorial direction left empty; no per-run workaround for the four regressions.
- AI created ID4, slug how-to-compare-university-entry-requirements. Source URL, focus/related keywords, summary, two FAQs, SEO and social fields filled automatically. Raw body has no FAQ/References section or draft production label. Source notes contained no personal data.
- Published using row Publish; admin status Published and Status updated toast. URL https://staging.findandstudy.com/en/guides/how-to-compare-university-entry-requirements-4
- Public UI: both FAQ questions appear once; first disclosure clicked and answer visible. Source list appears once; one contextual UCAS link plus one dedicated reference (2 anchors total, intended). No draft label in body or description/OG/Twitter descriptions. Listing card and article both7min read. No edits were needed to obtain this result.
- Breadcrumb Home → The Blog → TEST Blog UI → TEST Applications; singleH1, no horizontal overflow, metadata description and JSON-LD source citation present. Screenshots of hero/readtime and FAQ/source inspected. New article left open.
- Four regressions did not recur in this fresh English generation. No code/runtime redeploy, other-language generation, production change or message sending in this acceptance turn. Previously published ID3 preserved; ID1/2 remain drafts.
