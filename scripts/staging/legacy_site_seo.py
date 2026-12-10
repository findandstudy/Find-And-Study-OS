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
    title: str
    description: str
    text_hash: str
    alternates: dict[str, str]

    @classmethod
    def read(cls, document, locale: str):
        source_locale = document.getroot().get("lang")
        if source_locale not in LANGUAGES or locale not in LANGUAGES:
            raise ValueError("Unsupported imported document language")
        raw_text = document.xpath('//main/div[@class="content"]//text()[not(ancestor::p[@class="foot-action"])]')
        body = normalize(" ".join(raw_text))
        text_hash = sha256(body.encode("utf-8")).hexdigest() if len(body) >= 150 else ""
        alternates = {}
        for link in document.xpath('//head/link[@rel="alternate"][@hreflang][@href]'):
            parts = urlsplit(link.get("href"))
            if f"{parts.scheme}://{parts.netloc}" != ORIGIN or parts.query or parts.fragment:
                raise ValueError("Unverified imported language URL")
            alternates[link.get("hreflang")] = parts.path
        return cls(source_locale, locale, normalize(document.xpath(TITLE)), normalize(document.xpath(DESCRIPTION)),
                   text_hash, alternates)


class ImportedSeoAudit:
    def __init__(self, sources: dict[str, SourcePageSeo], addresses: dict[str, str]):
        self.sources = sources
        self.addresses = addresses
        self.titles = Counter((page.locale, page.title) for page in sources.values() if page.title)
        self.descriptions = Counter((page.locale, page.description) for page in sources.values() if page.description)
        self.body_hashes = Counter((page.locale, page.text_hash) for page in sources.values() if page.text_hash)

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

    def review(self, path: str, document, language_review: bool) -> tuple[list[str], int]:
        page = self.sources[path]
        issues = []
        if not page.title:
            issues.append("missing-title")
        elif self.titles[page.locale, page.title] > 1:
            issues.append("shared-title")
        if not page.description:
            issues.append("missing-description")
        elif self.descriptions[page.locale, page.description] > 1:
            issues.append("shared-description")
        headings = document.xpath("//main//h1")
        if len(headings) != 1 or not headings[0].text_content().strip():
            issues.append("main-heading")
        if document.xpath('//head/link[@rel="canonical"]/@href') != [STAGING + self.addresses[path]]:
            issues.append("canonical")
        if language_review:
            issues.append("language-links")
        words = len(TEXT.findall(" ".join(document.xpath('//*[@data-imported-content]//text()'))))
        if not words:
            issues.append("empty-content")
        elif page.text_hash and self.body_hashes[page.locale, page.text_hash] > 1:
            issues.append("shared-content")
        return issues, words
