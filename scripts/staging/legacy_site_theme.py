"""Use the built staging site shell for the already verified additions."""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit

from lxml import html

from legacy_site_additions import available_page, load_manifest
from legacy_site_addresses import LANGUAGE_CORRECTIONS, audit_addresses, mapped_url, propose_addresses, read_address_audit
from legacy_site_capture import RateLimit, priority, read_inventory
from legacy_site_prepare import LANGUAGES, ORIGIN, clean, map_path, seal, stage_locale
from legacy_site_seo import ImportedPageLanguages, RenderedPageSeo, SourcePageSeo, normalize, review_rendered_pages
from legacy_site_verify import NATIVE_LINKS, STAGING, retrieve
from legacy_university_profiles import CATALOGUE_KEY, match_universities, profile_text, recover_overview
from legacy_catalogue_profiles import catalogue_copy, catalogue_scope, read_location_keys
from legacy_editorial_profiles import clean_editorial_body, editorial_metadata
from legacy_priority_editorial import prepare_priority_article, select_priority_articles
from legacy_priority_layout import redesign_reading_article, refresh_reading_outline, style_reading_body
from legacy_public_evidence import ProgrammeSources, enrich_document, read_reviews


NONCE = "__FAS_LEGACY_PAGE_NONCE__"
ASSET = re.compile(r"/assets/[A-Za-z0-9_.-]+\.(?:js|css)\Z")
MEDIA = re.compile(r"/legacy-site/media/[a-f0-9]{64}\Z")
READING_BANNER = "/images/about-reference/page-banner-reading-v1.webp"
PAGE_BANNER = "/images/about-reference/page-banner.png"
THEMES = {"Üniversite": "university", "Program": "guide", "Rehber": "guide",
          "Sınav": "guide", "Blog": "guide", "Haber": "guide"}
DIRECTORY_PATHS = {locale: f"/{locale}/study-resources/" for locale in ("en", "tr")}
EDIT_LINK_TARGETS = NATIVE_LINKS | {
    "/en/blog", "/en/countries", "/en/services", "/en/airport-transfer",
    "/tr/blog", "/tr/countries", "/tr/services",
}


def parse(file: Path):
    return html.parse(str(file), parser=html.HTMLParser(encoding="utf-8", no_network=True))


def add(parent, tag, text=None, **attributes):
    child = html.Element(tag, attrib=attributes)
    child.text = text
    parent.append(child)
    return child


def native_shell(dist: Path):
    document = parse(dist / "index.html").getroot()
    head = document.find("head")
    if head is None or len(document.xpath('//*[@id="root"]')) != 1:
        raise ValueError("Unexpected staging frontend shell")
    module = document.xpath('//script[@type="module"]/@src')
    if len(module) != 1 or not ASSET.fullmatch(module[0]) or not (dist / module[0][1:]).is_file():
        raise ValueError("Staging application bundle is missing")

    # Include the imported page's existing template styles in the HTML fallback.
    build = json.loads((dist / ".vite" / "manifest.json").read_text(encoding="utf-8"))
    stylesheet_paths = set(document.xpath('//link[@rel="stylesheet"]/@href'))
    visited = set()

    def collect(entry):
        if entry in visited:
            return
        visited.add(entry)
        item = build[entry]
        stylesheet_paths.update("/" + path for path in item.get("css", []))
        for dependency in item.get("imports", []):
            collect(dependency)

    entry = "src/pages/public/ImportedPublicPage.tsx"
    if entry not in build:
        # Vite uses a chunk key when a lazy page shares exports with its children.
        chunks = [key for key, item in build.items()
                  if re.fullmatch(r"assets/ImportedPublicPage-[A-Za-z0-9_-]+\.js", item.get("file", ""))]
        if len(chunks) != 1:
            raise ValueError("The imported page entry is missing from the staging asset manifest")
        entry = chunks[0]
    collect(entry)
    for path in sorted(stylesheet_paths):
        if not ASSET.fullmatch(path) or not (dist / path[1:]).is_file():
            raise ValueError(f"Staging stylesheet is missing: {path}")
        if not head.xpath('link[@rel="stylesheet" and @href=$path]', path=path):
            add(head, "link", rel="stylesheet", href=path)

    for node in list(head):
        name, prop, rel = node.get("name", ""), node.get("property", ""), node.get("rel", "")
        if (node.tag == "title" or rel in {"canonical", "alternate"} or prop.startswith("og:")
                or name.startswith("twitter:") or name in {"description", "robots"}):
            head.remove(node)
    add(head, "meta", name="robots", content="noindex, nofollow, noarchive")
    add(head, "meta", name="csp-nonce", content=NONCE)
    for script in document.xpath("//script"):
        script.set("nonce", NONCE)
    return document


def remap_editorial(editorial: dict | None, paths: dict[str, str]) -> dict | None:
    if not editorial:
        return None
    editorial = deepcopy(editorial)
    if directory := editorial.get("articleDirectory"):
        editorial["articleDirectory"] = mapped_url(directory, paths)
    blog = editorial.get("blogIndex", {})
    service = editorial.get("service", {})
    for item in [*blog.get("posts", []), *blog.get("pages", []), *service.get("links", [])]:
        item["path"] = mapped_url(item["path"], paths)
    return editorial


def add_prose(content, paragraphs: list[str]):
    for index, paragraph in enumerate(paragraphs):
        node = html.Element("p")
        node.text = paragraph
        content.insert(index, node)


