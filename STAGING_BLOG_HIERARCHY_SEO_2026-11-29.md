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
