"""Build visible answers, citations and programme examples from public sources."""

from __future__ import annotations

from datetime import date
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import re
from urllib.parse import urlencode, urlsplit, urlunsplit

from lxml import html

from legacy_site_capture import RateLimit
from legacy_site_prepare import clean, stage_locale
from legacy_site_verify import STAGING, retrieve


# Answer, sources, review date, catalogue heading, snapshot date, indicative fee, confirmed fee, intake.
COPY = {
    "en": ("At a glance", "Official sources", "Sources checked", "Programme examples from the catalogue",
           "Catalogue snapshot", "Indicative tuition", "Published tuition", "Intakes"),
    "tr": ("Kısa yanıt", "Resmî kaynaklar", "Kaynak kontrolü", "Katalogdan program örnekleri",
           "Katalog verisi", "Katalogdaki tahmini ücret", "Yayımlanmış öğrenim ücreti", "Başlangıç dönemleri"),
    "fr": ("En bref", "Sources officielles", "Sources vérifiées le", "Exemples de formations du catalogue",
           "Données du catalogue", "Frais indicatifs", "Frais publiés", "Rentrées"),
    "ru": ("Краткий ответ", "Официальные источники", "Источники проверены", "Примеры программ из каталога",
           "Данные каталога", "Ориентировочная стоимость", "Опубликованная стоимость", "Периоды набора"),
    "az": ("Qısa cavab", "Rəsmi mənbələr", "Mənbələrin yoxlandığı tarix", "Kataloqdan proqram nümunələri",
           "Kataloq məlumatı", "Təxmini təhsil haqqı", "Dərc edilmiş təhsil haqqı", "Qəbul dövrləri"),
    "ar": ("إجابة مختصرة", "المصادر الرسمية", "تاريخ مراجعة المصادر", "أمثلة على البرامج من الدليل",
           "تاريخ بيانات الدليل", "الرسوم التقديرية", "الرسوم المنشورة", "فترات القبول"),
    "fa": ("پاسخ کوتاه", "منابع رسمی", "تاریخ بررسی منابع", "نمونه برنامه‌ها از فهرست",
           "تاریخ داده‌های فهرست", "شهریه تقریبی", "شهریه اعلام‌شده", "دوره‌های پذیرش"),
}
DEFINITION = re.compile(r"(?i)^(?:what is\b|qu.est.ce que\b|что такое\b|ما (?:هو|هي)\b|"
                        r".{2,75}\b(?:nedir|nədir|چیست))")
SENSITIVE_EXCERPT = re.compile(r"(?i)[\d€$£%]|@|https?://|\b(?:free|guaranteed|today|click|apply now|"
                               r"ücretsiz|garanti|бесплатно|gratuit|مجان[اً]*)\b")
OFFICIAL_HOST = re.compile(r"(?:^|\.)(?:gov\.tr|edu\.tr|gov|edu|ac\.uk|gov\.uk|europa\.eu)$")
PROGRAM_PATH = re.compile(r"/[a-z]{2}/programs/[a-z0-9]+(?:-[a-z0-9]+)*-\d{1,10}")
STUDY_FILTERS = Path(__file__).resolve().parents[2] / (
    "artifacts/edcons/src/lib/website/importedProgrammeFilters.json"
)


def element(parent, tag, text=None, **attributes):
    child = html.Element(tag, attrib=attributes)
    child.text = text
    parent.append(child)
    return child


def public_text(value, limit):
    return clean(value, limit) if isinstance(value, str) else ""


def official_url(value):
    if not isinstance(value, str) or len(value) > 1000 or re.search(r"[\s\\\x00-\x1f]", value):
        return None
    try:
        parts = urlsplit(value)
        if (parts.scheme != "https" or parts.username or parts.password or parts.port is not None
                or not OFFICIAL_HOST.search(parts.hostname or "")):
            return None
    except ValueError:
        return None
    return urlunsplit(("https", parts.hostname, parts.path or "/", "", parts.fragment))


def read_reviews(path: Path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("pages"), dict):
        raise ValueError("Expected a versioned review manifest")
    for page, review in data["pages"].items():
        if (not page.startswith("/") or page.startswith("//") or not isinstance(review, dict)
                or review.get("locale") not in COPY or not isinstance(review.get("answer"), str)
                or not 40 <= len(review["answer"].strip()) <= 600
                or not isinstance(review.get("sources"), list) or not 1 <= len(review["sources"]) <= 4
                or date.fromisoformat(review.get("reviewedOn", "")) > date.today()):
            raise ValueError(f"Invalid reviewed content: {page}")
        for source in review["sources"]:
            if not isinstance(source, dict) or not public_text(source.get("title"), 120) or not official_url(source.get("url")):
                raise ValueError(f"Invalid official source for {page}")
    return data["pages"]


