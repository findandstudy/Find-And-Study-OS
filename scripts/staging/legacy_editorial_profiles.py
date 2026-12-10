"""Bind archived editorial content to the staging article and service views."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

from lxml import html

from legacy_catalogue_profiles import catalogue_scope
from legacy_site_prepare import clean
from legacy_university_profiles import LANGUAGE_SUFFIX


BLOG_INDEX = re.compile(r"^/(?:[a-z]{2}/)?(?:blog(?:-(?:tr|fr|ru))?|category/blog(?:-(?:tr|fr|ru)(?:-2)?)?(?:/page/[1-9][0-9]*)?)/$")
BLOG_TAXONOMY = re.compile(r"^/(?:[a-z]{2}/)?(?:category|tag)/[^/]+(?:/page/[1-9][0-9]*)?/$")
SERVICE_INDEX = re.compile(r"^/(?:[a-z]{2}/)?(?:service-category/services(?:-(?:en|ar|az|fa|fr|ru|tr)|1)?|urun-kategori/services)/$")
SERVICE_DETAILS = {
    "airport-transfer", "equivalency-application", "health-insurance", "money-transfer",
    "opening-a-bank-account", "sim-card", "translation-notary", "flight-ticket",
}
PRODUCT_SERVICES = {
    "airport-transfer": "airport-transfer",
    "health-insurance": "health-insurance",
    "official-university-recognition-certificate-for-graduate-programs": "university-recognition",
    "sim-card": "sim-card",
    "translation-service": "translation-notary",
}
TOOL_TEXT = re.compile(
    r"^(?:add to (?:cart|basket)|related products|book(?:ing)? and pay|book & pay|"
    r"rezervasyon yap\s*(?:&|ve)\s*öde|sepet[e]? ekle|leave a reply|bir yanıt yazın)$", re.I,
)
META_ASIDE = ("comments", "respond", "secondary", "sidebar")
CONTACT_TITLES = {"contact", "iletişim", "əlaqə", "связаться с", "контакты", "مخاطب", "تماس", "اتصال", "اتصل", "اتصل بنا", "تواصل معنا"}
TURKISH_ROOT_CONTENT = {
    "/baskent-universitesi-ingilizce-programlar-2026-rehberi/",
    "/baskent-universitesi-ingilizce-programlar-2026-rehberi-2/",
    "/halic-universitesi-2026-basvuru-ve-kampus-rehberi/",
    "/halic-universitesi-2026-basvuru-ve-kampus-rehberi-3/",
    "/istanbul-aydin-universitesi-2026-2027-uluslararasi-ogrenci-basvuru-rehberi/",
    "/selcuk-universitesi-bolumleri-ingilizce-programlar-ve-ucretler/",
    "/service/flight-ticket-tr/",
    "/category/genel/",
    "/tag/gne-enerjisi/",
    "/tag/karbon-ayak-izi/",
}


def editorial_scope(path: str, category: str) -> tuple[str, str | None] | None:
    if category in {"Blog", "Haber"}:
        return "blog", None
    if category in {"Rehber", "Sınav", "Program"}:
        return "guide", None
    if category not in {"Hizmet", "Hub/Kategori"}:
        return None
    if BLOG_INDEX.fullmatch(path) or BLOG_TAXONOMY.fullmatch(path):
        return "blog-index", None
    if SERVICE_INDEX.fullmatch(path):
        return "service", "services"
    parts = unquote(path).strip("/").split("/")
    stem = LANGUAGE_SUFFIX.sub("", parts[-1])
    if stem == "packages" and len(parts) <= 2:
        return "service", "packages"
    if parts[-2:-1] == ["urun"] and stem in PRODUCT_SERVICES:
        return "service", PRODUCT_SERVICES[stem]
    if parts[-2:-1] == ["service"] and stem in SERVICE_DETAILS:
        return "service", stem
    return None


def page_document(path: Path):
    return html.parse(str(path), parser=html.HTMLParser(encoding="utf-8", no_network=True))


def page_heading(document, path: str, kind: str) -> str:
    if kind == "blog-index" and BLOG_INDEX.fullmatch(path):
        return "Blog"
    if kind == "service" and "/urun/" in path:
        product = clean(document.xpath("string(//main//h2[1])"), 180)
        if product:
            return product
    return clean(document.xpath("string(//main//h1)"), 180)


def editorial_metadata(source: Path, pages: dict, types: dict) -> dict[str, dict]:
    scopes = {}
    for path in pages:
        category = types.get(path, "")
        if not catalogue_scope(path, category):
            if scope := editorial_scope(path, category):
                scopes[path] = scope

    @lru_cache(maxsize=256)
    def entry(path: str) -> tuple[str, dict]:
        doc = page_document(source / pages[path]["file"])
        info = {
            "path": path,
            "title": page_heading(doc, path, scopes.get(path, ("page", None))[0]),
            "excerpt": clean(doc.xpath('string(//head/meta[@name="description"]/@content)'), 400),
        }
        image = doc.xpath('string(//main//img[@class="hero-photo"]/@src)')
        if image:
            info["image"] = image
        return ("tr" if path in TURKISH_ROOT_CONTENT else doc.getroot().get("lang")), info

    # Select the original service detail ahead of any separate shop URL.
    service_menus: dict[str, dict[str, dict]] = {}
    directory_by_locale: dict[str, str] = {}
    for path, (kind, slug) in scopes.items():
        if kind == "service" and slug != "services":
            locale, info = entry(path)
            menu = service_menus.setdefault(locale, {})
            if slug not in menu or "/service/" in path:
                menu[slug] = info
        elif kind == "blog-index" and BLOG_INDEX.fullmatch(path) and "/page/" not in path:
            locale, _ = entry(path)
            if locale not in directory_by_locale or "/category/" not in path:
                directory_by_locale[locale] = path

    profiles: dict[str, dict] = {}
    for path, (kind, slug) in scopes.items():
        locale, info = entry(path)
        profile = {"kind": kind, "heading": info["title"]}
        if path in TURKISH_ROOT_CONTENT:
            profile["displayLocale"] = locale
        if kind in {"blog", "guide"}:
            if directory := directory_by_locale.get(locale):
                profile["articleDirectory"] = directory
        elif kind == "blog-index" or slug == "services":
            doc = page_document(source / pages[path]["file"])
            links, pagination, seen = [], [], {path}
            for anchor in doc.xpath('//main/div[@class="content"]//a[@href]'):
                dest = urlsplit(anchor.get("href"))
                target = dest.path
                if dest.netloc or dest.scheme or dest.fragment or target in seen or target not in pages:
                    continue
                target_kind, target_slug = scopes.get(target, ("", None))
                if kind == "blog-index":
                    if target_kind == "blog-index" and target.split("/page/")[0].rstrip("/") == path.split("/page/")[0].rstrip("/"):
                        pagination.append({**entry(target)[1], "title": clean(anchor.text_content(), 80) or "Blog"})
                    elif (target_kind in {"blog", "guide"} or catalogue_scope(target, types.get(target, ""))
                          or not target_kind and anchor.xpath("ancestor::h2 | ancestor::h3 | ancestor::h4")):
                        links.append(entry(target)[1])
                    else:
                        continue
                elif target_kind == "service" and target_slug != "services":
                    links.append(entry(target)[1])
                else:
                    continue
                seen.add(target)
            if kind == "blog-index":
                profile["blogIndex"] = {"posts": links[:80], "pages": pagination[:20]}
            else:
                profile["service"] = {
                    "slug": slug, "links": (links or list(service_menus.get(locale, {}).values()))[:24],
                }
        else:
            menu = {**service_menus.get(locale, {}), slug: info}
            profile["service"] = {"slug": slug, "links": list(menu.values())[:24]}
        profiles[path] = profile
    return profiles


def clean_editorial_body(content, path: str, kind: str, heading: str, cover: dict | None):
    if "/urun/" in path:
        description = content.xpath('.//*[@id="tab-description"]')
        if description and clean(description[0].text_content(), 120):
            content = description[0]
    else:
        posts = content.xpath('.//article[starts-with(@id, "post-")]')
        if len(posts) == 1:
            content = posts[0]

    if kind == "service":
        for title in content.xpath(".//h4"):
            if content not in title.iterancestors() or clean(title.text_content()).casefold().replace("\u0307", "") not in CONTACT_TITLES:
                continue
            candidates = list(title.iterancestors())[:3]
            for block in candidates:
                if block is content or block.xpath(".//h1 | .//h2 | .//h3"):
                    break
                if block.xpath('.//a[starts-with(@href,"tel:") or starts-with(@href,"mailto:") or contains(@href,"/packages")]'):
                    block.drop_tree()
                    break

    for node in list(content.iterdescendants()):
        if content not in node.iterancestors():
            continue
        identifier = node.get("id", "")
        if identifier in META_ASIDE or identifier.startswith(("menu-right-services", "menu-services-menu")):
            node.drop_tree()
        elif node.tag == "img" and cover and node.get("src") == cover["src"]:
            node.drop_tree()
        elif node.tag in {"h2", "h3"} and not identifier and clean(node.text_content(), 180).casefold() == heading.casefold():
            node.drop_tree()
        elif node.tag in {"a", "p", "h3"} and TOOL_TEXT.fullmatch(clean(node.text_content(), 100)):
            node.drop_tree()
    return content
