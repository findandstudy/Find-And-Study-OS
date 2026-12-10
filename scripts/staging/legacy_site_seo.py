"""Measure SEO signals in the themed staging snapshot."""

from collections import Counter
from dataclasses import dataclass
from hashlib import sha256
import re
from urllib.parse import urlsplit

from legacy_site_prepare import LANGUAGES, ORIGIN
from legacy_site_verify import STAGING


TITLE = "normalize-space(//head/title)"
DESCRIPTION = 'normalize-space(//head/meta[@name="description"]/@content)'
TEXT = re.compile(r"\w+")


def normalize(text: str) -> str:
    return " ".join(text.casefold().split())


@dataclass(frozen=True)
class SourcePageSeo:
    source_locale: str
    locale: str
    alternates: dict[str, str]

    @classmethod
    def read(cls, document, locale: str):
        source_locale = document.getroot().get("lang")
        if source_locale not in LANGUAGES or locale not in LANGUAGES:
            raise ValueError("Unsupported imported document language")
        alternates = {}
        for link in document.xpath('//head/link[@rel="alternate"][@hreflang][@href]'):
            parts = urlsplit(link.get("href"))
            if f"{parts.scheme}://{parts.netloc}" != ORIGIN or parts.query or parts.fragment:
                raise ValueError("Unverified imported language URL")
            alternates[link.get("hreflang")] = parts.path
        return cls(source_locale, locale, alternates)


class ImportedPageLanguages:
    def __init__(self, sources: dict[str, SourcePageSeo], addresses: dict[str, str]):
        self.sources = sources
        self.addresses = addresses

    def language_links(self, path: str) -> tuple[dict[str, str], bool]:
        page = self.sources[path]
        alternates = {page.locale: self.addresses[path]}
        needs_review = False
        for locale, target in page.alternates.items():
            if target == path or locale == "x-default":
                continue
            other = self.sources.get(target)
            if (other and page.source_locale == page.locale and other.source_locale == other.locale == locale
                    and locale != page.locale and other.alternates.get(page.locale) == path):
                alternates[locale] = self.addresses[target]
            else:
                needs_review = True
        return alternates, needs_review


@dataclass(frozen=True)
class RenderedPageSeo:
    locale: str
    title: str
    description: str
    text_hash: str
    words: int
    has_main_heading: bool
    has_canonical: bool
    language_review: bool

    @classmethod
    def read(cls, document, path: str, language_review: bool):
        headings = document.xpath("//main//h1")
        words = len(TEXT.findall(" ".join(document.xpath('//*[@data-imported-content]//text()'))))
        # Archive cards can appear in several categories. Compare the editorial
        # copy, leaving shared navigation and linked article titles out of it.
        prose = normalize(" ".join(document.xpath('//*[@data-imported-content]//p//text()')))
        text_hash = sha256(prose.encode("utf-8")).hexdigest() if len(prose) >= 150 else ""
        return cls(document.get("lang"), normalize(document.xpath(TITLE)), normalize(document.xpath(DESCRIPTION)),
                   text_hash, words, len(headings) == 1 and bool(headings[0].text_content().strip()),
                   document.xpath('//head/link[@rel="canonical"]/@href') == [STAGING + path], language_review)


def review_rendered_pages(pages: dict[str, RenderedPageSeo]) -> dict[str, list[str]]:
    titles = Counter((page.locale, page.title) for page in pages.values() if page.title)
    descriptions = Counter((page.locale, page.description) for page in pages.values() if page.description)
    body_hashes = Counter((page.locale, page.text_hash) for page in pages.values() if page.text_hash)
    result = {}
    for path, page in pages.items():
        issues = []
        if not page.title:
            issues.append("missing-title")
        elif titles[page.locale, page.title] > 1:
            issues.append("shared-title")
        if not page.description:
            issues.append("missing-description")
        elif descriptions[page.locale, page.description] > 1:
            issues.append("shared-description")
        if not page.has_main_heading:
            issues.append("main-heading")
        if not page.has_canonical:
            issues.append("canonical")
        if page.language_review:
            issues.append("language-links")
        if not page.words:
            issues.append("empty-content")
        elif page.text_hash and body_hashes[page.locale, page.text_hash] > 1:
            issues.append("shared-content")
        result[path] = issues
    return result