def read_edits(addresses: set[str]) -> dict:
    data = json.loads(Path(__file__).with_name("legacy_site_seo_copy.json").read_text(encoding="utf-8"))
    edits = {map_path(path): edit for path, edit in data.items() if map_path(path) in addresses}
    for path, edit in edits.items():
        for _, target in edit.get("links", []):
            if target not in addresses and target not in EDIT_LINK_TARGETS:
                raise ValueError(f"Unverified editorial link on {path}: {target}")
    return edits


def compose_page(template, original, path: str, kind: str, languages: ImportedPageLanguages, assets: dict,
                 edit: dict,
                 catalogue_key: str | None = None, catalogue_scope_fields: dict | None = None,
                 editorial: dict | None = None, priority_article: bool = False):
    old = original.getroot()
    heading = old.xpath("string(//main//h1)").strip()
    original_canonical = old.xpath('string(//link[@rel="canonical"]/@href)')
    body_nodes = old.xpath('//main/div[@class="content"]')
    if not heading or original_canonical != ORIGIN + path or len(body_nodes) != 1:
        raise ValueError(f"Missing source metadata or content: {path}")
    paths = languages.addresses
    locale = languages.sources[path].locale
    target = paths[path]
    canonical = STAGING + target
    editorial = remap_editorial(editorial, paths)
    if editorial:
        heading = editorial["heading"] or heading
    heading = edit.get("heading", heading)
    overview = edit.get("overview", [])
    title = edit.get("title", old.xpath("string(//head/title)"))
    original_description = old.xpath('string(//head/meta[@name="description"]/@content)')
    description = edit.get("description", original_description)

    document = deepcopy(template)
    document.set("lang", locale)
    document.set("dir", "rtl" if locale in {"ar", "fa"} else "ltr")
    head = document.find("head")
    add(head, "title", title)
    add(head, "meta", name="description", content=description)
    for node in old.xpath('//head/meta[starts-with(@name,"twitter:")] | //head/meta[starts-with(@property,"og:")]'):
        copied = deepcopy(node)
        if copied.get("property") == "og:url":
            copied.set("content", canonical)
        elif "title" in edit and (copied.get("property") == "og:title" or copied.get("name") == "twitter:title"):
            copied.set("content", title)
        elif "description" in edit and (copied.get("property") == "og:description" or copied.get("name") == "twitter:description"):
            copied.set("content", description)
        elif copied.get("property") == "og:image" or copied.get("name") == "twitter:image":
            copied.set("content", mapped_url(copied.get("content", ""), paths, absolute=True, media=assets))
        head.append(copied)
    add(head, "link", rel="canonical", href=canonical)
    alternates, language_review = languages.language_links(path)
    for language, alternate in sorted(alternates.items()):
        add(head, "link", rel="alternate", hreflang=language, href=STAGING + alternate)
    if "en" in alternates and len(alternates) > 1:
        add(head, "link", rel="alternate", hreflang="x-default", href=STAGING + alternates["en"])
    for schema in old.xpath('//head/script[@type="application/ld+json"]'):
        data = json.loads(schema.text)
        for item in data.get("@graph", []):
            if item.get("@type") == "WebPage":
                item.update({"@id": canonical + "#webpage", "url": canonical, "inLanguage": locale})
                if "title" in edit:
                    item["name"] = title
                if "description" in edit:
                    item["description"] = description
                if isinstance(item.get("image"), str):
                    item["image"] = mapped_url(item["image"], paths, absolute=True, media=assets)
        node = add(head, "script", json_for_html(data), type="application/ld+json", nonce=NONCE)
        node.set("data-public-json-ld", "staging-import")

    content = body_nodes[0]
    for anchor in content.xpath(".//a[@href]"):
        anchor.set("href", mapped_url(anchor.get("href"), paths))
    action = None
    for footer in content.xpath('./p[@class="foot-action"]'):
        href = footer.xpath("string(./a/@href)")
        if href.startswith("/") and not href.startswith("//"):
            action = {"href": href, "label": footer.text_content().strip()}
        content.remove(footer)
    if old.get("lang") != locale == "tr" and action and action["href"] == "/en/programs":
        action = {"href": "/tr/programs", "label": "Programları inceleyin"}
    media = old.xpath('//img[@class="hero-photo"]')
    cover = {"src": media[0].get("src"), "alt": media[0].get("alt", "")} if media else None
    for image in old.xpath("//main//img[@src]"):
        src = image.get("src")
        if not MEDIA.fullmatch(src) or src not in assets:
            raise ValueError(f"Image is outside the verified staging assets: {path}: {src}")
    service_directory = editorial and editorial.get("service", {}).get("slug") == "services"
    if editorial and (kind == "blog-index" or service_directory):
        group = editorial["blogIndex"] if kind == "blog-index" else editorial["service"]
        links = [*group.get("posts", []), *group.get("pages", [])] if kind == "blog-index" else group["links"]
        content = html.Element("div")
        listing = add(content, "ul")
        for link in links:
            add(add(listing, "li"), "a", link["title"], href=link["path"])
        if overview:
            group["intro"] = overview
        cover = action = None
    elif editorial:
        selected = clean_editorial_body(content, path, kind, heading, cover)
        if selected is not content:
            content = html.Element("div")
            content.append(selected)

    if kind != "university" and catalogue_scope_fields is None:
        if edit.get("replaceBody"):
            content = html.Element("div")
        add_prose(content, overview)
        if edit.get("links"):
            listing = add(content, "ul")
            for label, href in edit["links"]:
                add(add(listing, "li"), "a", label, href=href)
    reading = None
    if priority_article:
        reading, action = prepare_priority_article(content, target, kind, locale, description, action)
    body_html = html.tostring(content, encoding="unicode", method="html", with_tail=False)
    if len(body_html.encode("utf-16-le")) > 400_000 or NONCE in body_html:
        raise ValueError(f"Source content exceeds public CMS safety bounds: {path}")

    root = document.xpath('//*[@id="root"]')[0]
    root.set("data-public-render-shell-root", "true")
    main = add(root, "main", id="main-content")
    university = None
    catalogue = None
    if kind == "university" or catalogue_scope_fields is not None:
        if kind == "university":
            university = profile_text(content, original_description)
            restored = overview or (recover_overview(content) if not university["overview"] else [])
            if restored:
                university["overview"] = restored
                university["showOverview"] = True
                if edit.get("replaceBody"):
                    university.pop("campus", None)
                    university.pop("education", None)
            if catalogue_key:
                university["catalogueKey"] = catalogue_key
            copy = university
        else:
            catalogue = {**catalogue_scope_fields, **catalogue_copy(content, original_description, heading, kind, assets)}
            if overview:
                catalogue["overview"] = overview
                if edit.get("replaceBody"):
                    catalogue["topics"] = []
            copy = catalogue
        article = add(main, "article", **{"class": "detail-wrap detail-section"})
        add(article, "h1", heading)
        archive = add(article, "div", **{"class": "detail-prose", "data-imported-content": ""})
        for paragraph in copy["overview"]:
            add(archive, "p", paragraph)
        for key in ("campus", "education"):
            if copy.get(key):
                add(archive, "p", copy[key])
        for topic in copy.get("topics", []):
            if href := topic.get("href"):
                add(add(archive, "p"), "a", topic["title"], href=href)
            else:
                add(archive, "h2", topic["title"])
                if topic["body"]:
                    add(archive, "p", topic["body"])
        cover = action = None
    elif reading:
        shell = add(main, "div", **{"class": "priority-article"})
        hero = add(shell, "section", **{"class": "public-page-header"})
        add(hero, "h1", heading)
        topics = reading["sections"]
        has_rail = bool(cover or len(topics) > 1)
        stage = add(shell, "div", **{"class": "priority-article-grid", "data-rail": str(has_rail).lower()})
        intro = add(stage, "div", **{"class": "priority-article-intro"})
        if reading["intro"]:
            add(intro, "p", reading["intro"])
        if action:
            add(intro, "a", action["label"], href=action["href"], **{"class": "priority-article-action"})
        if has_rail:
            rail = add(stage, "aside", **{"class": "priority-article-rail"})
            if len(topics) > 1:
                outline = add(rail, "details", open="", **{"class": "priority-article-outline"})
                add(outline, "summary", reading["contentsLabel"])
                listing = add(add(outline, "nav", **{"aria-label": reading["contentsLabel"]}), "ul")
                for topic in topics:
                    add(add(listing, "li"), "a", topic["title"], href="#" + topic["id"])
            if cover:
                figure = add(rail, "figure", **{"class": "priority-article-cover"})
                add(figure, "img", **cover)
        article = add(stage, "article", **{"class": "priority-article-content"})
    else:
        shell = add(main, "div", **{"class": "inner-guide-page"})
        hero = add(shell, "section", **{"class": "public-page-header"})
        add(hero, "h1", heading)
        stage = add(shell, "div", **{"class": "inner-guide-stage"})
        if cover:
            figure = add(stage, "figure", **{"class": "inner-guide-cover"})
            add(figure, "img", **cover)
        article = add(stage, "article", **{"class": "inner-guide-article"})
        if description and not service_directory:
            add(article, "p", description, **{"class": "inner-guide-lead"})

    if university is None and catalogue is None:
        content.set("data-imported-content", "")
        content.set("class", "guide-html prose prose-slate max-w-none break-words")
        article.append(content)
        if action and not reading:
            add(add(article, "p"), "a", action["label"], href=action["href"])

    payload = {"version": 1, "path": target, "kind": kind, "locale": locale, "description": description,
               "alternates": alternates, "cover": cover, "action": action}
    if target != path:
        payload["originalPath"] = path
    if university is not None:
        payload["university"] = university
    if catalogue is not None:
        payload["catalogue"] = catalogue
    if reading:
        payload["priorityArticle"] = reading
    if editorial:
        payload.update((key, value) for key, value in editorial.items() if key not in {"kind", "heading", "displayLocale"})
    apply_imported_metadata(document, payload)
    return document, payload, RenderedPageSeo.read(document, target, language_review)


