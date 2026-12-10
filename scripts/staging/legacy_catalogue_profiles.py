"""Map the archived programme directories and location pages to staging catalogue views."""
from __future__ import annotations

import json
import re
from urllib.parse import unquote, urlencode, urlsplit

from legacy_site_capture import RateLimit
from legacy_site_verify import retrieve
from legacy_university_profiles import LANGUAGE_SUFFIX, PROMOTIONAL, identity, plain


PROGRAMMES = {
    "associate-degree": "associate",
    "bachelor-program": "bachelor",
    "master-programs": "masters",
    "masters-degree": "masters",
    "about-masters-degrees": "masters",
    "a-propos-des-masters": "masters",
    "о-степени-магистра": "masters",
    "yuksek-lisans-dereceleri-hakkinda": "masters",
    "doctorate-programs": "doctorate",
    "study-medicine-turkey": "medicine",
}

TURKEY = {
    "all-universities", "study-in-turkey", "study-in-turkiye-guide",
    "find-and-study-study-in-turkiye-guide", "why-turkey", "education-in-turkey",
    "schools-in-turkey", "turkey-universities", "why-should-i-go-to-turkey",
    "20-reasons-for-international-students-to-come-to-turkey", "how-many-universities-are-there-in-turkey",
    "study-in-turkey-2026-rehberi-universiteler-basvuru-ve-ucretler",
    "study-in-turkey-egitim-firsatlari-ve-avantajlar",
    "turkiyede-egitim", "turkiye-universiteleri", "neden-turkiyeye-gitmeliyim",
    "turkiyede-universite-egitimi-firsatlar-ve-avantajlar", "turkiyede-kac-universite-var",
    "uluslararasi-ogrencilerin-turkiyeye-gelmesi-icin-20-neden",
    "leducation-en-turquie", "universites-de-turquie", "combien-duniversites-y-a-t-il-en-turquie",
    "pourquoi-devrais-je-aller-en-turquie", "pourquoi-devrais-je-etudier-en-turquie",
    "20-raisons-pour-les-etudiants-internationaux-de-venir-en-turquie",
    "образование-в-турции", "университеты-турции", "сколько-университетов-в-турции",
    "почему-я-должен-поехать-в-турцию", "почему-я-должен-учиться-в-турции",
}

ISTANBUL = {
    "istanbul",
    "can-you-give-information-about-the-historical-and-touristic-important-places-of-istanbul",
    "can-you-provide-information-about-the-10-most-important-historical-and-tourist-sites-in-istanbul",
    "lieux-historiques-et-touristiques-distanbul",
    "pouvez-vous-donner-des-informations-sur-les-lieux-historiques-et-touristiques-importants-distanbul",
    "istanbuldaki-en-onemli-10-tarihi-ve-turistik-yer-hakkinda-bilgi-verebilir-misiniz",
    "istanbulun-tarihi-ve-turistik-onemli-yerleri-hakkinda-bilgi-verebilir-misiniz",
}

CHROME = re.compile(r"^(?:related posts|leave a reply|bir yanıt yazın|laisser un commentaire|why study in turkey\?|your future is here[!！]?|apply now|şimdi başvur)$", re.I)
PRICE_OR_TOTAL = re.compile(r"[$€£]|\b(?:usd|eur|gbp|try)\b[^.!?]{0,12}\d|\d[^.!?]{0,12}\b(?:usd|eur|gbp|try|tl)\b|\b\d+\s+(?:quality\s+)?(?:universities|üniversite)\b|world.s top \d", re.I)
MUSEUM_STATUS = re.compile(r"(?:\bnow\b|actuellement|maintenant|günümüzde|şu anda|artık).*(?:museum|musée|müze)|(?:museum|musée|müze).*(?:\bnow\b|actuellement|maintenant|günümüzde|şu anda|artık)", re.I)
PLACE_LABEL = re.compile(r"^([^:.!?]{2,95})\s*:\s+(.+)$")


def catalogue_scope(path: str, category: str) -> tuple[str, str] | None:
    segments = [unquote(part).lower() for part in path.strip("/").split("/")]
    if len(segments) > 2 or (len(segments) == 2 and len(segments[0]) != 2):
        return None
    stem = LANGUAGE_SUFFIX.sub("", segments[-1])
    if category == "Program" and stem in PROGRAMMES:
        return "program", PROGRAMMES[stem]
    if category == "Hub/Kategori" and stem in TURKEY:
        return "destination", "TR"
    if category in {"Hub/Kategori", "Rehber"} and stem in ISTANBUL:
        return "city", "istanbul"
    return None


