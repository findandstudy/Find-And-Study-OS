"""Prepare an exact-URL, read-only public site snapshot for the staging app.

Requires lxml on the offline import machine. The deployed app serves only
the compiled pages, permitted media, and allowlisted HTTP dispositions.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
import csv
import gzip
import hashlib
import html as escaping
import json
import re
from urllib.parse import quote, unquote, urljoin, urlsplit
from xml.etree.ElementTree import Element, SubElement, tostring

from lxml import html

from legacy_site_capture import ORIGIN, SOURCE_HOSTS, ASSET_MAX_BYTES, RateLimit, cache_name, fetch, priority, read_inventory

LANGUAGES = {"en", "tr", "fr", "ru", "az", "ar", "fa"}
NATIVE_PATTERN = re.compile(r"^/(api|assets|admin|staff|agent|student|institution|embed|uploads|university-onboarding(?:-setup)?)(/|$)", re.I)
MEDIA_PREFIX = "/wp-content/uploads/"
MEDIA_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".svg", ".ico", ".pdf"}
EXTERNAL_REDIRECT_HOSTS = {"portal.findandstudy.com", "www.dormbooking.com"}
# Destinations verified from the source inventory or the existing app.
CURATED_ALIASES = {
    "/agent-login/": "/en/login",
    "/bahcesehir-universitys/": "/bahcesehir-university-eng/",
    "/contact-us/": "/en/contact",
    "/contact/": "/en/contact",
    "/en/": "/",
    "/find-and-study-study-in-turkiye-guide-ar/": "/ar/study-in-turkiye-guide-ar/",
    "/find-and-study-study-in-turkiye-guide-fr/": "/fr/study-in-turkiye-guide-fr/",
    "/fr/antalya-bilim-university-fr/": "/fr/antalya-science-university-fr/",
    "/fr/belasian-state-university-fr/": "/fr/belarusian-state-university-fr/",
    "/how-to-apply/": "/apply-now/",
    "/istanbul-gelisim-universitesi-eng/": "/istanbul-gelisim-university-eng/",
    "/izmir-katip-study-eng/": "/izmir-katip-celebi-university-eng/",
    "/search-page/": "/en/programs",
    "/tr/istanbul-bilgi-universitesi-tr/": "/tr/istanbul-bilgi-university-tr/",
    "/why-turkey/": "/why-turkey-eng/",
}
NATIVE_TARGETS = {"/en/contact", "/en/programs", "/en/agency/apply", "/en/login"}

DROP_TAGS = {
    "script", "style", "noscript", "iframe", "object", "embed", "svg", "canvas", "template",
    "form", "input", "button", "textarea", "select", "label", "audio", "video", "source",
}
ALLOWED_TAGS = {
    "section", "article", "div", "p", "span", "a", "img", "figure", "figcaption", "blockquote", "br", "hr",
    "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "dl", "dt", "dd", "strong", "em", "b", "i",
    "u", "small", "sup", "sub", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
    "details", "summary", "time", "pre", "code", "address",
}
SAFE_ID = re.compile(r"^[\w\-:.]{1,120}$", re.UNICODE)
UPLOAD_DOCUMENT_CONSENT = re.compile(r"(?i)(acceptance[-_ ]letter|official[-_ ]letter|passport|redaksiyon)")
WORD_SPACE = re.compile(r"\s+")
BASE_CSS_PATH = "/legacy-site/theme.css"
BRAND_LOGO = "/wp-content/uploads/2026/07/find-and-study-4.png"
GENERIC_COVER = re.compile(r"(?i)(?:^find[-_ ]?and[-_ ]?study[-_ ]?\d*\.|logo|arkaplan|background|placeholder)")
OLD_FORM_FRAGMENT = re.compile(r"(?i)(?:^|[-_])(?:form|apply|application|basvuru|başvuru)(?:[-_]|$)")


def clean(value: str, maximum: int = 300) -> str:
    return WORD_SPACE.sub(" ", value or "").strip()[:maximum]


def escaped(value: str) -> str:
    return escaping.escape(value, quote=True)


def map_path(value: str) -> str:
    path = urlsplit(value).path or "/"
    if not path.startswith("/") or path.startswith("//"):
        raise ValueError("Unsafe public path")
    segments = [unquote(bit, errors="strict") for bit in path.split("/")]
    if any(bit in (".", "..") or re.search(r"[/\\\x00-\x1f\x7f]", bit) for bit in segments):
        raise ValueError("Saved URL has an ambiguous path")
    return "/".join(quote(bit, safe="-_.!~*'()") for bit in segments)


def path_language(path: str) -> str:
    locale = path.split("/")[1]
    return locale if locale in LANGUAGES else "en"


def captured(root: Path, row: dict) -> tuple[dict, bytes]:
    file = root / "source-pages" / cache_name(row["old_url"])
    try:
        meta = json.loads(file.with_suffix(".json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"status": "uncaptured"}, b""
    if meta["status"] != 200 or "text/html" not in meta.get("mime", ""):
        return meta, b""
    try:
        return meta, gzip.decompress(file.with_suffix(".html.gz").read_bytes())
    except FileNotFoundError:
        return meta, b""


@dataclass
class Page:
    path: str
    locale: str
    title: str
    heading: str
    description: str
    content: object
    indexable: bool
    lastmod: str = ""
    image: str = ""
    alternate_paths: dict[str, str] = field(default_factory=dict)
    image_paths: set[str] = field(default_factory=set)
    linked_paths: set[str] = field(default_factory=set)
    original_anchors: list[tuple[str, str]] = field(default_factory=list)
    forms: int = 0


def site_path(value: str, base: str) -> str | None:
    try:
        resolved = urlsplit(urljoin(base, value))
        if resolved.hostname not in SOURCE_HOSTS or resolved.scheme not in ("http", "https"):
            return None
        return map_path(resolved.path)
    except (ValueError, UnicodeError):
        return None


def safe_media_path(value: str, base: str, excluded: set[str]) -> str | None:
    path = site_path(value, base)
    if path is None or path in excluded or not path.startswith(MEDIA_PREFIX):
        return None
    ext = Path(unquote(path)).suffix.lower()
    if ext not in MEDIA_EXTENSIONS or (ext in {".pdf", ".jpg", ".jpeg", ".png"} and UPLOAD_DOCUMENT_CONSENT.search(unquote(path))):
        return None
    return path


def relevant_main(dom):
    candidates = dom.xpath(
        "//main//*[contains(concat(' ',normalize-space(@class),' '),' entry-content ')]"
        " | //article//*[contains(concat(' ',normalize-space(@class),' '),' entry-content ')]"
    )
    if candidates:
        winner = max(candidates, key=lambda node: len(node.text_content()))
        if len(clean(winner.text_content(), 160)) > 35:
            return winner
    for selector in ("//main", "//article", "//*[@id='Content']", "//body"):
        candidates = dom.xpath(selector)
        if candidates:
            return max(candidates, key=lambda node: len(node.text_content()))
    return None


def attribute_meta(dom, key, attr="name"):
    return str(dom.xpath(f"string((//head/meta[@{attr}=$key]/@content)[1])", key=key))


def inferred_locale(row, dom, path):
    candidates = [path_language(path) if path.split("/")[1] in LANGUAGES else "",
                  (row.get("lang") or "").lower(),
                  (dom.get("lang") or "").lower().split("-")[0],
                  attribute_meta(dom, "og:locale", "property").lower().split("_")[0]]
    return next((v for v in candidates if v in LANGUAGES), "en")


def choose_img(el, base, excluded):
    for name in ("data-src", "data-lazy-src", "data-original", "src"):
        if el.get(name):
            path = safe_media_path(el.get(name), base, excluded)
            if path:
                return path
    return None


def width_height(el, attrs):
    for name in ("width", "height"):
        value = el.get(name, "")
        if value.isdecimal() and 0 < int(value) <= 8000:
            attrs[name] = value


def sanitize_page(dom, row: dict, path: str, excluded: set[str]) -> Page | None:
    base = ORIGIN + path
    main = relevant_main(dom)
    if main is None:
        return None
    title = clean(dom.xpath("string(//head/title)"), 330)
    headings = dom.xpath("//h1[1]")
    heading = next((clean(h.text_content(), 180) for h in headings if clean(h.text_content())), "")
    heading = heading or clean(attribute_meta(dom, "og:title", "property"), 180) or title
    if not heading or not title:
        return None
    description = clean(attribute_meta(dom, "description") or attribute_meta(dom, "og:description", "property"), 420)
    robot = (attribute_meta(dom, "robots") + " " + attribute_meta(dom, "googlebot")).lower()
    lastmod = attribute_meta(dom, "article:modified_time", "property") or attribute_meta(dom, "article:published_time", "property")
    lastmod = lastmod[:10] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", lastmod[:10]) else ""
    page = Page(path, inferred_locale(row, dom, path), title, heading, description, main,
                "noindex" not in robot and "none" not in robot.split(), lastmod)
    page.image = safe_media_path(attribute_meta(dom, "og:image", "property"), base, excluded) or ""
    if page.image:
        page.image_paths.add(page.image)
    for link in dom.xpath("//head/link[@rel='alternate'][@hreflang][@href]"):
        lang = link.get("hreflang", "").split("-")[0].lower()
        if lang == "x":
            lang = "x-default"
        dest = site_path(link.get("href", ""), base)
        if dest and lang in LANGUAGES.union({"x-default"}):
            page.alternate_paths[lang] = dest
    page.forms = len(main.xpath(".//form"))
    menu = dom.xpath("//*[@id='menu' and not(self::ul)]")
    if not menu:
        menu = dom.xpath("//header//nav[.//a]")
    if menu:
        page.original_anchors = [(link.get("href"), clean(link.text_content(), 75))
                                 for link in menu[0].xpath(".//a[@href]") if clean(link.text_content())]
    seen_images = set()
    for el in list(main.iterdescendants()):
        if not isinstance(el.tag, str):
            if el.getparent() is not None:
                el.getparent().remove(el)
            continue
        if main not in el.iterancestors():
            continue
        tag = el.tag.lower()
        css = el.get("class", "").lower()
        if tag in DROP_TAGS or any(k in css.split() for k in ("cookie-law-info-bar", "elementor-hidden-desktop", "skip-link")):
            el.drop_tree()
            continue
        attrs = {}
        identifier = el.get("id", "")
        if identifier and SAFE_ID.fullmatch(identifier):
            attrs["id"] = identifier
        if tag == "h1":
            if clean(el.text_content(), 180).casefold() == heading.casefold():
                el.drop_tree()
                continue
            el.tag = tag = "h2"
        if tag == "a":
            href = el.get("href", "")
            if href:
                attrs["data-source-href"] = href
            else:
                el.drop_tag()
                continue
        elif tag == "img":
            src = choose_img(el, base, excluded)
            if not src or src in seen_images:
                el.drop_tree()
                continue
            seen_images.add(src)
            page.image_paths.add(src)
            attrs.update(src=src, alt=clean(el.get("alt", ""), 180), loading="lazy", decoding="async")
            width_height(el, attrs)
        elif tag in ("td", "th"):
            for key in ("colspan", "rowspan"):
                value = el.get(key, "")
                if value.isdecimal() and 1 < int(value) <= 30:
                    attrs[key] = value
        elif tag == "details":
            if el.get("open") is not None:
                attrs["open"] = "open"
        elif tag == "time":
            value = el.get("datetime", "")
            if 0 < len(value) <= 30:
                attrs["datetime"] = value
        if tag not in ALLOWED_TAGS:
            el.drop_tag()
            continue
        el.attrib.clear()
        el.attrib.update(attrs)
    main.attrib.clear()
    if not page.description:
        page.description = clean(main.text_content(), 300)
    useful = clean(main.text_content(), 550)
    if len(useful) < 30 and not page.image_paths:
        return None
    return page


def acceptable_asset(mime: str, body: bytes) -> str | None:
    if mime in ("image/jpeg", "image/jpg") and body.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if mime == "image/png" and body.startswith(b"\x89PNG\r\n\x1a\n"):
        return mime
    if mime == "image/gif" and body.startswith((b"GIF87a", b"GIF89a")):
        return mime
    if mime == "image/webp" and body.startswith(b"RIFF") and body[8:12] == b"WEBP":
        return mime
    if mime == "image/avif" and body[4:12] == b"ftypavif":
        return mime
    if mime in ("image/x-icon", "image/vnd.microsoft.icon") and body.startswith(b"\x00\x00\x01\x00"):
        return mime
    if mime == "image/svg+xml" and re.match(rb"\s*(?:<\?xml.*?\?>\s*)?<svg\b", body[:500], re.S):
        return mime
    if body.startswith(b"%PDF-") and mime == "application/pdf":
        return mime
    return None


def seal(root: Path, folder: str, extension: str, data: bytes) -> str:
    name = f"{folder}/{hashlib.sha256(data).hexdigest()}.{extension}"
    dest = root / name
    dest.parent.mkdir(exist_ok=True, parents=True)
    if not dest.is_file():
        swap = dest.with_suffix(f".{extension}.tmp")
        try:
            swap.write_bytes(data)
            swap.replace(dest)
        except FileNotFoundError:
            if not dest.is_file():
                raise
    return name


def asset_status(path, pace, root):
    index = root.parent / "asset-results"
    index.mkdir(exist_ok=True, parents=True)
    receipt = index / (cache_name(path) + ".json")
    if receipt.is_file():
        stored = json.loads(receipt.read_text(encoding="utf-8"))
        if stored.get("file") and (root / stored["file"]).is_file():
            return path, stored
    status, _final, headers, body = fetch(ORIGIN + path, pace, ASSET_MAX_BYTES)
    content_type = next((v for k, v in headers.items() if k.lower() == "content-type"), "").partition(";")[0].lower()
    mime = acceptable_asset(content_type, body) if status == 200 else None
    result = {"kind": "asset", "file": seal(root, "media", "bin", body), "type": mime} if mime else {"sourceStatus": status}
    receipt.write_text(json.dumps(result), encoding="utf-8")
    return path, result


def stage_locale(locale):
    return "tr" if locale == "az" else locale


def source_home_paths(pages):
    root = pages.get("/")
    if not root:
        return {}
    homes = {"en": "/"}
    for locale, path in root.alternate_paths.items():
        translated = pages.get(path)
        if (locale not in homes and translated and translated.locale == locale
                and translated.alternate_paths.get("en") == "/"):
            homes[locale] = path
    return homes


def topic_link(page: Page) -> str:
    locale = stage_locale(page.locale)
    url = page.path.lower()
    if any(word in url for word in ("become-an-agent", "agency", "acente-ol", "partner")):
        return f"/{locale}/agency/apply"
    if any(word in url for word in ("ambassador", "kampus-elci", "book-a-meeting", "appointment", "consult", "/contact")):
        return f"/{locale}/contact#contact-form"
    return f"/{locale}/programs"


LABELS = {
    "en": ("Home", "Programs", "Contact", "Apply", "Languages", "Explore"),
    "tr": ("Ana sayfa", "Programlar", "İletişim", "Başvur", "Diller", "Keşfet"),
    "ru": ("Главная", "Программы", "Контакты", "Подать заявку", "Языки", "Разделы"),
    "fr": ("Accueil", "Programmes", "Contact", "Candidater", "Langues", "Explorer"),
    "az": ("Ana səhifə", "Proqramlar", "Əlaqə", "Müraciət et", "Dillər", "Kəşf et"),
    "ar": ("الرئيسية", "البرامج", "اتصل بنا", "قدّم طلبًا", "اللغات", "استكشف"),
    "fa": ("صفحه اصلی", "برنامه‌ها", "تماس", "درخواست پذیرش", "زبان‌ها", "کاوش"),
}
LANG_LABELS = {"en": "English", "tr": "Türkçe", "fr": "Français", "ru": "Русский", "az": "Azərbaycanca", "ar": "العربية", "fa": "فارسی"}
LIVE_APP_LINK = {"apply.findandstudy.com", "portal.findandstudy.com"}
RESOURCE_COPY = {
    "en": ("Universities & Guides", "Universities", "Admissions and exam guides", "Other pages"),
    "tr": ("Üniversiteler ve Rehberler", "Üniversiteler", "Başvuru ve sınav rehberleri", "Diğer sayfalar"),
    "ru": ("Университеты и справочники", "Университеты", "Поступление и экзамены", "Другие страницы"),
    "fr": ("Universités et guides", "Universités", "Guides et examens", "Autres pages"),
    "az": ("Universitetlər və bələdçilər", "Universitetlər", "Qəbul və imtahan bələdçiləri", "Digər səhifələr"),
    "ar": ("الجامعات والأدلة", "الجامعات", "أدلة القبول والاختبارات", "صفحات أخرى"),
    "fa": ("دانشگاه‌ها و راهنماها", "دانشگاه‌ها", "راهنمای پذیرش و آزمون", "صفحه‌های دیگر"),
}
RESOURCE_GROUPS = ("universities", "guides", "other")
RESOURCE_TYPES = {
    "Üniversite": "universities",
    "Program": "universities",
    "Rehber": "guides",
    "Sınav": "guides",
    "Blog": "guides",
    "Haber": "guides",
}
PUBLIC_STYLE = """html{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#152547;background:#f4f7fd;line-height:1.6}
body{margin:0}*{box-sizing:border-box}a{color:#183b83}a:focus-visible,summary:focus-visible{outline:3px solid #5276c3;outline-offset:3px}
.shell{width:min(1180px,100% - 40px);margin:auto}.top{background:#fff;border-bottom:1px solid #dce4f2}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:12px 24px;min-height:76px;padding:12px 0}.brand{font-size:1.2rem;font-weight:750;text-decoration:none;white-space:nowrap}
.brand img{display:block;width:154px;height:42px;object-fit:contain}.menu{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}
.menu a,.languages a{text-decoration:none;font-weight:600}.more,.languages{position:relative}.more summary,.languages summary{cursor:pointer;font-weight:650}
.menu-list{position:absolute;z-index:2;inset-inline-start:0;top:calc(100% + 8px);width:max-content;max-width:min(360px,74vw);max-height:60vh;overflow:auto;padding:6px;background:white;border:1px solid #dce4f2;border-radius:10px;box-shadow:0 10px 24px #183b8320}
.menu-list a{display:block;padding:8px 10px;border-radius:5px;white-space:normal}.menu-list a:hover{background:#f4f7fd}.action{display:inline-block;background:#173b86;color:white;border-radius:9px;padding:9px 15px;text-decoration:none;font-weight:700}
.hero{padding:36px 0 25px}
.hero small{color:#566a8b}.hero h1{font-size:clamp(1.9rem,5vw,3.15rem);line-height:1.15;margin:8px 0 13px;max-width:30ch}.hero p{max-width:77ch;margin:0 0 15px;color:#40577b}
.hero-wrap{display:grid;grid-template-columns:3fr 2fr;gap:24px;align-items:center}.hero-photo{display:block;width:100%;height:auto;aspect-ratio:16/10;max-height:300px;object-fit:contain;border-radius:15px;background:#e8edf7}
.content{background:white;border:1px solid #dce4f2;border-radius:15px;padding:clamp(16px,4vw,38px);margin-bottom:28px;overflow-wrap:anywhere}
.content h2,.content h3,.content h4{color:#152a55;line-height:1.28;margin:1.2em 0 .5em}.content p{margin:.65em 0}
.content img{display:block;max-width:100%;height:auto;border-radius:8px;margin:.6rem auto}.content figure{margin:1rem auto}
.content table{display:block;overflow:auto;border-collapse:collapse;max-width:100%}.content td,.content th{border:1px solid #d8e0ef;padding:.48rem .65rem}
.content ul,.content ol{padding-inline-start:1.35rem}.content details{margin:.5rem 0}.footer{border-top:1px solid #dce4f2;background:white;padding:20px 0;margin-top:24px}
.footer .shell{display:flex;flex-wrap:wrap;gap:10px 20px}.foot-action{margin-top:24px}.skip{position:absolute;top:-100px}.skip:focus{top:10px;left:10px}
.resource-home{margin:0 0 26px}.resource-home h2{font-size:1.25rem;margin:0 0 10px;color:#152a55}
.resource-jump{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:0 0 20px}
.resource-jump a{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;background:#fff;border:1px solid #dce4f2;border-radius:10px;font-weight:650;text-decoration:none}
.resource-jump a:hover,.resource-list a:hover{background:#eef3fc;text-decoration:underline}
.resource-jump a::after{content:"›";font-size:1.35em;line-height:1}[dir=rtl] .resource-jump a::after{content:"‹"}
.resource-section{scroll-margin-block-start:20px}.resource-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));list-style:none;gap:3px 14px;padding:0!important}
.resource-list a{display:block;padding:7px 10px;border-radius:6px;text-decoration:none}
@media(max-width:640px){.resource-jump,.resource-list{grid-template-columns:1fr}.resource-jump{gap:6px}}
@media(max-width:700px){.shell{width:calc(100% - 24px)}.hero-wrap{display:block}.hero-photo{margin-top:14px}.bar{gap:8px 14px}.menu{font-size:.92rem}.languages .menu-list{inset-inline-start:auto;inset-inline-end:0}}
"""



def fragment_link(fragment, target: Page, current: Page, prefix: str) -> str | None:
    if not SAFE_ID.fullmatch(fragment):
        return prefix or None
    if target.forms and OLD_FORM_FRAGMENT.search(fragment):
        return topic_link(target)
    if fragment == "content" or target.content.xpath(".//*[@id=$fragment]", fragment=fragment):
        return prefix + "#" + fragment
    return prefix if target.path != current.path else None


def render_link(raw, p: Page, routes, pages, assets):
    if raw.startswith("#"):
        return fragment_link(unquote(raw[1:]), p, p, "")
    if raw.lower().startswith(("mailto:", "tel:")) and not re.search(r"[\r\n\x00]", raw):
        return raw if len(raw) < 260 else None
    try:
        dest = urlsplit(urljoin(ORIGIN + p.path, raw))
        if dest.scheme not in ("http", "https") or not dest.hostname or dest.username or dest.password or dest.port:
            return None
    except ValueError:
        return None
    if dest.hostname in LIVE_APP_LINK:
        return topic_link(p)
    if dest.hostname not in SOURCE_HOSTS:
        return dest.geturl() if dest.scheme == "https" else None
    try:
        path = map_path(dest.path)
    except (ValueError, UnicodeError):
        return None
    if path in assets:
        return path if "file" in assets[path] else None
    variant = path.rstrip("/") if path.endswith("/") else path + "/"
    path = path if path in routes or path in pages else variant
    route = routes.get(path)
    if route and route["kind"] == "redirect":
        target = route["target"]
        if urlsplit(target).hostname in LIVE_APP_LINK:
            return topic_link(p)
        path = target
        if path not in pages:
            return target
    if path in pages:
        return fragment_link(unquote(dest.fragment), pages[path], p, path)
    normalized = unquote(dest.path).lower()
    if any(x in normalized for x in ("apply", "başvuru", "basvuru", "/apply-now", "/register")):
        return topic_link(p)
    if any(x in normalized for x in ("/contact", "/iletisim", "book-a-meeting")):
        return f"/{stage_locale(p.locale)}/contact"
    return None


def page_language_menu(page, all_pages, homes):
    siblings = {}
    for locale, dest in page.alternate_paths.items():
        alt = all_pages.get(dest)
        if locale == "x-default":
            continue
        if alt and alt.locale == locale and (dest == page.path or alt.alternate_paths.get(page.locale) == page.path):
            siblings[locale] = dest
    siblings[page.locale] = page.path
    if "en" in siblings:
        siblings["x-default"] = siblings["en"]
    switcher = {locale: siblings.get(locale, homes.get(locale)) for locale in LABELS}
    return siblings, switcher


def resource_links(path, sections):
    return '<div class="resource-jump">' + "".join(
        f'<a href="{escaped(path)}#{section}">{escaped(label)}</a>' for section, label in sections
    ) + "</div>"


def make_resource_directories(pages, page_types, homes, occupied):
    grouped = defaultdict(lambda: defaultdict(list))
    for page in pages.values():
        if page.indexable and page.locale in homes and page.path != homes[page.locale]:
            group = RESOURCE_TYPES.get(page_types.get(page.path), "other")
            grouped[page.locale][group].append(page)

    paths = {locale: f"/{locale}/study-resources/" for locale in grouped}
    directories, shortcuts = {}, {}
    for locale, groups in grouped.items():
        path = paths[locale]
        if path in occupied or path.rstrip("/") in occupied:
            raise ValueError(f"Study resources conflicts with a legacy route: {path}")
        heading, *labels = RESOURCE_COPY[locale]
        sections = [(group, label) for group, label in zip(RESOURCE_GROUPS, labels) if groups[group]]
        groups_html = []
        for group, label in sections:
            links = "".join(
                f'<li><a href="{escaped(page.path)}">{escaped(page.heading)}</a></li>'
                for page in sorted(groups[group], key=lambda item: (item.heading.casefold(), item.path))
            )
            groups_html.append(
                f'<section class="resource-section" id="{group}" aria-labelledby="{group}-title">'
                f'<h2 id="{group}-title">{escaped(label)}</h2><ul class="resource-list">{links}</ul></section>'
            )
        body = html.fromstring("<div>" + resource_links("", sections) + "".join(groups_html) + "</div>")
        directories[path] = Page(path, locale, f"{heading} | Find And Study", heading, heading, body, False,
                                 alternate_paths=paths)
        shortcuts[locale] = sections
    return directories, paths, shortcuts


def page_menu(page: Page, menus, routes, pages, assets, home_path, resource_path):
    home, programs, contact, *_ = LABELS[page.locale]
    locale = stage_locale(page.locale)
    primary = [(home_path, home), (f"/{locale}/programs", programs),
               (f"/{locale}/contact", contact)]
    if resource_path:
        primary.insert(2, (resource_path, RESOURCE_COPY[page.locale][0]))
    extra = {}
    core = {path for path, _label in primary}
    for raw, label in menus.get(page.locale, []):
        relative = render_link(raw, page, routes, pages, assets)
        if (relative and relative.startswith("/") and not relative.startswith(MEDIA_PREFIX)
                and relative not in core):
            extra.setdefault(relative, label)
    return primary, extra.items()


def preferred_cover(page: Page, assets):
    def content_image(src: str) -> bool:
        return bool(assets.get(src, {}).get("file")) and not GENERIC_COVER.search(Path(unquote(src)).name)

    if content_image(page.image):
        return page.image, ""
    for image in page.content.xpath(".//img[@src][@width][@height]"):
        width, height = int(image.get("width")), int(image.get("height"))
        src = image.get("src")
        if width >= 650 and 1.2 <= width / height <= 2.7 and content_image(src):
            return src, image.get("alt", "")
    return "", ""


def render(page, menus, routes, pages, assets, homes, resource_paths, resource_shortcuts):
    home_path = homes.get(page.locale, "/")
    resource_path = resource_paths.get(page.locale)
    is_directory = page.path == resource_path
    cover, cover_alt = preferred_cover(page, assets)
    share_image = cover or (page.image if assets.get(page.image, {}).get("file") else "")
    brand = (f'<img src="{BRAND_LOGO}" alt="Find &amp; Study" width="154" height="42">'
             if assets.get(BRAND_LOGO, {}).get("file") else "Find &amp; Study")
    used_assets = set()
    for node in page.content.xpath(".//a[@data-source-href]"):
        raw = node.attrib.pop("data-source-href")
        href = render_link(raw, page, routes, pages, assets)
        if href:
            node.set("href", href)
            if href.startswith("https://"):
                node.set("rel", "noopener noreferrer")
            if href.startswith(MEDIA_PREFIX):
                used_assets.add(href)
            if href.startswith("/") and not href.startswith("//"):
                page.linked_paths.add(urlsplit(href).path)
        else:
            node.drop_tag()
    for node in page.content.xpath(".//img[@src]"):
        src = node.get("src")
        if not assets.get(src, {}).get("file"):
            node.drop_tree()
        else:
            used_assets.add(src)
    canonical = ORIGIN + page.path
    alternates, switcher = page_language_menu(page, pages, homes)
    nav, extra_nav = page_menu(page, menus, routes, pages, assets, home_path, resource_path)
    var_home, var_program, var_contact, var_cta, var_languages, var_explore = LABELS[page.locale]
    org_schema = {"@context": "https://schema.org", "@graph": [
        {"@type": "Organization", "@id": ORIGIN + "/#organization", "name": "Find And Study", "url": ORIGIN + "/"},
        {"@type": "WebPage", "@id": canonical + "#webpage", "url": canonical, "name": page.title,
         "description": page.description, "inLanguage": page.locale,
         "publisher": {"@id": ORIGIN + "/#organization"},
         **({"dateModified": page.lastmod} if page.lastmod else {})},
    ]}
    if share_image:
        used_assets.add(share_image)
        org_schema["@graph"][1]["image"] = ORIGIN + share_image
    schema = json.dumps(org_schema, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026")
    head_alternates = "".join(
        f'<link rel="alternate" hreflang="{lang}" href="{escaped(ORIGIN + path)}">'
        for lang, path in sorted(alternates.items()) if pages[path].indexable)
    locale_links = "".join(
        f'<a lang="{lang}" hreflang="{lang}" href="{escaped(path)}"{ " aria-current=\"page\"" if page.locale == lang else ""}>{escaped(LANG_LABELS[lang])}</a>'
        for lang, path in switcher.items() if path in pages)
    nav_links = "".join(f'<a href="{escaped(href)}">{escaped(label)}</a>' for href, label in nav)
    extra_links = "".join(f'<a href="{escaped(href)}">{escaped(label)}</a>' for href, label in extra_nav)
    site_menu = (f'<details class="more"><summary>{escaped(var_explore)}</summary><div class="menu-list">{extra_links}</div></details>'
                 if extra_links else "")
    og_image = f'<meta property="og:image" content="{escaped(ORIGIN + share_image)}">' if share_image else ""
    hero_image = (f'<img class="hero-photo" src="{escaped(cover)}" alt="{escaped(cover_alt)}" '
                  f'width="800" height="500" fetchpriority="high">' if cover else "")
    body = html.tostring(page.content, encoding="unicode", method="html", with_tail=False)
    home_resources = ""
    if resource_path and page.path == home_path:
        home_resources = (f'<section class="resource-home" aria-labelledby="home-resources">'
                          f'<h2 id="home-resources">{escaped(RESOURCE_COPY[page.locale][0])}</h2>'
                          + resource_links(resource_path, resource_shortcuts[page.locale]) + "</section>")
    introduction = f"<p>{escaped(page.description)}</p>" if not is_directory else ""
    direction = "rtl" if page.locale in {"ar", "fa"} else "ltr"
    call_to_action = topic_link(page)
    search_robots = "index,follow,max-image-preview:large" if page.indexable else "noindex,follow"
    return (f"""<!DOCTYPE html>
<html lang="{page.locale}" dir="{direction}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escaped(page.title)}</title>
<meta name="description" content="{escaped(page.description)}">
<meta name="robots" content="{search_robots}">
<link rel="canonical" href="{escaped(canonical)}">
{head_alternates}
<meta property="og:type" content="website">
<meta property="og:title" content="{escaped(page.title)}">
<meta property="og:description" content="{escaped(page.description)}">
<meta property="og:url" content="{escaped(canonical)}">
<meta property="og:site_name" content="Find And Study">
{og_image}
<meta name="twitter:card" content="{'summary_large_image' if cover else 'summary'}">
<link rel="stylesheet" href="{BASE_CSS_PATH}">
<script type="application/ld+json">{schema}</script>
</head>
<body>
<header class="top">
<div class="shell bar">
<a class="brand" href="{escaped(home_path)}">{brand}</a>
<nav class="menu" aria-label="{escaped(var_explore)}">{nav_links}{site_menu}</nav>
<details class="languages"><summary>{escaped(var_languages)}</summary><div class="menu-list">{locale_links}</div></details>
<a class="action" href="{escaped(call_to_action)}">{escaped(var_cta)}</a>
</div>
</header>
<main id="content" class="shell">
<div class="hero"><div class="{'hero-wrap' if hero_image else ''}"><div><h1>{escaped(page.heading)}</h1>{introduction}</div>{hero_image}</div></div>
{home_resources}
<div class="content">{body}<p class="foot-action"><a class="action" href="{escaped(call_to_action)}">{escaped(var_cta)}</a></p></div>
</main>
<footer class="footer"><div class="shell"><a href="{escaped(home_path)}">Find &amp; Study</a><a href="/{stage_locale(page.locale)}/programs">{escaped(var_program)}</a><a href="/{stage_locale(page.locale)}/contact">{escaped(var_contact)}</a></div></footer>
</body>
</html>""").encode("utf-8"), alternates, used_assets


def make_urlset(entries):
    ns="http://www.sitemaps.org/schemas/sitemap/0.9"
    tree=Element("urlset", {"xmlns":ns, "xmlns:xhtml":"http://www.w3.org/1999/xhtml",
                           "xmlns:image":"http://www.google.com/schemas/sitemap-image/1.1"})
    for page, alternate, assets in entries:
        url=SubElement(tree, "url")
        SubElement(url, "loc").text=ORIGIN + page.path
        if page.lastmod:
            SubElement(url, "lastmod").text=page.lastmod
        for lang, path in sorted(alternate.items()):
            SubElement(url, "xhtml:link", rel="alternate", hreflang=lang, href=ORIGIN + path)
        for path in sorted(assets):
            if Path(unquote(path)).suffix.lower() != ".pdf":
                SubElement(SubElement(url, "image:image"), "image:loc").text=ORIGIN + path
    return tostring(tree, encoding="utf-8", xml_declaration=True)


def make_discovery(root, groups, routes):
    idx=Element("sitemapindex", {"xmlns":"http://www.sitemaps.org/schemas/sitemap/0.9"})
    for locale, entries in sorted(groups.items()):
        path=f"/sitemaps/legacy-{locale}.xml"
        SubElement(SubElement(idx, "sitemap"), "loc").text=ORIGIN + path
        routes[path] = {"kind": "sitemap", "type": "application/xml",
                        "file": seal(root, "discovery", "xml", make_urlset(entries))}
    both = {"kind":"sitemap", "type":"application/xml",
            "file":seal(root, "discovery", "xml", tostring(idx, encoding="utf-8", xml_declaration=True))}
    routes["/sitemap.xml"] = both
    routes["/sitemap_index.xml"] = both


def private_or_application(row, path):
    if NATIVE_PATTERN.match(path):
        return "native"
    if row.get("http") == "410" and (path in {"/404/", "/en/41d0128d98/istanbul/"} or path.startswith(MEDIA_PREFIX) or re.search(r"(?i)(test|demo|(^|/)wp-|cart|checkout|account|deneme|odeme|sepet|xyz|yanlis)", path)):
        return "gone"
    return None


def build(rows, source_root, output, media_rate, upper):
    if upper:
        rows = rows[:upper]
    output.mkdir(exist_ok=True, parents=True)
    excluded = {map_path(r["old_url"]) for r in rows if private_or_application(r, map_path(r["old_url"])) == "gone"}
    routes, dispositions, pages, unconfirmed = {}, {}, {}, []
    page_types = {}
    images = {BRAND_LOGO}
    asset_aliases = {}
    details = {}
    for row in rows:
        old = map_path(row["old_url"])
        forced = private_or_application(row, old)
        meta, body = captured(source_root, row)
        state = meta["status"]
        details[old] = {"sourceStatus": state, "sourceFinal": meta.get("final"), "locale": row.get("lang") or path_language(old).upper()}
        if forced == "native":
            dispositions[old] = ("native", old, "Existing staging application route")
            continue
        if forced == "gone":
            routes[old] = {"kind":"gone"}
            dispositions[old] = ("410", "", "Retired administrative, test or sensitive resource")
            continue
        if old.startswith(MEDIA_PREFIX):
            path = safe_media_path(old, ORIGIN, excluded)
            if path:
                images.add(path)
                dispositions[old] = ("asset", old, "Public media kept on its original path")
            else:
                dispositions[old] = ("review", "", "Asset requires source review")
            continue
        if state == "excluded_private_or_application":
            dispositions[old] = ("410", "", "Legacy account or transaction route")
            routes[old] = {"kind":"gone"}
            continue
        if not body:
            if state == 200 and (meta.get("mime", "").startswith("image/")
                                 or meta.get("mime", "").startswith("application/pdf")):
                verified_media = safe_media_path(meta.get("final", ""), ORIGIN, excluded)
                if verified_media and verified_media != old:
                    asset_aliases[old] = verified_media
                    images.add(verified_media)
                    continue
            target = urlsplit(row.get("new_url") or "")
            replacement = CURATED_ALIASES.get(old)
            if state in (301, 302, 307, 308) and replacement in NATIVE_TARGETS:
                routes[old] = {"kind": "redirect", "target": replacement}
                dispositions[old] = ("301", replacement, "Verified application replacement for a legacy external link")
            elif state in (301, 302, 307, 308) and target.scheme == "https" and target.hostname in EXTERNAL_REDIRECT_HOSTS:
                routes[old] = {"kind": "redirect", "target": target.geturl()}
                dispositions[old] = ("301", target.geturl(), "Existing external service")
            else:
                unconfirmed.append((old, state))
            continue
        try:
            final = map_path(meta.get("final") or old)
            dom = html.fromstring(body, parser=html.HTMLParser(encoding="utf-8", no_network=True))
            page = sanitize_page(dom, row, final, excluded)
        except (ValueError, UnicodeError):
            page = None
        if page is None or NATIVE_PATTERN.match(final):
            unconfirmed.append((old, "content unavailable"))
            continue
        if final not in pages or final == old:
            pages[final] = page
            page_types[final] = row.get("type") or page_types.get(final)
        if final != old:
            routes[old] = {"kind":"redirect", "target":final}
            dispositions[old] = ("301", final, "Verified source redirect")
        else:
            dispositions[old] = ("200", old, "Original page and URL preserved")
    for page in pages.values():
        images.update(page.image_paths)
        for node in page.content.xpath(".//a[@data-source-href]"):
            path = safe_media_path(node.get("data-source-href", ""), ORIGIN+page.path, excluded)
            if path:
                images.add(path)
    homes = source_home_paths(pages)
    all_anchors = {locale: pages[path].original_anchors for locale, path in homes.items()}
    for old,state in unconfirmed:
        if old + "/" in pages or (old.endswith("/") and old.rstrip("/") in pages):
            final = old + "/" if old + "/" in pages else old.rstrip("/")
            routes[old] = {"kind":"redirect","target":final}
            dispositions[old] = ("301",final,"Canonical trailing-slash variant")
        else:
            chosen = CURATED_ALIASES.get(old)
            if chosen and (chosen in pages or chosen in NATIVE_TARGETS) and state in (301, 302, 404, 410):
                routes[old] = {"kind":"redirect", "target":chosen}
                dispositions[old] = ("301",chosen,"Verified equivalent page or existing application route")
            elif state in (404, 410):
                routes[old] = {"kind":"not-found" if state==404 else "gone"}
                dispositions[old] = (str(state),"","Unavailable on WordPress, with no equivalent page confirmed")
            else:
                routes[old] = {"kind":"not-found"}
                dispositions[old] = ("review","",f"Source {state}")
    for locale, target in homes.items():
        for home_alias in (f"/{locale}", f"/{locale}/"):
            if home_alias not in pages and home_alias not in routes:
                routes[home_alias] = {"kind": "redirect", "target": target}
    originals = list(pages)
    for key in originals:
        if key == "/":
            continue
        alternative = key.rstrip("/") if key.endswith("/") else key + "/"
        if alternative not in pages and alternative not in routes and not NATIVE_PATTERN.match(alternative):
            routes[alternative] = {"kind":"redirect", "target": key}
    prioritized_images = list(dict.fromkeys([p.image for p in pages.values() if p.image] + sorted(images)))
    assets = {}
    pace = RateLimit(media_rate)
    with ThreadPoolExecutor(max_workers=8) as pool:
        work = partial(asset_status, pace=pace, root=output)
        for i, (path, result) in enumerate(pool.map(work, prioritized_images), 1):
            assets[path] = result
            if "file" in result:
                routes[path] = result
            if i % 100 == 0 or i == len(prioritized_images):
                print(f"Assets {i}/{len(prioritized_images)}", flush=True)
    for old, target in asset_aliases.items():
        if assets.get(target, {}).get("file"):
            routes[old] = {"kind": "redirect", "target": target}
            dispositions[old] = ("301", target, "Verified WordPress attachment redirect")
        else:
            routes[old] = {"kind": "not-found"}
            dispositions[old] = ("review", "", "Attachment destination could not be restored")
    for path, (status, _target, note) in list(dispositions.items()):
        if status == "asset" and not assets.get(path, {}).get("file"):
            source_status = assets.get(path, {}).get("sourceStatus")
            routes[path] = {"kind":"not-found"}
            label = "404" if source_status == 404 else "review"
            dispositions[path] = (label, "", f"Asset missing from source ({source_status})")
    directories, resource_paths, resource_shortcuts = make_resource_directories(
        pages, page_types, homes, set(pages) | set(routes) | set(details),
    )
    pages.update(directories)
    for path in directories:
        routes[path.rstrip("/")] = {"kind": "redirect", "target": path}
    discovery = defaultdict(list)
    per_page = {}
    for p in pages.values():
        html_bytes, alternate, media = render(
            p, all_anchors, routes, pages, assets, homes, resource_paths, resource_shortcuts,
        )
        routes[p.path] = {"kind":"page","type":"text/html","file":seal(output,"pages","html",html_bytes)}
        if p.indexable:
            discovery[p.locale].append((p, {lang:dest for lang,dest in alternate.items() if pages[dest].indexable}, media))
        per_page[p.path] = {"locale":p.locale, "title":p.title, "indexable":p.indexable, "links":len(p.linked_paths),
                            "media":len(media), "formsRoutedToNative":p.forms}
    make_discovery(output, discovery, routes)
    routes[BASE_CSS_PATH] = {"kind":"style", "type":"text/css","file":seal(output,"style","css",PUBLIC_STYLE.encode("utf-8"))}
    summary = {
        "urlsInInventory":len(rows), "publishedPages":len(pages) - len(directories), "resourceDirectories":len(directories),
        "indexablePages":sum(p.indexable for p in pages.values()),
        "dispositions":dict(Counter(result[0] for result in dispositions.values())),
        "mediaCopied":sum("file" in entry for entry in assets.values()),
        "mediaSourceExceptions":dict(Counter(str(entry.get("sourceStatus")) for entry in assets.values() if "file" not in entry)),
        "formSourcesRoutedToNative":sum(p.forms for p in pages.values()),
        "pagesByLanguage":dict(Counter(p.locale for path,p in pages.items() if path not in directories)),
    }
    (output / "routes.json").write_text(json.dumps({"version":1,"inventoryCount":len(rows),"localeHomes":homes,"resourceDirectories":resource_paths,"routes":routes},ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    audit = output.parent / "reports"
    audit.mkdir(exist_ok=True, parents=True)
    with (audit / "url-gecis-haritasi.csv").open("w", encoding="utf-8-sig", newline="") as fp:
        writer = csv.writer(fp)
        writer.writerow(["Eski URL","Staging Kararı","Hedef URL","Dil","Kaynak HTTP","Not"])
        for row in rows:
            path = map_path(row["old_url"])
            status, target, note = dispositions[path]
            writer.writerow([row["old_url"],status,ORIGIN+target if target.startswith("/") else target,
                             (pages[path].locale.upper() if path in pages else details[path]["locale"]),details[path]["sourceStatus"],note])
    (audit / "inventory-summary.json").write_text(json.dumps(summary, indent=2,ensure_ascii=False),encoding="utf-8")
    (audit / "page-audit.json").write_text(json.dumps(per_page,ensure_ascii=False,separators=(",", ":")),encoding="utf-8")
    (audit / "media-exceptions.json").write_text(json.dumps({path:v for path,v in assets.items() if "file" not in v},ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory",type=Path)
    parser.add_argument("capture",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--rate",type=float,default=4)
    parser.add_argument("--sample",type=int,default=0)
    args=parser.parse_args()
    if not 0 < args.rate <= 6:
        parser.error("Asset rate must be between 0 and 6 requests per second")
    rows=sorted(read_inventory(args.inventory), key=priority, reverse=True)
    build(rows,args.capture,args.output,args.rate,args.sample)


if __name__=="__main__":
    main()