def json_for_html(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def apply_imported_metadata(document, payload):
    path, locale = payload["path"], payload["locale"]
    canonical = STAGING + path
    head = document.find("head")
    title = document.xpath("normalize-space(//head/title)")
    description = document.xpath('normalize-space(//head/meta[@name="description"]/@content)')
    heading = document.xpath("normalize-space(//main//h1)")
    scripts = head.xpath('script[@type="application/ld+json"]')
    nodes = []
    for script in scripts:
        data = json.loads(script.text)
        old_graph = data.get("@graph", [data])
        nodes.extend({key: value for key, value in node.items() if key != "@context"} for node in old_graph)
        head.remove(script)

    organization_id = STAGING + "/#organization"
    website_id = STAGING + "/#website"
    organization = next((node for node in nodes if node.get("@type") in {"Organization", "EducationalOrganization"}
                         and node.get("name") in {"Find And Study", "Find & Study"}), {})
    old_id = organization.get("@id")
    organization.update({"@type": "EducationalOrganization", "@id": organization_id,
                         "name": "Find And Study", "url": STAGING})
    for node in nodes:
        for field in ("publisher", "author", "provider"):
            if old_id and node.get(field) == {"@id": old_id}:
                node[field] = {"@id": organization_id}
    web_page = next((node for node in nodes if node.get("@id") == canonical + "#webpage"), {})
    web_page.update({"@type": "CollectionPage" if payload["kind"] == "directory" else "WebPage",
                     "@id": canonical + "#webpage", "url": canonical, "name": title, "description": description,
                     "inLanguage": locale, "isPartOf": {"@id": website_id}, "breadcrumb": {"@id": canonical + "#breadcrumb"}})
    breadcrumb = {"@type": "BreadcrumbList", "@id": canonical + "#breadcrumb",
                  "itemListElement": [
                      {"@type": "ListItem", "position": 1, "name": "Find And Study",
                       "item": STAGING + "/" + ("en" if locale == "az" else locale)},
                      {"@type": "ListItem", "position": 2, "name": heading, "item": canonical},
                  ]}
    website = {"@type": "WebSite", "@id": website_id, "name": "Find And Study", "url": STAGING,
               "publisher": {"@id": organization_id}}
    nodes = [node for node in nodes if node.get("@type") not in {"WebSite", "BreadcrumbList"}
             and node is not organization and node is not web_page]
    article = next((node for node in nodes if node.get("@type") in {"Article", "BlogPosting", "NewsArticle"}), None)
    image = document.xpath('string(//head/meta[@property="og:image"]/@content)') or STAGING + "/opengraph.jpg"
    if article and article.get("url") == canonical:
        article["image"] = image
    if "image" in web_page:
        web_page["image"] = image
    for key, value in {"type": "article" if article else "website", "title": title, "description": description,
                       "url": canonical, "site_name": "Find And Study", "image": image}.items():
        existing = head.xpath('meta[@property=$property]', property="og:" + key)
        if existing:
            existing[0].set("content", value)
            for duplicate in existing[1:]:
                head.remove(duplicate)
        else:
            add(head, "meta", property="og:" + key, content=value)
    if not head.xpath('link[@rel="alternate" and @hreflang="x-default"]'):
        alternates = payload["alternates"]
        default = alternates.get("en") or alternates[min(alternates)]
        add(head, "link", rel="alternate", hreflang="x-default", href=STAGING + default)
    if payload.get("priorityArticle"):
        banner = PAGE_BANNER
        if not head.xpath('link[@rel="preload" and @href=$banner]', banner=banner):
            add(head, "link", rel="preload", href=banner, **{"as": "image", "fetchpriority": "high"})
    add(head, "script", json_for_html({"@context": "https://schema.org",
                                     "@graph": [organization, website, web_page, breadcrumb, *nodes]}),
        type="application/ld+json", nonce=NONCE, **{"data-public-json-ld": "staging-import"})


def apply_reading_layout(document, payload, dist: Path):
    if payload["kind"] not in {"guide", "blog"} or not payload.get("priorityArticle"):
        return False
    if not (dist / READING_BANNER[1:]).is_file():
        raise ValueError("The optimized reading banner is missing from the frontend build")

    root, = document.xpath('//*[@id="root"]')
    heading, = root.xpath('./main//section[@class="public-page-header"]/h1')
    article, = root.xpath('./main//article[@class="priority-article-content"]')
    if "data-imported-reading-layout" not in root.attrib:
        locale = stage_locale(payload["locale"])
        dictionary = json.loads((dist / "i18n-critical" / f"{locale}.json").read_text(encoding="utf-8"))
        navigation = dictionary["nav"]
        root.set("data-imported-reading-layout", "true")
        header = add(root, "div", **{"data-imported-reading-header": ""})
        root.insert(0, header)
        placeholder = add(header, "header", **{"class": "border-b bg-background", "data-imported-reading-placeholder": ""})
        brand = add(placeholder, "div", **{"class": "mx-auto flex h-20 max-w-7xl items-center px-4 sm:px-6 lg:px-8"})
        add(brand, "a", "Find And Study", href="/" + locale, **{"class": "text-lg font-semibold"})

        crumbs = add(heading.getparent(), "nav", **{
            "aria-label": navigation.get("breadcrumb") or "Breadcrumb", "data-imported-reading-breadcrumbs": "",
        })
        heading.addprevious(crumbs)
        blog_label = "Bloq" if payload["locale"] == "az" else navigation["blog"]
        for label, link in ((navigation["home"], "/" + locale),
                            (blog_label, payload.get("articleDirectory") or f"/{locale}/blog")):
            item = add(crumbs, "span")
            add(item, "a", label, href=link)
            add(item, "span", "›", **{"aria-hidden": "true"})
        add(crumbs, "span", heading.text_content(), **{"aria-current": "page"})

        add(article, "div", **{"data-imported-reading-worksheet": ""})
        add(root, "div", **{"data-imported-reading-footer": ""})
        for cover in root.xpath('.//figure[@class="priority-article-cover"]/img'):
            cover.set("width", "480")
            cover.set("height", "300")
            cover.set("loading", "lazy")
            cover.set("decoding", "async")

    head = document.find("head")
    redesigned = redesign_reading_article(root, payload)
    if redesigned:
        style_reading_body(root, payload["path"])
    for audit_slot in root.xpath('.//*[@data-imported-reading-seo]'):
        audit_slot.drop_tree()
    banners = {PAGE_BANNER, READING_BANNER, "/api/settings/branding/logo?variant=header"}
    for link in head.xpath('link[@rel="modulepreload"] | link[@rel="preload" and @as="image"]'):
        if application_asset(link) or link.get("href") in banners:
            head.remove(link)
    if not redesigned:
        add(head, "link", rel="preload", href=READING_BANNER, media="(max-width: 767px)",
            **{"as": "image", "fetchpriority": "high"})
        add(head, "link", rel="preload", href=PAGE_BANNER, media="(min-width: 768px)",
            **{"as": "image", "fetchpriority": "high"})
    for entry in head.xpath('script[@type="module"]'):
        entry.set("fetchpriority", "low")
    return True


def verify_imported_metadata(pack: Path):
    """Check the emitted HTML together with the full staging route manifest."""
    routes = load_manifest(pack)["routes"]
    signals = {}
    titles, descriptions, headings = set(), set(), Counter()
    for path, route in routes.items():
        if route["kind"] != "page":
            continue
        document = parse(pack / route["file"])
        locale = document.getroot().get("lang")
        canonical = STAGING + path
        title, description = (normalize(document.xpath(expression)) for expression in
                              ("normalize-space(//head/title)", 'normalize-space(//head/meta[@name="description"]/@content)'))
        if (not title or not description or (locale, title) in titles or (locale, description) in descriptions
                or document.xpath('//head/link[@rel="canonical"]/@href') != [canonical]
                or len(document.xpath("//main//h1")) != 1
                or document.xpath('//head/meta[@property="og:url"]/@content') != [canonical]):
            raise ValueError(f"Invalid or duplicate first HTML metadata: {path}")
        if not document.xpath('normalize-space(//main)'):
            raise ValueError(f"No visible first HTML content: {path}")
        for prop in ("title", "description", "type", "site_name", "image"):
            values = document.xpath('//head/meta[@property=$property]/@content', property="og:" + prop)
            if len(values) != 1 or not values[0].strip():
                raise ValueError(f"Incomplete Open Graph metadata: {path}")
        titles.add((locale, title))
        descriptions.add((locale, description))
        headings[locale, normalize(document.xpath("normalize-space(//main//h1)"))] += 1
        graph = json.loads(document.xpath('string(//head/script[@data-public-json-ld="staging-import"])'))["@graph"]
        breadcrumb = next((node for node in graph if node.get("@type") == "BreadcrumbList"), {})
        if len(breadcrumb.get("itemListElement", [])) != 2 or breadcrumb["itemListElement"][-1]["item"] != canonical:
            raise ValueError(f"Invalid BreadcrumbList: {path}")
        links = document.xpath('//head/link[@rel="alternate"][@hreflang]')
        alternates = {link.get("hreflang"): link.get("href") for link in links}
        if (len(links) != len(alternates) or alternates.get(locale) != canonical
                or alternates.get("x-default") not in {href for lang, href in alternates.items() if lang != "x-default"}):
            raise ValueError(f"Invalid hreflang metadata: {path}")
        signals[path] = (locale, alternates)
    for path, (locale, alternates) in signals.items():
        for language, url in alternates.items():
            if language == "x-default":
                continue
            target = signals.get(urlsplit(url).path)
            if (not url.startswith(STAGING + "/") or not target or target[0] != language
                    or target[1].get(locale) != STAGING + path):
                raise ValueError(f"Non-reciprocal hreflang: {path} → {url}")
    print(json.dumps({"metadataPages": len(signals),
                      "sharedExistingHeadings": sum(count for count in headings.values() if count > 1)}), flush=True)


def application_asset(node):
    if node.tag == "script":
        path = node.get("src", "")
        return path == "/bootstrap.js" or bool(ASSET.fullmatch(path))
    return (node.tag == "link" and node.get("rel") in {"stylesheet", "modulepreload"}
            and bool(ASSET.fullmatch(node.get("href", ""))))


def style_directory_fallback(root):
    main, = root.xpath("./main[@id='main-content']")
    listing, = main.xpath(".//*[@data-imported-content]/ul")
    main.set("class", "imported-directory imported-directory--fallback")
    listing.set("class", "imported-directory-cards")
    for item in listing:
        item.set("class", "imported-directory-card")


def refresh_evidence(source: Path, dist: Path, output: Path, review_file: Path | None, technical_seo=False,
                     optimize_reading=False):
    """Refresh a themed bundle without changing its routes, alternates or index policy."""
    manifest = load_manifest(source)
    routes = manifest["routes"]
    reviews = read_reviews(review_file) if review_file else {}
    if any(routes.get(path, {}).get("kind") != "page" for path in reviews):
        raise ValueError("A reviewed path is missing from the published bundle")
    shell = native_shell(dist)
    shell_assets = [node for node in shell.find("head") if application_asset(node)]
    output.mkdir(parents=True, exist_ok=False)
    programme_sources = ProgrammeSources() if review_file else None
    stats = Counter()
    source_root = source.resolve()
    copied = set()
    for path, route in routes.items():
        if route["kind"] == "redirect":
            continue
        artifact = (source / route["file"]).resolve(strict=True)
        if not artifact.is_relative_to(source_root) or not artifact.is_file():
            raise ValueError(f"Snapshot file escaped its bundle: {path}")
        if route["kind"] != "page":
            relative = route["file"]
            if relative not in copied:
                target = output / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                try:
                    os.link(artifact, target)
                except OSError:
                    shutil.copyfile(artifact, target)
                copied.add(relative)
            continue
        document = parse(artifact).getroot()
        markers = document.xpath('//script[@id="staging-imported-page"]')
        roots = document.xpath('//*[@id="root"]')
        if len(markers) != 1 or len(roots) != 1:
            raise ValueError(f"Expected one themed document: {path}")
        payload = json.loads(markers[0].text)
        if payload.get("version") != 1 or payload.get("path") != path:
            raise ValueError(f"The themed document does not match the route: {path}")
        head = document.find("head")
        for node in list(head):
            if application_asset(node):
                head.remove(node)
        for node in shell_assets:
            head.append(deepcopy(node))
        roots[0].attrib.pop("data-public-render-shell-root", None)
        if payload.get("kind") == "directory":
            style_directory_fallback(roots[0])
        else:
            style_imported_layout(roots[0], payload["kind"])
        if programme_sources and enrich_document(document, payload, reviews.get(path), programme_sources):
            stats[payload["kind"]] += 1
        if technical_seo:
            apply_imported_metadata(document, payload)
        if optimize_reading or roots[0].get("data-imported-reading-layout") == "true":
            stats["readingLayouts"] += apply_reading_layout(document, payload, dist)
        refresh_reading_outline(roots[0], payload)
        stats["pages"] += 1
        data = html.tostring(document, encoding="utf-8", method="html", doctype="<!DOCTYPE html>")
        route["file"] = seal(output, "pages", "html", data)
    (output / "routes.json").write_text(json_for_html(manifest), encoding="utf-8")
    if technical_seo:
        verify_imported_metadata(output)
    print(json.dumps({
        "appendedEvidence": stats, "reviewed": len(reviews),
        "catalogueRequests": len(programme_sources.rows) if programme_sources else 0,
        "catalogueDate": programme_sources.observed_on if programme_sources else None,
    }, ensure_ascii=False), flush=True)


def style_imported_layout(root, kind):
    if kind not in {"university", "guide", "service"}:
        return
    classes = root.get("class", "").split()
    for name in ("imported-layout", f"imported-layout--{kind}"):
        if name not in classes:
            classes.append(name)
    root.set("class", " ".join(classes))


def compose_directory(template, locale: str, entries: list[dict]) -> bytes:
    path = DIRECTORY_PATHS[locale]
    heading, description = {
        "en": ("New Pages", "Find universities, programmes and practical guides for your next step."),
        "tr": ("Yeni Sayfalar", "Üniversiteleri, programları ve başvuru sürecinde işinize yarayacak rehberleri keşfedin."),
    }[locale]
    document = deepcopy(template)
    document.set("lang", locale)
    document.set("dir", "ltr")
    head = document.find("head")
    add(head, "title", f"{heading} | Find & Study")
    add(head, "meta", name="description", content=description)
    add(head, "link", rel="canonical", href=STAGING + path)
    for language, alternate in DIRECTORY_PATHS.items():
        add(head, "link", rel="alternate", hreflang=language, href=STAGING + alternate)
    root = document.xpath('//*[@id="root"]')[0]
    root.set("data-public-render-shell-root", "true")
    main = add(root, "main", id="main-content", **{"class": "detail-wrap detail-section"})
    add(main, "h1", heading)
    fallback = add(main, "div", **{"data-imported-content": ""})
    listing = add(fallback, "ul")
    for entry in entries[:24]:
        add(add(listing, "li"), "a", entry["title"], href=entry["path"])
    style_directory_fallback(root)
    payload = {"version": 1, "path": path, "kind": "directory", "locale": locale, "description": description,
               "alternates": DIRECTORY_PATHS, "directory": entries}
    apply_imported_metadata(document, payload)
    add(document.find("body"), "script", json_for_html(payload),
        id="staging-imported-page", type="application/json", nonce=NONCE)
    return html.tostring(document, encoding="utf-8", method="html", doctype="<!DOCTYPE html>")


def inventory_types(inventory: Path) -> dict:
    return {map_path(urlsplit(row["old_url"]).path): row["type"] for row in read_inventory(inventory)}


def build(source: Path, dist: Path, inventory: Path, output: Path, university_matches: Path | None = None,
          location_keys: Path | None = None, address_audit: Path | None = None, priority_editorials: int = 0,
          priority_editorial_paths: Path | None = None):
    source_routes = load_manifest(source)
    pages = {path: route for path, route in source_routes["routes"].items() if route["kind"] == "page"}
    assets = {path: route for path, route in source_routes["routes"].items() if route["kind"] == "asset"}
    if not pages or not all(available_page(path) for path in pages):
        raise ValueError("Already verified staging additions are required")
    inventory_by_path = {map_path(urlsplit(row["old_url"]).path): row for row in read_inventory(inventory)}
    types = {path: row["type"] for path, row in inventory_by_path.items()}
    editorials = editorial_metadata(source, pages, types)
    scopes = {path: catalogue_scope(path, types.get(path, "")) for path in pages}
    kinds = {
        path: scope[0] if scope else editorials[path]["kind"] if path in editorials
        else "page" if "kampus-elcisi" in path else THEMES.get(types.get(path, ""), "page")
        for path, scope in scopes.items()
    }
    reviewed = json.loads(priority_editorial_paths.read_text(encoding="utf-8")) if priority_editorial_paths else None
    if priority_editorial_paths and reviewed is None:
        raise ValueError("Expected a JSON list of reviewed editorial source paths")
    priority_pages = select_priority_articles(kinds, inventory_by_path, priority_editorials, reviewed_paths=reviewed)
    sources = {}
    for path, route in pages.items():
        document = parse(source / route["file"])
        language = LANGUAGE_CORRECTIONS.get(path) or editorials.get(path, {}).get("displayLocale")
        sources[path] = SourcePageSeo.read(document, language or document.getroot().get("lang"))
    renames, blocked = {}, set()
    if address_audit is not None:
        proposals, blocked = propose_addresses(source, pages, set(inventory_by_path))
        renames = read_address_audit(proposals, address_audit)
        blocked.update(proposals.keys() - renames.keys())
    paths = {path: renames.get(path, path) for path in pages}
    languages = ImportedPageLanguages(sources, paths)
    edits = read_edits(set(paths.values()))
    matches = json.loads(university_matches.read_text(encoding="utf-8")) if university_matches else {}
    locations = json.loads(location_keys.read_text(encoding="utf-8")) if location_keys else {}
    if locations and (locations.keys() != {"TR", "istanbul"} or
                      any(not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", key) for key in locations.values())):
        raise ValueError("Invalid catalogue location key")
    if any(path not in pages or types.get(path) != "Üniversite" or not CATALOGUE_KEY.fullmatch(key)
           for path, key in matches.items()):
        raise ValueError("Catalogue match does not belong to an archived university page")
    template = native_shell(dist)
    output.mkdir(parents=True)

    counts = Counter()
    issue_counts = Counter()
    routes = dict(assets)
    entries = []
    pending = {}
    rendered_seo = {}
    for path, route in pages.items():
        scope = scopes[path]
        editorial = editorials.get(path)
        kind = kinds[path]
        fields = None
        if scope:
            if kind == "program":
                fields = {"collection": scope[1]}
            elif scope[1] in locations:
                fields = {"catalogueKey": locations[scope[1]]}
            else:
                raise ValueError(f"Verified catalogue location required for {path}")
        original = parse(source / route["file"])
        target = paths[path]
        document, payload, signals = compose_page(template, original, path, kind, languages, assets,
                                                  edits.get(target, {}), matches.get(path), fields, editorial,
                                                  priority_article=path in priority_pages)
        pending[path] = (document, payload)
        rendered_seo[path] = signals

    checks = review_rendered_pages(rendered_seo)
    for path, route in pages.items():
        document, payload = pending.pop(path)
        target, kind = payload["path"], payload["kind"]
        issues = checks[path]
        payload.update({"seoIssues": issues, "wordCount": rendered_seo[path].words})
        apply_reading_layout(document, payload, dist)
        root, = document.xpath('//*[@id="root"]')
        style_imported_layout(root, kind)
        refresh_reading_outline(root, payload)
        add(document.find("body"), "script", json_for_html(payload),
            id="staging-imported-page", type="application/json", nonce=NONCE)
        data = html.tostring(document, encoding="utf-8", method="html", doctype="<!DOCTYPE html>")
        routes[target] = {**route, "file": seal(output, "pages", "html", data)}
        if target != path:
            routes[path] = {"kind": "redirect", "target": target}
        counts[kind] += 1
        issue_counts.update(issues)
        title = document.xpath("string(//main//h1)")
        entry = {"path": target, "title": clean(title, 200), "kind": kind, "locale": sources[path].locale, "seoIssues": issues}
        if target != path:
            entry["originalPath"] = path
        entries.append(entry)

    entries.sort(key=lambda entry: (priority(inventory_by_path.get(entry.get("originalPath", entry["path"]), {})),
                                    entry["path"]), reverse=True)
    for locale, path in DIRECTORY_PATHS.items():
        if path in routes or not available_page(path):
            raise ValueError(f"Staging directory route is unavailable: {path}")
        data = compose_directory(template, locale, entries)
        routes[path] = {"kind": "page", "type": "text/html", "file": seal(output, "pages", "html", data)}
        counts["directory"] += 1
    (output / "media").mkdir()
    for route in assets.values():
        file = Path(route["file"])
        if file.is_absolute() or ".." in file.parts:
            raise ValueError("Invalid asset path in the staging additions")
        try:
            os.link(source / file, output / file)
        except OSError:
            shutil.copyfile(source / file, output / file)

    manifest = {"version": source_routes["version"], "inventoryCount": source_routes["inventoryCount"], "routes": routes}
    (output / "routes.json").write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"pages": sum(counts.values()), "templates": counts, "assets": len(assets),
                      "priorityEditorials": len(priority_pages),
                      "universityCatalogueMatches": len(matches), "redirects": len(renames),
                      "addressConflicts": sorted(blocked), "seoIssues": issue_counts,
                      "seoReviewPages": sum(bool(entry["seoIssues"]) for entry in entries)}))


