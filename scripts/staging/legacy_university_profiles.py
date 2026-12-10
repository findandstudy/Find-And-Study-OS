"""Match archived institution pages to the public staging catalogue and extract prose."""
from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import unicodedata
from urllib.parse import unquote, urlsplit

from lxml import html

from legacy_site_capture import RateLimit, SOURCE_HOSTS
from legacy_site_prepare import map_path
from legacy_site_verify import retrieve


CATALOGUE_KEY = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*-[1-9][0-9]{0,9}\Z")
LANGUAGE_SUFFIX = re.compile(r"[-_](?:en|eng|tr|tur|fr|fra|ru|rus|ar|ara|az|aze|fa|far|fars)$", re.I)
GENERIC_WORDS = {"university", "universitesi", "universite", "университет", "the", "of"}
PROMOTIONAL = re.compile(r"find\s*(?:&|and|ve)\s*study|\bas a result\b|\bin conclusion\b|sonuç olarak", re.I)
TOPICS = {
    "campus": re.compile(r"campus|kampüs|kampus|кампус|студенческ.{0,5} жизн|الحرم|پردیس", re.I),
    "education": re.compile(r"laborator|bilimsel|research|recherche|исследован|أبحاث|پژوهش|академическ|academic|akademik", re.I),
}
SENTENCE_BREAK = re.compile(r"(?<=[.!?。؟])\s+")
PROMOTIONAL_SENTENCE = re.compile(
    r"find\s*(?:&|and|ve)\s*study|trouver\s+et\s+étudier|найти\s+и\s+учиться|"
    r"click here|read more|related posts|apply now|published by|"
    r"\b(?:tuition|fee|scholarship)\b.*\d|[$€£]|(?:\d[\d.,]*\s*(?:usd|eur|try))",
    re.I,
)


def plain(value: str) -> str:
    return " ".join(value.split())


def profile_text(content, fallback: str) -> dict:
    overview: list[str] = []
    sections: dict[str, str] = {}
    seen: set[str] = set()
    for node in content.xpath(".//p[not(ancestor::li)]"):
        paragraph = plain(node.text_content())
        if len(paragraph) < 60 or len(paragraph.encode("utf-16-le")) > 3600 or paragraph in seen or PROMOTIONAL.search(paragraph):
            continue
        seen.add(paragraph)
        # Lead with the institution description. Put later campus and education
        # information in the existing catalogue chapters where possible.
        if not overview:
            overview.append(paragraph)
            continue
        topic = next((key for key, pattern in TOPICS.items() if key not in sections and pattern.search(paragraph)), None)
        if topic:
            sections[topic] = paragraph
        elif len(overview) < 2:
            overview.append(paragraph)
    return {"overview": overview or ([fallback] if fallback and not PROMOTIONAL.search(fallback) else []), **sections}


def recover_overview(content) -> list[str]:
    # Older university copy uses both paragraphs and unwrapped text. Recover
    # complete source sentences when a promotional line invalidated the block.
    nodes = content.xpath(".//p[not(ancestor::li)]")
    text = plain(" ".join(node.text_content() for node in nodes)) if nodes else plain(content.text_content())
    sentences = []
    seen = set()
    for sentence in SENTENCE_BREAK.split(text):
        key = sentence.casefold()
        if len(sentence) < 30 or len(sentence) > 600 or key in seen or PROMOTIONAL_SENTENCE.search(sentence):
            continue
        seen.add(key)
        sentences.append(sentence)
        if len(sentences) >= 7:
            break
    return [" ".join(sentences[index:index + 3]) for index in range(0, len(sentences), 3)]


def normalized(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value.casefold().replace("ı", "i"))
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def identity(value: str) -> str:
    terms = re.findall(r"[^\W_]+", normalized(value))
    return " ".join(term for term in terms if term not in GENERIC_WORDS)


def page_identity(path: str) -> str:
    name = unquote(path.rstrip("/").split("/")[-1])
    return identity(LANGUAGE_SUFFIX.sub("", name))


