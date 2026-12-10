"""Prepare previously missing public pages for the existing staging site."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit, urlunsplit

from lxml import html

from legacy_site_capture import RateLimit
from legacy_site_prepare import BASE_CSS_PATH, NATIVE_PATTERN, ORIGIN, map_path, seal, stage_locale
from legacy_site_verify import NATIVE_LINKS, retrieve


RESERVED_PAGE = re.compile(
    r"^/(?:[a-z]{2}/)?(?:about|agency(?:-application)?|blog|cities|contact|countries|destinations|"
    r"guides|login|programs|register|services|universities|university-onboarding(?:-setup)?|"
    r"legacy-site|wp-content|sitemap(?:_index)?\.xml|sitemaps|robots\.txt)(?:/|$)", re.I
)
MEDIA_PREFIX = "/legacy-site/media/"


def load_manifest(path: Path) -> dict:
    return json.loads((path / "routes.json").read_text(encoding="utf-8"))


def available_page(path: str) -> bool:
    return (
        not re.fullmatch(r"/(?:[a-z]{2}/?)?", path, flags=re.I)
        and not NATIVE_PATTERN.match(path)
        and not RESERVED_PAGE.match(path)
    )


def stage_additions(source: Path, audit: Path, output: Path):
    manifest = load_manifest(source)
    routes = manifest["routes"]
    homes = {path: f"/{stage_locale(locale)}" for locale, path in manifest["localeHomes"].items()}
    baseline = json.loads(audit.read_text(encoding="utf-8"))
    candidates = {path for path, route in routes.items() if route["kind"] == "page"} - homes.keys()
    if set(baseline) != candidates:
        raise ValueError("The staging check does not cover the exact candidate pages")

    selected = {path for path in candidates if baseline[path]["free"] and available_page(path)}
    if not selected:
        raise ValueError("No missing public pages were found")
    published_paths = {path.rstrip("/"): path for path in selected}
    native_paths = NATIVE_LINKS | set(homes.values()) | {
        path.rstrip("/") for path in candidates if not baseline[path]["free"]
    }

    final_routes = {BASE_CSS_PATH: routes[BASE_CSS_PATH]}
    output.mkdir(parents=True, exist_ok=True)

    def include_file(route: dict):
        file_path = Path(route["file"])
        if file_path.is_absolute() or ".." in file_path.parts:
            raise ValueError("Invalid source snapshot file")
        file = source / file_path
        target = output / file_path
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            try:
                os.link(file, target)
            except OSError:
                shutil.copyfile(file, target)

    def media(path: str) -> str | None:
        route = routes.get(path, {})
        if route.get("kind") != "asset":
            return None
        target = MEDIA_PREFIX + Path(route["file"]).stem
        if target not in final_routes:
            include_file(route)
            final_routes[target] = route
        return target

    def link(raw: str) -> str | None:
        dest = urlsplit(raw)
        if not dest.path or dest.scheme or dest.netloc:
            return raw
        path = map_path(dest.path)
        if path in homes:
            return homes[path]
        if asset_path := media(path):
            return asset_path
        normalized = path.rstrip("/")
        if target := published_paths.get(normalized):
            return urlunsplit(("", "", target, dest.query, dest.fragment))
        if normalized in native_paths:
            return urlunsplit(("", "", normalized, dest.query, dest.fragment))
        return None

    include_file(final_routes[BASE_CSS_PATH])
    for page in sorted(selected):
        route = routes[page]
        document = html.parse(
            str(source / route["file"]), parser=html.HTMLParser(encoding="utf-8", no_network=True),
        )
        for anchor in document.xpath("//a[@href]"):
            if href := link(anchor.get("href")):
                anchor.set("href", href)
            else:
                anchor.drop_tag()
        for dropdown in document.xpath("//header//details"):
            if not dropdown.xpath(".//a[@href]"):
                dropdown.drop_tree()
        for image in document.xpath("//img[@src]"):
            if image_path := media(image.get("src")):
                image.set("src", image_path)
            else:
                image.drop_tree()
        for ref in document.xpath("//link[@rel='alternate'][@hreflang][@href]"):
            if urlsplit(ref.get("href")).path not in selected:
                ref.getparent().remove(ref)
        for thumbnail in document.xpath("//meta[@property='og:image'][@content]"):
            if image_path := media(urlsplit(thumbnail.get("content")).path):
                thumbnail.set("content", ORIGIN + image_path)
            else:
                thumbnail.getparent().remove(thumbnail)

        data = html.tostring(document, encoding="utf-8", method="html", doctype="<!DOCTYPE html>")
        final_routes[page] = {**route, "file": seal(output, "pages", "html", data)}

    result = {
        "version": manifest["version"], "inventoryCount": manifest["inventoryCount"],
        "routes": final_routes,
    }
    (output / "routes.json").write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({
        "addedPages": len(selected), "homesOutsideAdditions": len(homes),
        "occupiedOrReserved": len(candidates) - len(selected),
        "assets": sum(route["kind"] == "asset" for route in final_routes.values()),
    }))


def verify_additions(pack: Path):
    plan = load_manifest(pack)
    paths = [path for path, route in plan["routes"].items() if route["kind"] == "page"]
    pace = RateLimit(12)

    def verify(path: str):
        status, headers, raw = retrieve(path, pace)
        if status != 200 or headers.get("X-FAS-Public-Migration") != "page":
            raise ValueError(f"Added page is not served: {path} ({status})")
        if "noindex" not in headers.get("X-Robots-Tag", "").lower():
            raise ValueError(f"Staging page can be indexed: {path}")
        document = html.fromstring(raw, parser=html.HTMLParser(encoding="utf-8", no_network=True))
        if document.xpath("string(//link[@rel='canonical']/@href)") != ORIGIN + path:
            raise ValueError(f"Unexpected canonical for {path}")
        if not document.xpath("string(//main//h1)").strip():
            raise ValueError(f"Missing heading for {path}")
        for image in document.xpath("//img/@src"):
            if plan["routes"].get(image, {}).get("kind") != "asset":
                raise ValueError(f"Unmapped page image for {path}: {image}")

    with ThreadPoolExecutor(max_workers=8) as pool:
        for index, _ in enumerate(pool.map(verify, paths), 1):
            if index % 250 == 0 or index == len(paths):
                print(f"{index}/{len(paths)} added pages verified", flush=True)

    examples = [path for path, route in plan["routes"].items() if route["kind"] == "asset"][:2]
    examples.append(BASE_CSS_PATH)
    for path in examples:
        status, headers, raw = retrieve(path, pace)
        if status != 200 or headers.get("X-FAS-Public-Migration") not in {"asset", "style"} or not raw:
            raise ValueError(f"Added media or stylesheet is not served: {path}")

    for path in ("/", "/en", "/tr", "/en/airport-transfer", "/en/programs", "/en/contact",
                 "/sitemap.xml", "/en/study-resources/"):
        status, headers, _ = retrieve(path, pace)
        if headers.get("X-FAS-Public-Migration"):
            raise ValueError(f"Existing staging route was intercepted: {path}")
        if status < 200 or status >= 500:
            raise ValueError(f"Existing staging route returned an unexpected response: {path}")
    print(f"Verified {len(paths)} added pages and existing staging entry points.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    build = subcommands.add_parser("build")
    for argument in ("snapshot", "audit", "output"):
        build.add_argument(argument, type=Path)
    verify = subcommands.add_parser("verify")
    verify.add_argument("snapshot", type=Path)
    args = parser.parse_args()
    if args.command == "build":
        stage_additions(args.snapshot, args.audit, args.output)
    else:
        verify_additions(args.snapshot)
