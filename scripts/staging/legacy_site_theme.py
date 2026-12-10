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
from legacy_site_addresses import audit_addresses, propose_addresses
from legacy_site_capture import RateLimit, priority, read_inventory
from legacy_site_prepare import LANGUAGES, ORIGIN, clean, map_path, seal
from legacy_site_verify import STAGING, retrieve
from legacy_university_profiles import CATALOGUE_KEY, match_universities, profile_text
from legacy_catalogue_profiles import catalogue_copy, catalogue_scope, read_location_keys
from legacy_editorial_profiles import clean_editorial_body, editorial_metadata


NONCE = "__FAS_LEGACY_PAGE_NONCE__"
ASSET = re.compile(r"/assets/[A-Za-z0-9_.-]+\.(?:js|css)\Z")
MEDIA = re.compile(r"/legacy-site/media/[a-f0-9]{64}\Z")
THEMES = {"Üniversite": "university", "Program": "guide", "Rehber": "guide",
          "Sınav": "guide", "Blog": "guide", "Haber": "guide"}
DIRECTORY_PATHS = {locale: f"/{locale}/study-resources/" for locale in ("en", "tr")}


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

    collect("src/pages/public/ImportedPublicPage.tsx")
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


def compose_page(template, original, path: str, kind: str, paths: set[str], assets: dict,
                 catalogue_key: str | None = None, catalogue_scope_fields: dict | None = None,
                 editorial: dict | None = None) -> bytes:
    old = original.getroot()
    heading = old.xpath("string(//main//h1)").strip()
    canonical = old.xpath('string(//link[@rel="canonical"]/@href)')
    locale = old.get("lang")
    body_nodes = old.xpath('//main/div[@class="content"]')
    if not heading or canonical != ORIGIN + path or locale not in LANGUAGES or len(body_nodes) != 1:
        raise ValueError(f"Missing source metadata or content: {path}")
    if editorial:
        heading = editorial["heading"] or heading

    document = deepcopy(template)
    document.set("lang", editorial.get("displayLocale", locale) if editorial else locale)
    document.set("dir", old.get("dir", "ltr"))
    head = document.find("head")
    for node in old.xpath('//head/title | //head/meta[@name="description"] | //head/meta[starts-with(@name,"twitter:")]'
                          ' | //head/meta[starts-with(@property,"og:")] | //head/link[@rel="canonical"]'):
        head.append(deepcopy(node))
    alternates = {}
    for node in old.xpath('//head/link[@rel="alternate"][@hreflang][@href]'):
        dest = urlsplit(node.get("href"))
        if f"{dest.scheme}://{dest.netloc}" != ORIGIN or dest.path not in paths:
            raise ValueError(f"Invalid language counterpart: {path}")
        head.append(deepcopy(node))
        if node.get("hreflang") in LANGUAGES:
            alternates[node.get("hreflang")] = dest.path
    for schema in old.xpath('//head/script[@type="application/ld+json"]'):
        node = add(head, "script", json_for_html(json.loads(schema.text)), type="application/ld+json", nonce=NONCE)
        node.set("data-public-json-ld", "staging-import")

    description = old.xpath('string(//head/meta[@name="description"]/@content)')
    content = body_nodes[0]
    action = None
    for footer in content.xpath('./p[@class="foot-action"]'):
        href = footer.xpath("string(./a/@href)")
        if href.startswith("/") and not href.startswith("//"):
            action = {"href": href, "label": footer.text_content().strip()}
        content.remove(footer)
    if editorial and editorial.get("displayLocale") == "tr" and action and action["href"] == "/en/programs":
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
        cover = action = None
    elif editorial:
        selected = clean_editorial_body(content, path, kind, heading, cover)
        if selected is not content:
            content = html.Element("div")
            content.append(selected)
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
            university = profile_text(content, description)
            if catalogue_key:
                university["catalogueKey"] = catalogue_key
            copy = university
        else:
            catalogue = {**catalogue_scope_fields, **catalogue_copy(content, description, heading, kind, assets)}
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
        if action:
            add(add(article, "p"), "a", action["label"], href=action["href"])

    payload = {"version": 1, "path": path, "kind": kind, "locale": locale, "description": description,
               "alternates": alternates, "cover": cover, "action": action}
    if university is not None:
        payload["university"] = university
    if catalogue is not None:
        payload["catalogue"] = catalogue
    if editorial:
        payload.update((key, value) for key, value in editorial.items() if key not in {"kind", "heading"})
    add(document.find("body"), "script", json_for_html(payload),
        id="staging-imported-page", type="application/json", nonce=NONCE)
    return html.tostring(document, encoding="utf-8", method="html", doctype="<!DOCTYPE html>")