def extract_definition(content):
    for heading in content.xpath(".//h2 | .//h3 | .//h4"):
        question = clean(heading.text_content(), 140)
        if not DEFINITION.search(question):
            continue
        for sibling in heading.itersiblings():
            if sibling.tag in {"h2", "h3", "h4", "section", "details"}:
                break
            if sibling.tag != "p":
                continue
            paragraph = clean(sibling.text_content(), 1200)
            clauses = re.split(r"(?<=[.!?؟。])\s+", paragraph)
            answer = clauses[0] if clauses else ""
            if 55 <= len(answer) <= 360 and not SENSITIVE_EXCERPT.search(answer):
                return question, answer
    return "", ""


def official_sources(content):
    sources = {}
    for anchor in content.xpath(".//a[@href]"):
        url = official_url(anchor.get("href"))
        if url and url not in sources:
            title = clean(anchor.text_content(), 120)
            sources[url] = title if len(title) > 8 else urlsplit(url).hostname
        if len(sources) == 4:
            break
    return sources


def structured_graph(root, canonical):
    scripts = root.xpath('//head/script[@type="application/ld+json"][@data-public-json-ld="staging-import"]')
    if len(scripts) != 1:
        return None, None, None
    graph = json.loads(scripts[0].text)
    nodes = graph.get("@graph", [])
    page = next((node for node in nodes if node.get("@id") == canonical + "#webpage"), None)
    return scripts[0], graph, page


