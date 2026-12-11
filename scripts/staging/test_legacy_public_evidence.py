"""Regression cases for the generated page and its source evidence."""

from datetime import date
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from lxml import html

from legacy_public_evidence import (
    ProgrammeSources, STAGING, enrich_document, official_url, programme_params, read_reviews, tuition_text,
)
from legacy_site_theme import PAGE_BANNER, READING_BANNER, apply_reading_layout


def document(path, body):
    page = {"@type": "WebPage", "@id": STAGING + path + "#webpage", "dateModified": "2026-12-01"}
    graph = json.dumps({"@context": "https://schema.org", "@graph": [page]})
    return html.document_fromstring(
        f'<html><head><link rel="canonical" href="{STAGING}{path}"><meta name="robots" content="noindex">'
        f'<script type="application/ld+json" data-public-json-ld="staging-import">{graph}</script>'
        f'</head><body><main><h1>Test</h1><div data-imported-content>{body}</div></main></body></html>'
    )


def schema(root):
    return json.loads(root.xpath('string(//script[@type="application/ld+json"])'))["@graph"]


class PublicEvidenceTest(unittest.TestCase):
    def test_priority_reading_layout_keeps_the_article_and_redirectable_links(self):
        root = html.document_fromstring("""
          <html><head>
            <link rel="canonical" href="https://staging.findandstudy.com/en/visa/">
            <meta name="robots" content="noindex, nofollow, noarchive">
            <link rel="stylesheet" href="/assets/site-a.css">
            <link rel="modulepreload" href="/assets/vendor-b.js">
            <script type="module" src="/assets/index-a.js"></script>
          </head><body><div id="root"><main id="main-content">
            <div class="priority-article">
              <section class="public-page-header"><h1>Student visa</h1></section>
              <details open><summary>On this page</summary><a href="#steps">Steps</a></details>
              <article class="priority-article-content"><div data-imported-content>
                <h2 id="steps">Steps</h2><p><a href="/en/programs">Explore programs</a></p>
              </div></article>
            </div>
          </main></div></body></html>
        """)
        original_article = html.tostring(root.xpath('//*[@data-imported-content]')[0])
        original_head = root.xpath('//link[@rel="canonical"]/@href | //meta[@name="robots"]/@content')
        with TemporaryDirectory() as tmp:
            dist = Path(tmp)
            banner = dist / READING_BANNER[1:]
            banner.parent.mkdir(parents=True)
            banner.touch()
            critical = dist / "i18n-critical"
            critical.mkdir()
            (critical / "en.json").write_text(json.dumps({"nav": {"home": "Home", "blog": "Blog"}}), encoding="utf-8")
            page = {"kind": "guide", "locale": "en", "priorityArticle": {"intro": "Student visa"}}
            self.assertTrue(apply_reading_layout(root, page, dist))
            self.assertTrue(apply_reading_layout(root, page, dist))

        self.assertEqual(html.tostring(root.xpath('//*[@data-imported-content]')[0]), original_article)
        self.assertEqual(root.xpath('//link[@rel="canonical"]/@href | //meta[@name="robots"]/@content'), original_head)
        self.assertEqual(root.xpath("//main//h1/text()"), ["Student visa"])
        self.assertEqual(root.xpath('//details[@open]/a/@href'), ["#steps"])
        self.assertEqual(root.xpath('//head/link[@rel="preload"]/@href'), [READING_BANNER, PAGE_BANNER])
        self.assertEqual(root.xpath('//head/script[@type="module"]/@fetchpriority'), ["low"])
        self.assertFalse(root.xpath('//head/link[@rel="modulepreload"]'))
        for slot in ("header", "footer", "worksheet", "seo", "breadcrumbs"):
            self.assertEqual(len(root.xpath(f'//*[@data-imported-reading-{slot}]')), 1)

    def test_only_institution_urls_become_citations(self):
        self.assertEqual(official_url("https://www.osym.gov.tr/news?utm_source=test"), "https://www.osym.gov.tr/news")
        for value in ("http://osym.gov.tr", "https://user@osym.gov.tr", "https://osym.gov.tr.other.test", "/apply"):
            self.assertIsNone(official_url(value))

    def test_source_excerpt_is_visible_without_an_invented_review_date(self):
        path = "/en/test/"
        root = document(path, '<h2>What is this programme?</h2>'
                        '<p>It is an international exchange scheme for university students and academic staff.</p>'
                        '<p><a href="https://www.osym.gov.tr/about">ÖSYM site</a></p>')
        payload = {"path": path, "locale": "en", "kind": "guide"}
        self.assertTrue(enrich_document(root, payload, None, None))
        self.assertTrue(enrich_document(root, payload, None, None))
        answer = root.xpath('//*[@data-imported-answer]')
        self.assertEqual(len(answer), 1)
        self.assertIn("international exchange scheme", answer[0].text_content())
        self.assertFalse(answer[0].xpath(".//time"))
        entity = schema(root)[1]
        self.assertEqual(entity["@type"], "Article")
        self.assertEqual(entity["citation"], ["https://www.osym.gov.tr/about"])
        self.assertNotIn("author", entity)
        self.assertEqual(root.xpath('string(//meta[@name="robots"]/@content)'), "noindex")
        self.assertEqual(root.xpath('string(//link[@rel="canonical"]/@href)'), STAGING + path)

    def test_unreviewed_volatile_claim_is_not_promoted_to_short_answer(self):
        path = "/en/test/"
        body = "<h2>What is the exam?</h2><p>Registration for the 2020 admission exam always costs 200 EUR per applicant.</p>"
        root = document(path, body)
        self.assertFalse(enrich_document(root, {"path": path, "locale": "en", "kind": "guide"}, None, None))
        self.assertFalse(root.xpath('//*[@data-imported-answer]'))
        self.assertNotIn("description", schema(root)[1])

    def test_review_replaces_archive_excerpt_and_dates_only_reviewed_sources(self):
        reviews = read_reviews(Path(__file__).with_name("legacy_public_reviews.json"))
        path = "/tr/student-visa-and-acceptance-letter/"
        review = reviews[path]
        root = document(path, "<p>Original instructions remain available.</p>")
        self.assertTrue(enrich_document(root, {"path": path, "locale": "tr", "kind": "guide"}, review, None))
        self.assertEqual(root.xpath('string(//*[@data-imported-answer]//time/@datetime)'), review["reviewedOn"])
        self.assertIn(review["answer"], root.text_content())
        self.assertIn("Original instructions remain available.", root.text_content())

    def test_public_programme_scope_and_schema_are_consistent(self):
        self.assertEqual(programme_params("az", "masters")["locale"], "tr")
        self.assertEqual(programme_params("tr", "masters")["level"], "Master,MBA")
        self.assertEqual(programme_params("en", "medicine")["publicCollection"], "medicine-dentistry")
        self.assertEqual(tuition_text({"source": "legacy", "amount": 1900, "currency": "EUR"}), "1900 EUR")
        self.assertFalse(tuition_text({"source": "verified", "amount": "NaN", "currency": "EUR"}))
        path = "/tr/master-programs/"
        detail = "/tr/programs/example-203"
        root = document(path, "<p>Archived description.</p>")
        source = ProgrammeSources()
        projection = {"data": [{"canonicalPath": detail, "name": "Example MBA", "universityName": "Example University",
                                 "degree": "MBA", "universityCountry": "Turkey", "language": "English", "intakes": "Sep",
                                 "tuition": {"source": "legacy", "amount": 2100, "currency": "EUR"},
                                 "commissionRate": "sentinel", "universityContactEmail": "sentinel"}]}
        with patch("legacy_public_evidence.retrieve", return_value=(200, {"Content-Type": "application/json"}, json.dumps(projection).encode())) as request:
            payload = {"path": path, "locale": "tr", "kind": "program", "catalogue": {"collection": "masters"}}
            self.assertTrue(enrich_document(root, payload, None, source))
            self.assertTrue(enrich_document(root, payload, None, source))
            self.assertEqual(request.call_count, 1)
        node = root.xpath('//*[@data-imported-programme-evidence]')[0]
        self.assertEqual(node.xpath("string(.//a/@href)"), detail)
        self.assertEqual(node.xpath("string(.//time/@datetime)"), date.today().isoformat())
        self.assertIn("2100 EUR", node.text_content())
        self.assertNotIn("sentinel", root.text_content())
        self.assertEqual(schema(root)[1]["itemListElement"][0]["url"], STAGING + detail)
        source.rows[request.call_args[0][0].split("?", 1)[1]] = []
        self.assertFalse(enrich_document(root, payload, None, source))
        self.assertEqual(len(schema(root)), 1)


if __name__ == "__main__":
    unittest.main()