def source_text(value: str) -> str:
    text = plain(value)
    if PROMOTIONAL.search(text) or CHROME.fullmatch(text):
        return ""
    # The public catalogue owns published fees and counts. Keep descriptive
    # source material separate from old prices and outdated visitor status.
    sentences = re.split(r"(?<=[.!?。])\s+", text)
    return " ".join(sentence for sentence in sentences
                    if not PRICE_OR_TOTAL.search(sentence) and not MUSEUM_STATUS.search(sentence))


def catalogue_copy(content, description: str, heading: str, kind: str, assets: dict) -> dict:
    overview, topics, seen = [], [], set()
    section = ""
    budget = 18_000
    for node in content.xpath(".//h2 | .//h3 | .//h4 | .//p[not(ancestor::li)] | .//li[not(descendant::li)]"):
        raw = plain(node.text_content())
        if not raw or raw in seen:
            continue
        seen.add(raw)
        if node.tag in {"h2", "h3", "h4"}:
            section = raw if raw != heading and source_text(raw) and len(raw) <= 150 else ""
            continue
        if kind == "city":
            place = PLACE_LABEL.match(raw)
            if place:
                label, details = place.groups()
                body = source_text(details)
                if label and len(topics) < 18 and len(body) <= 1_800:
                    topics.append({"title": label.strip(), "body": body})
                continue
        copy = source_text(raw)
        if not 50 <= len(copy) <= 1_800 or copy in seen and copy != raw or len(copy) > budget:
            continue
        seen.add(copy)
        budget -= len(copy)
        if section and len(topics) < 15:
            topics.append({"title": section, "body": copy})
            section = ""
        elif len(overview) < (2 if kind == "city" else 5):
            overview.append(copy)
        if len(topics) >= 18 and len(overview) >= 5:
            break

    references = set()
    for link in content.xpath(".//a[@href]"):
        href = link.get("href")
        if assets.get(href, {}).get("type") != "application/pdf" or href in references:
            continue
        label = plain(link.text_content())
        if label and len(label) <= 180 and len(topics) < 24:
            references.add(href)
            topics.append({"title": label, "body": "", "href": href})
    fallback = source_text(description)
    return {"overview": overview or ([fallback] if fallback else []), "topics": topics}


def read_location_keys() -> dict[str, str]:
    pace = RateLimit(3)

    def public_json(path: str):
        status, _, raw = retrieve(path, pace)
        if status != 200:
            raise ValueError(f"Staging public catalogue could not resolve {path}: {status}")
        return json.loads(raw)

    countries = public_json("/api/public/destinations?locale=en")
    turkey = [row for row in countries if row.get("countryCode") == "TR" and row.get("canonicalPath")]
    if len(turkey) != 1 or not re.fullmatch(r"[a-z0-9-]+", turkey[0]["slug"]):
        raise ValueError("Expected one public Turkey catalogue destination")
    country_key = turkey[0]["slug"]
    data = public_json(f"/api/public/destinations/{country_key}?locale=en")
    candidates = {city["canonicalPath"] for city in data["cities"]
                  if identity(city["sourceName"]) == "istanbul" and city.get("canonicalPath")}
    if not candidates:
        # Large countries can cap the city list in their public payload.
        # Resolve Istanbul through a published university's existing location link.
        for row in data["universities"]:
            if identity(row.get("city") or "") != "istanbul":
                continue
            match = re.fullmatch(r"/en/universities/([a-z0-9-]+-[1-9][0-9]*)", row["canonicalPath"])
            if match:
                university = public_json(f"/api/public/catalog/universities/{match[1]}?locale=en")["data"]
                if university.get("cityPath"):
                    candidates.add(university["cityPath"])
                    break
    if len(candidates) != 1:
        raise ValueError("Expected one public Istanbul catalogue city")
    match = re.fullmatch(r"/en/cities/([a-z0-9-]+-[1-9][0-9]*)", next(iter(candidates)))
    if not match:
        raise ValueError("Invalid public Istanbul city route")
    city_key = match[1]
    city = public_json(f"/api/public/web/cities/{city_key}?{urlencode({'locale': 'en'})}")["data"]
    if identity(city["name"]) != "istanbul" or city["countryCode"] != "TR":
        raise ValueError("Public Istanbul catalogue record did not match")
    return {"TR": country_key, "istanbul": city_key}
