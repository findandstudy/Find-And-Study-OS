"""Resolve redundant language suffixes without taking over existing addresses."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
from urllib.parse import quote, unquote, urlsplit, urlunsplit

from lxml import html

from legacy_site_additions import available_page
from legacy_site_capture import RateLimit
from legacy_site_prepare import LANGUAGES, ORIGIN
from legacy_site_verify import STAGING, retrieve


SUFFIX_LOCALE = {
    alias: locale for locale, aliases in {
        "en": ("en", "eng"), "tr": ("tr", "tur"), "fr": ("fr", "fra"),
        "ru": ("ru", "rus"), "ar": ("ar", "ara"), "az": ("az", "aze"),
        "fa": ("fa", "far", "fars"),
    }.items() for alias in aliases
}
SUFFIX = re.compile(r"[-_](" + "|".join(SUFFIX_LOCALE) + r")(-[0-9]+)?$", re.I)

# These archived pages have separate content from the site's existing blog,
# contact form and short SAT page. The three root records also had stale locale
# values in the WordPress inventory, which were checked against their content.
LANGUAGE_CORRECTIONS = {
    "/contact-tr/": "tr",
    "/service/flight-ticket-tr/": "tr",
    "/universiteler-eng/": "en",
}
DISTINCT_ADDRESSES = {
    "/ar/contact-ar/": "/ar/contact-information/",
    "/az/contact-az/": "/az/elaqe-melumatlari/",
    "/contact-eng/": "/en/contact-information/",
    "/contact-tr/": "/tr/iletisim-bilgileri/",
    "/fa/contact-far/": "/fa/contact-information/",
    "/fr/contact-fr/": "/fr/coordonnees/",
    "/ru/contact-ru/": "/ru/contact-information/",
    "/fr/blog-fr/": "/fr/archives-du-blog/",
    "/ru/blog-ru/": "/ru/blog-archive/",
    "/tr/blog-tr/": "/tr/blog-arsivi/",
    "/tr/sat-tr/": "/tr/sat-sinavi-rehberi/",
    "/service/flight-ticket-tr/": "/tr/service/flight-ticket/",
    "/universiteler-eng/": "/en/universiteler/",
    "/ar/packages-ar/": "/ar/service-packages/",
    "/fa/packages-far/": "/fa/service-packages/",
    "/fr/packages-fr/": "/fr/forfaits-services/",
    "/ru/packages-ru/": "/ru/service-packages/",
    "/tr/packages-tr/": "/tr/hizmet-paketleri/",
}


def candidate_path(path: str, locale: str) -> str:
    if path in DISTINCT_ADDRESSES:
        return DISTINCT_ADDRESSES[path]
    parts = path.split("/")
    start = 2 if parts[1] in LANGUAGES else 1

    def strip_marker(match):
        alias, number = match.groups()
        return (number or "") if SUFFIX_LOCALE[alias.lower()] == locale else match[0]

    for index in range(start, len(parts)):
        decoded = unquote(parts[index])
        cleaned = SUFFIX.sub(strip_marker, decoded)
        if cleaned != decoded:
            parts[index] = quote(cleaned, safe="-_.!~*'()")
    candidate = "/".join(parts)
    return f"/{locale}{candidate}" if start == 1 and candidate != path else candidate


def propose_addresses(source: Path, pages: dict, original_paths: set[str]) -> tuple[dict[str, str], set[str]]:
    proposals = {}
    for path, route in pages.items():
        prefix = path.split("/")[1]
        locale = LANGUAGE_CORRECTIONS.get(path, prefix)
        if locale not in LANGUAGES:
            if not any(SUFFIX.search(part) for part in unquote(path).split("/")):
                continue
            source_html = html.parse(str(source / route["file"]), parser=html.HTMLParser(encoding="utf-8", no_network=True))
            locale = source_html.getroot().get("lang")
        if (target := candidate_path(path, locale)) != path:
            proposals[path] = target
    reserved = {path.rstrip("/") for path in original_paths | pages.keys()}
    counts = Counter(target.rstrip("/") for target in proposals.values())
    blocked = {path for path, target in proposals.items() if not available_page(target)
               or target.rstrip("/") in reserved or counts[target.rstrip("/")] > 1}
    return {path: target for path, target in proposals.items() if path not in blocked}, blocked


def audit_addresses(proposals: dict[str, str], output: Path):
    pace = RateLimit(12)
    status, headers, shell = retrieve("/legacy-seo-address-probe-20261210", pace)
    if (status != 200 or headers.get("X-FAS-Public-Migration") or headers.get("X-Public-Render")
            or b'<div id="root"></div>' not in shell):
        raise ValueError("Could not identify the unassigned staging application shell")

    def probe(item):
        path, target = item
        status, headers, body = retrieve(target, pace)
        if not 200 <= status < 500 or status == 429:
            raise ValueError(f"Could not confirm the proposed staging address: {target} ({status})")
        empty_shell = status == 200 and not headers.get("X-Public-Render") and body == shell
        available = (status == 404 or empty_shell) and not headers.get("X-FAS-Public-Migration")
        return path, {"target": target, "available": available, "status": status}

    with ThreadPoolExecutor(max_workers=8) as pool:
        observations = dict(pool.map(probe, sorted(proposals.items())))
    output.write_text(json.dumps(observations, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"checked": len(observations), "available": sum(row["available"] for row in observations.values()),
                      "occupied": {path: row for path, row in observations.items() if not row["available"]}}))


def read_address_audit(proposals: dict[str, str], audit_file: Path) -> dict[str, str]:
    rows = json.loads(audit_file.read_text(encoding="utf-8"))
    if {path: row["target"] for path, row in rows.items()} != proposals:
        raise ValueError("Address audit does not cover the exact current proposals")
    return {path: row["target"] for path, row in rows.items() if row["status"] in {200, 404} and row["available"] is True}


def mapped_url(value: str, paths: dict[str, str], *, absolute: bool = False, media: dict | None = None) -> str:
    parts = urlsplit(value)
    origin = f"{parts.scheme}://{parts.netloc}" if parts.scheme or parts.netloc else ""
    if origin not in {"", ORIGIN, STAGING} or not parts.path.startswith("/"):
        return value
    target = paths.get(parts.path)
    if target is None and media is not None and parts.path in media:
        target = parts.path
    if target is None:
        return value
    if absolute:
        return STAGING + urlunsplit(("", "", target, parts.query, parts.fragment))
    return urlunsplit(("", "", target, parts.query, parts.fragment))