def json_for_html(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def compose_directory(template, locale: str, entries: list[dict]) -> bytes:
    path = DIRECTORY_PATHS[locale]
    heading, description = {
        "en": ("New Pages", "Find pages added to staging by title, original URL, page type or language."),
        "tr": ("Yeni Sayfalar", "Staging’e eklenen sayfaları başlık, eski adres, sayfa türü veya dile göre bulun."),
    }[locale]
    document = deepcopy(template)
    document.set("lang", locale)
    document.set("dir", "ltr")
    head = document.find("head")
    add(head, "title", f"{heading} | Find & Study")
    add(head, "meta", name="description", content=description)
    add(head, "link", rel="canonical", href=STAGING + path)
    root = document.xpath('//*[@id="root"]')[0]
    root.set("data-public-render-shell-root", "true")
    main = add(root, "main", id="main-content", **{"class": "detail-wrap detail-section"})
    add(main, "h1", heading)
    fallback = add(main, "div", **{"data-imported-content": ""})
    listing = add(fallback, "ul")
    for entry in entries[:24]:
        add(add(listing, "li"), "a", entry["title"], href=entry["path"])
    payload = {"version": 1, "path": path, "kind": "directory", "locale": locale, "description": description,
               "alternates": DIRECTORY_PATHS, "directory": entries}
    add(document.find("body"), "script", json_for_html(payload),
        id="staging-imported-page", type="application/json", nonce=NONCE)
    return html.tostring(document, encoding="utf-8", method="html", doctype="<!DOCTYPE html>")


def inventory_types(inventory: Path) -> dict:
    return {map_path(urlsplit(row["old_url"]).path): row["type"] for row in read_inventory(inventory)}


def build(source: Path, dist: Path, inventory: Path, output: Path, university_matches: Path | None = None,
          location_keys: Path | None = None):
    source_routes = load_manifest(source)
    pages = {path: route for path, route in source_routes["routes"].items() if route["kind"] == "page"}
    assets = {path: route for path, route in source_routes["routes"].items() if route["kind"] == "asset"}
    if not pages or not all(available_page(path) for path in pages):
        raise ValueError("Already verified staging additions are required")
    inventory_by_path = {map_path(urlsplit(row["old_url"]).path): row for row in read_inventory(inventory)}
    types = {path: row["type"] for path, row in inventory_by_path.items()}
    editorials = editorial_metadata(source, pages, types)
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
    routes = dict(assets)
    entries = []
    for path, route in pages.items():
        # The ambassador initiative is an outreach page in the old inventory.
        category = types.get(path, "")
        scope = catalogue_scope(path, category)
        editorial = editorials.get(path)
        kind = scope[0] if scope else editorial["kind"] if editorial else "page" if "kampus-elcisi" in path else THEMES.get(category, "page")
        fields = None
        if scope:
            if kind == "program":
                fields = {"collection": scope[1]}
            elif scope[1] in locations:
                fields = {"catalogueKey": locations[scope[1]]}
            else:
                raise ValueError(f"Verified catalogue location required for {path}")
        original = parse(source / route["file"])
        data = compose_page(template, original, path, kind, pages.keys(), assets,
                            matches.get(path), fields, editorial)
        routes[path] = {**route, "file": seal(output, "pages", "html", data)}
        counts[kind] += 1
        title = (editorial or {}).get("heading") or original.xpath("string(//main//h1)")
        locale = (editorial or {}).get("displayLocale") or original.getroot().get("lang")
        entries.append({"path": path, "title": clean(title, 200), "kind": kind, "locale": locale})

    entries.sort(key=lambda entry: (priority(inventory_by_path.get(entry["path"], {})), entry["path"]), reverse=True)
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
                      "universityCatalogueMatches": len(matches)}))


def verify(pack: Path):
    routes = load_manifest(pack)["routes"]
    pages = {path: route for path, route in routes.items() if route["kind"] == "page"}
    pace = RateLimit(12)

    def check_page(path: str):
        status, headers, raw = retrieve(path, pace)
        csp = headers.get("Content-Security-Policy", "")
        nonce = re.search(r"script-src 'self' 'nonce-([A-Za-z0-9+/=]+)'", csp)
        if (status != 200 or headers.get("X-FAS-Public-Migration") != "page" or not nonce
                or "noindex" not in headers.get("X-Robots-Tag", "").lower()
                or raw.replace(nonce[1].encode(), NONCE.encode()) != (pack / pages[path]["file"]).read_bytes()):
            raise ValueError(f"Staging is not serving the expected themed content: {path} ({status})")

    with ThreadPoolExecutor(max_workers=8) as pool:
        for index, _ in enumerate(pool.map(check_page, pages), 1):
            if index % 250 == 0 or index == len(pages):
                print(f"{index}/{len(pages)} themed staging pages verified", flush=True)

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
    print(f"Verified {len(pages)} themed pages, staging assets, and existing entry points.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    compile_command = sub.add_parser("build")
    for name in ("source", "dist", "inventory", "output"):
        compile_command.add_argument(name, type=Path)
    compile_command.add_argument("--university-matches", type=Path)
    compile_command.add_argument("--location-keys", type=Path)
    locations_command = sub.add_parser("location-keys")
    locations_command.add_argument("output", type=Path)
    match_command = sub.add_parser("match-universities")
    for name in ("source", "inventory", "output"):
        match_command.add_argument(name, type=Path)
    verify_command = sub.add_parser("verify")
    verify_command.add_argument("snapshot", type=Path)
    addresses_command = sub.add_parser("audit-addresses")
    for name in ("source", "inventory", "output"):
        addresses_command.add_argument(name, type=Path)
    options = parser.parse_args()
    if options.command == "build":
        build(options.source, options.dist, options.inventory, options.output, options.university_matches, options.location_keys)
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
    else:
        verify(options.snapshot)