def read_catalogue(pace: RateLimit):
    result = {}
    page_count = 1
    number = 1
    while number <= page_count:
        status, _, raw = retrieve(f"/api/universities?summary=1&limit=100&page={number}", pace)
        if status != 200:
            raise ValueError(f"Could not read public staging university summary page {number}: {status}")
        response = json.loads(raw)
        page_count = response["meta"]["totalPages"]
        if not 1 <= page_count <= 100:
            raise ValueError("Unexpected public staging catalogue page count")
        for row in response["data"]:
            university_id, name = row["id"], row["name"]
            if not isinstance(university_id, int) or not 0 < university_id <= 2_147_483_647 or not isinstance(name, str):
                raise ValueError("Invalid public university summary")
            if re.match(r"^\s*(?:test|e2e)(?=\W|$)", name, re.I):
                continue
            result[university_id] = {"name": name, "website": row.get("website")}
        number += 1
    return result


def catalogue_candidates(pages: dict, catalogue: dict) -> dict[str, int]:
    by_name, by_site = defaultdict(set), defaultdict(set)
    for university_id, school in catalogue.items():
        key = identity(school["name"])
        if key:
            by_name[key].add(university_id)
        try:
            website = urlsplit(school["website"] or "")
            if website.scheme == "https" and website.hostname in SOURCE_HOSTS and website.path not in ("", "/"):
                by_site[map_path(website.path).rstrip("/")].add(university_id)
        except ValueError:
            continue

    joined = {}
    for path, (_, alternates) in pages.items():
        siblings = [link for link in alternates if link in pages and path in pages[link][1]]
        group = [path, *siblings]
        direct_ids = set().union(*(by_site[link.rstrip("/")] for link in group))
        # Never pick a record if two university records claim this address.
        if len(direct_ids) > 1:
            continue
        name_ids = set().union(*(by_name[key] for link in group
                                 for key in (identity(pages[link][0]), page_identity(link)) if key))
        if direct_ids and (not name_ids or direct_ids <= name_ids):
            joined[path] = next(iter(direct_ids))
        elif not direct_ids and len(name_ids) == 1:
            joined[path] = next(iter(name_ids))
    return joined


def match_universities(source: Path, routes: dict, paths: set[str], output: Path):
    pages = {}
    for path in paths:
        doc = html.parse(str(source / routes[path]["file"]),
                         parser=html.HTMLParser(encoding="utf-8", no_network=True))
        canonical = doc.xpath('string(//link[@rel="canonical"]/@href)')
        if urlsplit(canonical).path != path:
            raise ValueError(f"Invalid archived university canonical: {path}")
        pages[path] = (
            plain(doc.xpath("string(//main//h1)")),
            set(urlsplit(href).path for href in doc.xpath('//link[@rel="alternate"][@hreflang]/@href')),
        )

    pace = RateLimit(6)
    catalogue = read_catalogue(pace)
    candidates = catalogue_candidates(pages, catalogue)

    def published(university_id: int):
        status, _, raw = retrieve(f"/api/public/catalog/universities/university-{university_id}?locale=en", pace)
        if status == 404:
            return university_id, None
        if status != 200:
            raise ValueError(f"Public university eligibility could not be checked: {university_id}: {status}")
        value = json.loads(raw)
        key = value["meta"]["canonicalPath"].split("/")[-1]
        if value["data"]["id"] != university_id or not CATALOGUE_KEY.fullmatch(key) or not key.endswith(f"-{university_id}"):
            raise ValueError(f"Public university identity mismatch: {university_id}")
        return university_id, key

    with ThreadPoolExecutor(max_workers=6) as pool:
        eligible = dict(pool.map(published, sorted(set(candidates.values()))))
    matches = {path: eligible[school] for path, school in sorted(candidates.items()) if eligible[school]}
    output.write_text(json.dumps(matches, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"universityPages": len(paths), "catalogueMatches": len(matches),
                      "publicCatalogueUniversities": len(set(matches.values())), "exactCandidates": len(candidates)}))