def verify(pack: Path):
    routes = load_manifest(pack)["routes"]
    pages = {path: route for path, route in routes.items() if route["kind"] == "page"}
    redirects = {path: route["target"] for path, route in routes.items() if route["kind"] == "redirect"}
    pace = RateLimit(18)

    def check_page(path: str):
        status, headers, raw = retrieve(path, pace)
        csp = headers.get("Content-Security-Policy", "")
        nonce = re.search(r"script-src 'self' 'nonce-([A-Za-z0-9+/=]+)'", csp)
        if (status != 200 or headers.get("X-FAS-Public-Migration") != "page" or not nonce
                or "noindex" not in headers.get("X-Robots-Tag", "").lower()
                or raw.replace(nonce[1].encode(), NONCE.encode()) != (pack / pages[path]["file"]).read_bytes()):
            raise ValueError(f"Staging is not serving the expected themed content: {path} ({status})")

    def check_redirect(item):
        path, target = item
        status, headers, _ = retrieve(path, pace)
        if (status != 301 or headers.get("Location") != target or headers.get("X-FAS-Public-Migration") != "redirect"
                or "noindex" not in headers.get("X-Robots-Tag", "").lower() or target not in pages):
            raise ValueError(f"Incorrect staging redirect: {path} ({status})")

    with ThreadPoolExecutor(max_workers=8) as pool:
        for index, _ in enumerate(pool.map(check_page, pages), 1):
            if index % 250 == 0 or index == len(pages):
                print(f"{index}/{len(pages)} themed staging pages verified", flush=True)
        for index, _ in enumerate(pool.map(check_redirect, redirects.items()), 1):
            if index % 250 == 0 or index == len(redirects):
                print(f"{index}/{len(redirects)} single-hop staging redirects verified", flush=True)

    sample = parse(pack / next(iter(pages.values()))["file"])
    assets = sample.xpath('//script[@type="module"]/@src | //link[@rel="stylesheet"]/@href')
    assets += [path for path in routes if MEDIA.fullmatch(path)][:2]
    for path in assets:
        status, _, raw = retrieve(path, pace)
        if status != 200 or not raw:
            raise ValueError(f"Staging asset unavailable: {path} ({status})")
    for path in ("/", "/tr", "/en/airport-transfer", "/en/programs", "/en/contact", "/sitemap.xml"):
        status, headers, _ = retrieve(path, pace)
        if headers.get("X-FAS-Public-Migration") or status >= 500 or status < 200:
            raise ValueError(f"Existing staging path was affected: {path} ({status})")
    print(f"Verified {len(pages)} themed pages, {len(redirects)} redirects, staging assets, and existing entry points.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    compile_command = sub.add_parser("build")
    for name in ("source", "dist", "inventory", "output"):
        compile_command.add_argument(name, type=Path)
    compile_command.add_argument("--university-matches", type=Path)
    compile_command.add_argument("--location-keys", type=Path)
    compile_command.add_argument("--address-audit", type=Path)
    priority_selection = compile_command.add_mutually_exclusive_group()
    priority_selection.add_argument("--priority-editorials", type=int, default=0)
    priority_selection.add_argument("--priority-editorial-paths", type=Path,
                                    help="JSON list of reviewed, case-sensitive editorial source paths")
    locations_command = sub.add_parser("location-keys")
    locations_command.add_argument("output", type=Path)
    match_command = sub.add_parser("match-universities")
    for name in ("source", "inventory", "output"):
        match_command.add_argument(name, type=Path)
    verify_command = sub.add_parser("verify")
    verify_command.add_argument("snapshot", type=Path)
    evidence_command = sub.add_parser("refresh-evidence")
    assets_command = sub.add_parser("rebase-assets")
    assets_command.add_argument("--technical-seo", action="store_true")
    assets_command.add_argument("--optimize-reading", action="store_true")
    for name in ("source", "dist", "output"):
        evidence_command.add_argument(name, type=Path)
        assets_command.add_argument(name, type=Path)
    evidence_command.add_argument("--reviews", type=Path, default=Path(__file__).with_name("legacy_public_reviews.json"))
    addresses_command = sub.add_parser("audit-addresses")
    for name in ("source", "inventory", "output"):
        addresses_command.add_argument(name, type=Path)
    options = parser.parse_args()
    if options.command == "build":
        build(options.source, options.dist, options.inventory, options.output, options.university_matches,
              options.location_keys, options.address_audit, options.priority_editorials, options.priority_editorial_paths)
    elif options.command == "location-keys":
        keys = read_location_keys()
        options.output.write_text(json.dumps(keys, separators=(",", ":")), encoding="utf-8")
        print(json.dumps(keys))
    elif options.command == "match-universities":
        routes = load_manifest(options.source)["routes"]
        types = inventory_types(options.inventory)
        match_universities(options.source, routes,
                           {path for path, route in routes.items() if route["kind"] == "page" and types.get(path) == "Üniversite"},
                           options.output)
    elif options.command == "audit-addresses":
        routes = load_manifest(options.source)["routes"]
        pages = {path: route for path, route in routes.items() if route["kind"] == "page"}
        candidates, conflicts = propose_addresses(options.source, pages, set(inventory_types(options.inventory)))
        print(json.dumps({"sourceConflicts": sorted(conflicts)}), flush=True)
        audit_addresses(candidates, options.output)
    elif options.command == "refresh-evidence":
        refresh_evidence(options.source, options.dist, options.output, options.reviews)
    elif options.command == "rebase-assets":
        refresh_evidence(options.source, options.dist, options.output, None, options.technical_seo, options.optimize_reading)
    else:
        verify(options.snapshot)