def set_main_entity(root, canonical, fragment, entity):
    script, graph, page = structured_graph(root, canonical)
    if page is None:
        return
    key = canonical + fragment
    graph["@graph"] = [node for node in graph["@graph"] if node.get("@id") != key]
    if entity:
        graph["@graph"].append({"@id": key, **entity})
        page["mainEntity"] = {"@id": key}
    elif page.get("mainEntity") == {"@id": key}:
        page.pop("mainEntity")
    script.text = json.dumps(graph, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def editorial(root, content, payload, review):
    locale, canonical = payload["locale"], STAGING + payload["path"]
    answer_label, sources_label, checked_label, *_ = COPY[locale]
    references = official_sources(content)
    question, answer = extract_definition(content)
    if review:
        if review["locale"] != locale:
            raise ValueError(f"Review language differs from the page: {payload['path']}")
        question = public_text(review.get("heading"), 140)
        answer = public_text(review["answer"], 600)
        references = {official_url(item["url"]): public_text(item["title"], 120) for item in review["sources"]}
    if answer or references:
        card = html.Element("section", attrib={"class": "imported-evidence", "data-imported-answer": ""})
        element(card, "h2", question or (answer_label if answer else sources_label))
        if answer:
            element(card, "p", answer)
        if references:
            if answer:
                element(card, "h3", sources_label)
            listing = element(card, "ul")
            for url, label in references.items():
                element(element(listing, "li"), "a", label, href=url)
        if review:
            meta = element(card, "p", checked_label + " ", **{"class": "imported-evidence-meta"})
            element(meta, "time", review["reviewedOn"], datetime=review["reviewedOn"])
        content.insert(0, card)

    if payload["kind"] in {"guide", "blog"}:
        _, _, page = structured_graph(root, canonical)
        if page is not None:
            entity = {
                "@type": "BlogPosting" if payload["kind"] == "blog" else "Article",
                "url": canonical, "inLanguage": locale,
                "headline": clean(root.xpath("string(//main//h1)"), 300),
                "mainEntityOfPage": {"@id": page["@id"]},
            }
            for key in ("publisher", "image", "datePublished", "dateModified"):
                if page.get(key):
                    entity[key] = page[key]
            if answer:
                entity["description"] = answer
            if references:
                entity["citation"] = list(references)
            set_main_entity(root, canonical, "#article", entity)
    return bool(answer or references)


def programme_params(locale, collection):
    filters = json.loads(STUDY_FILTERS.read_text(encoding="utf-8"))
    levels = filters["levels"][collection]
    params = {"scope": "public", "country": filters["country"], "locale": stage_locale(locale),
              "page": "1", "limit": "6"}
    if levels:
        params["level"] = ",".join(levels)
    if collection == "medicine":
        params["publicCollection"] = filters["medicineCollection"]
    return params


def tuition_text(value):
    if not isinstance(value, dict) or value.get("source") not in {"verified", "legacy"}:
        return ""
    currency = value.get("currency")
    if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
        return ""
    try:
        amount = Decimal(str(value["amount"]))
    except (InvalidOperation, KeyError):
        return ""
    if not amount.is_finite() or not 0 <= amount < 100_000_000:
        return ""
    if amount.as_tuple().exponent < -6:
        return ""
    fixed = format(amount, "f")
    if "." in fixed:
        fixed = fixed.rstrip("0").rstrip(".")
    return ("≥ " if value.get("isFrom") is True else "") + f"{fixed} {currency}"


class ProgrammeSources:
    def __init__(self):
        self.observed_on = date.today().isoformat()
        self.pace = RateLimit(5)
        self.rows = {}

    def read(self, locale, collection):
        params = programme_params(locale, collection)
        request = urlencode(params)
        if request not in self.rows:
            status, headers, raw = retrieve("/api/course-finder?" + request, self.pace)
            if status != 200 or "application/json" not in headers.get("Content-Type", ""):
                raise ValueError(f"Public programme source unavailable ({status}): {locale}/{collection}")
            data = json.loads(raw).get("data")
            if not isinstance(data, list) or len(data) > int(params["limit"]):
                raise ValueError(f"Invalid public programme projection: {locale}/{collection}")
            projection = {}
            for item in data:
                path = item.get("canonicalPath", "")
                if not isinstance(path, str) or not PROGRAM_PATH.fullmatch(path) or not path.startswith(f"/{params['locale']}/"):
                    raise ValueError(f"Invalid public programme detail address: {locale}/{collection}")
                name = public_text(item.get("name"), 180)
                university = public_text(item.get("universityName"), 120)
                if not name or not university or item.get("universityCountry") != params["country"]:
                    continue
                tuition = item.get("tuition")
                projection[path] = {
                    "url": path, "name": name,
                    "details": " · ".join(filter(None, [university, public_text(item.get("degree"), 48),
                                                        public_text(item.get("language"), 48)])),
                    "tuition": tuition_text(tuition),
                    "verified": isinstance(tuition, dict) and tuition.get("source") == "verified" and tuition.get("verified") is True,
                    "intakes": public_text(item.get("intakes"), 70),
                }
            self.rows[request] = list(projection.values())[:4]
        return self.rows[request]


def programmes(root, content, payload, source):
    rows = source.read(payload["locale"], payload["catalogue"]["collection"])
    canonical = STAGING + payload["path"]
    if not rows:
        set_main_entity(root, canonical, "#programmes", None)
        return False
    _, _, _, heading, observed, indicative, published, intake = COPY[payload["locale"]]
    card = html.Element("section", attrib={"class": "imported-evidence", "data-imported-programme-evidence": ""})
    element(card, "h2", heading)
    listing = element(card, "ol")
    for row in rows:
        item = element(listing, "li")
        element(item, "a", row["name"], href=row["url"])
        item[0].tail = " · " + row["details"]
        if row["tuition"]:
            element(item, "br").tail = f"{published if row['verified'] else indicative} · {row['tuition']}"
        if row["intakes"]:
            element(item, "br").tail = f"{intake} · {row['intakes']}"
    meta = element(card, "p", observed + " ", **{"class": "imported-evidence-meta"})
    element(meta, "time", source.observed_on, datetime=source.observed_on)
    content.addprevious(card)
    set_main_entity(root, canonical, "#programmes", {
        "@type": "ItemList", "name": heading,
        "itemListElement": [
            {"@type": "ListItem", "position": index, "name": row["name"], "url": STAGING + row["url"]}
            for index, row in enumerate(rows, 1)
        ],
    })
    return True


def enrich_document(root, payload, review, source):
    locale, kind = payload.get("locale"), payload.get("kind")
    if locale not in COPY:
        return False
    contents = root.xpath('//*[@data-imported-content]')
    if len(contents) != 1:
        raise ValueError(f"Unexpected themed body: {payload['path']}")
    for previous in root.xpath('//*[@data-imported-answer or @data-imported-programme-evidence]'):
        previous.drop_tree()
    if kind == "program":
        return programmes(root, contents[0], payload, source)
    if kind in {"guide", "blog", "service"} or review or payload.get("priorityArticle"):
        return editorial(root, contents[0], payload, review)
    return False
