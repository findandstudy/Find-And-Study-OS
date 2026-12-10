"""Check every declared legacy URL on the staging origin. No form is submitted."""

from __future__ import annotations

import argparse
import csv
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, unquote, urlencode, urljoin, urlsplit
import re
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree as ET

from lxml import html

from legacy_site_capture import RateLimit
from legacy_site_prepare import LANGUAGES, LIVE_APP_LINK, NATIVE_TARGETS, map_path, stage_locale

STAGING = "https://staging.findandstudy.com"
PRIMARY = "https://www.findandstudy.com"
NATIVE_LINKS = {
    f"/{stage_locale(locale)}/{route}"
    for locale in LANGUAGES
    for route in ("contact", "programs", "agency/apply")
} | NATIVE_TARGETS
TRACKING_KEY = re.compile(r"(?i)^(utm_[a-z0-9_]{1,40}|gclid|gbraid|wbraid)$")


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def retrieve(path, pace):
    url = urljoin(STAGING, path)
    if urlsplit(url).netloc != urlsplit(STAGING).netloc:
        raise ValueError("Check target is not staging")
    last = (0, {}, b"")
    for _ in range(2):
        pace.wait()
        try:
            opener = build_opener(NoRedirects())
            with opener.open(Request(url, headers={"User-Agent":"FindAndStudy-Migration-UAT/1.0"}), timeout=12) as response:
                return response.status, response.headers, response.read(12_000_000)
        except HTTPError as error:
            if error.code not in (429, 502, 503, 504):
                return error.code, error.headers, b""
            last = error.code, error.headers, b""
        except (URLError, OSError, TimeoutError):
            continue
    return last


def check(row, plan, pace):
    old, expected, dest, locale, _, _note = row
    parts=urlsplit(old)
    path=map_path(parts.path or "/")
    query = "?" + parts.query if parts.query else ""
    status, heads, body = retrieve(path + query, pace)
    header = heads.get("X-FAS-Public-Migration", "")
    mime=heads.get("Content-Type","")
    stage_noindex="noindex" in heads.get("X-Robots-Tag","").lower()
    issue=""
    if not stage_noindex:
        issue="Staging noindex header missing"
    elif expected == "200":
        if status!=200 or header!="page" or "text/html" not in mime:
            issue="Expected a migrated HTML page"
        else:
            doc=html.fromstring(body)
            if not doc.xpath("string(//head/title)").strip() or not doc.xpath("string(//main//h1)").strip():
                issue="Required page title or heading missing"
            elif doc.xpath("string(//head/link[@rel='canonical']/@href)")!=PRIMARY+path:
                issue="Canonical does not match the original URL"
            elif doc.get("lang","")!=locale.lower():
                issue="Page language differs from the input inventory"
    elif expected=="301":
        target=urlsplit(dest)
        wanted=("https://"+target.netloc if target.netloc!=urlsplit(PRIMARY).netloc else "")+target.path
        if target.query:
            wanted += "?" + target.query
        elif target.netloc == urlsplit(PRIMARY).netloc:
            tags = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True)
                    if TRACKING_KEY.fullmatch(key) and len(value) <= 512]
            if tags:
                wanted += "?" + urlencode(tags)
        actual=heads.get("Location","")
        if status!=301 or actual!=wanted:
            issue="Redirect status or location differs from the mapping"
        elif target.netloc==urlsplit(PRIMARY).netloc and target.path in NATIVE_TARGETS:
            final_status, final_headers, final_content=retrieve(target.path, pace)
            if final_status!=200 or "noindex" not in final_headers.get("X-Robots-Tag","") or not final_content:
                issue="Native redirect destination unavailable"
        elif target.netloc==urlsplit(PRIMARY).netloc and plan["routes"].get(target.path,{}).get("kind") not in ("page","asset"):
            issue="Redirect target is not terminal content"
    elif expected=="asset":
        if status!=200 or header!="asset" or mime.split(";")[0] not in ("application/pdf","image/jpeg","image/png","image/gif","image/webp","image/avif","image/svg+xml","image/x-icon","image/vnd.microsoft.icon"):
            issue="Original asset URL did not serve a typed binary"
    elif expected in ("404","410"):
        if status!=int(expected):
            issue="Missing or retired URL did not return the planned HTTP status"
    elif expected=="native":
        if status not in (200,301,302,303,307,308,401,403):
            issue="Expected existing protected application route"
    else:
        issue="Source requires review before live migration"
    return [old,expected,status,header,heads.get("Location",""),issue or "PASS"]


def validate_bundle(pack: Path, plan: dict):
    documents, linked_native = {}, set()
    assets = {}
    for route_path, item in plan["routes"].items():
        if item["kind"] not in ("page", "asset", "sitemap", "style"):
            continue
        file = pack / item["file"]
        if file not in assets:
            assets[file] = hashlib.sha256(file.read_bytes()).hexdigest()
        if assets[file] != file.stem:
            raise ValueError(f"Snapshot hash mismatch at {route_path}")
        if item["kind"] == "page":
            documents[route_path] = html.parse(str(file), parser=html.HTMLParser(encoding="utf-8")).getroot()

    checked_links = 0
    for path, doc in documents.items():
        for tag in doc.xpath("//a[@href] | //img[@src] | //link[@rel='stylesheet']"):
            url = tag.get("href") or tag.get("src")
            dst = urlsplit(url)
            if dst.hostname in LIVE_APP_LINK:
                raise ValueError(f"Legacy page links to the live application: {path}")
            if dst.scheme or dst.netloc:
                if tag.tag in ("img", "link"):
                    raise ValueError(f"Legacy page asset depends on another origin: {path}")
                continue
            checked_links += 1
            target = map_path(dst.path or path)
            entry = plan["routes"].get(target, {})
            if target in NATIVE_LINKS:
                linked_native.add(target)
                continue
            if entry.get("kind") not in ("page", "asset", "style"):
                raise ValueError(f"Nonterminal internal link {path} -> {url}")
            if dst.fragment and target in documents:
                fragment = unquote(dst.fragment)
                if not documents[target].xpath("//*[@id=$fragment]", fragment=fragment):
                    raise ValueError(f"Missing section {path} -> {url}")
    for locale, directory in plan.get("resourceDirectories", {}).items():
        doc = documents[directory]
        home = plan["localeHomes"][locale]
        listed = doc.xpath("//ul[@class='resource-list']//a/@href")
        expected = {
            target for target, page in documents.items()
            if page.get("lang") == locale and target != home
            and "noindex" not in page.xpath("string(//meta[@name='robots']/@content)").lower()
        }
        if doc.get("lang") != locale or not listed or len(listed) != len(expected) or set(listed) != expected:
            raise ValueError(f"Incomplete resource directory for {locale}")
        if not documents[home].xpath(
            "//section[@class='resource-home']//a[starts-with(@href,$prefix)]", prefix=directory + "#"
        ):
            raise ValueError(f"Missing homepage links to resources for {locale}")
    return documents, linked_native, checked_links


def sitemap(roots, plan, docs, pace):
    ns="{http://www.sitemaps.org/schemas/sitemap/0.9}"
    lang_ns="{http://www.w3.org/1999/xhtml}"
    previous = None
    for root in roots:
        site = {}
        status, headers, reply=retrieve(root,pace)
        assert status==200 and "xml" in headers.get("Content-Type",""), ("Sitemap index",status)
        tree=ET.fromstring(reply)
        for loc in tree.findall(f"{ns}sitemap/{ns}loc"):
            terminal=urlsplit(loc.text)
            assert terminal.netloc==urlsplit(PRIMARY).netloc
            status, headers, reply=retrieve(terminal.path,pace)
            assert status==200 and "xml" in headers.get("Content-Type","")
            for u in ET.fromstring(reply).findall(f"{ns}url"):
                page=urlsplit(u.findtext(f"{ns}loc"))
                assert page.netloc==urlsplit(PRIMARY).netloc and plan["routes"][page.path]["kind"]=="page"
                if page.path in site:
                    raise ValueError(f"Duplicate canonical in sitemap: {page.path}")
                site[page.path] = {
                    link.get("hreflang"): link.get("href")
                    for link in u.findall(f"{lang_ns}link")
                }
        if previous is not None and site != previous:
            raise ValueError("Sitemap indexes disagree")
        previous = site
    for page, doc in docs.items():
        robots = doc.xpath("string(//head/meta[@name='robots']/@content)")
        if ("noindex" in robots.lower()) == (page in site):
            raise ValueError(f"Sitemap indexability mismatch for {page}")
        if page not in site:
            continue
        group = site[page]
        head = {link.get("hreflang"): link.get("href")
                for link in doc.xpath("//head/link[@rel='alternate'][@hreflang]")}
        if head != group:
            raise ValueError(f"HTML and XML language alternates differ for {page}")
        for locale, url in group.items():
            if locale == "x-default":
                if url != group.get("en"):
                    raise ValueError(f"Default language differs from English for {page}")
                continue
            target = urlsplit(url)
            if (target.netloc != urlsplit(PRIMARY).netloc or target.path not in site
                    or site[target.path].get(doc.get("lang")) != PRIMARY + page):
                raise ValueError(f"Nonreciprocal language alternate {page} -> {url}")
    return len(site)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", type=Path)
    parser.add_argument("audit", type=Path)
    parser.add_argument("--rate", type=float, default=5)
    args=parser.parse_args()
    if not 0 < args.rate <= 12:
        parser.error("Staging request rate must be between 0 and 12 per second")
    report=args.pack.parent/"reports"/"url-gecis-haritasi.csv"
    with report.open(encoding="utf-8-sig", newline="") as stream:
        reader=csv.reader(stream)
        next(reader)
        rows=list(reader)
    plan=json.loads((args.pack/"routes.json").read_text(encoding="utf-8"))
    assert len(rows)==plan["inventoryCount"] and len({r[0] for r in rows})==len(rows)
    documents, native_links, known_links = validate_bundle(args.pack, plan)
    print(f"{len(documents)} content pages, {known_links} emitted internal links, {len(native_links)} native destinations", flush=True)
    pace=RateLimit(args.rate)
    args.audit.parent.mkdir(parents=True, exist_ok=True)
    passed=failed=0
    with args.audit.open("w",encoding="utf-8-sig",newline="") as stream, ThreadPoolExecutor(max_workers=8) as pool:
        writer=csv.writer(stream)
        writer.writerow(["Eski URL","Beklenen","HTTP","Yayın türü","Location","Sonuç"])
        for i,row in enumerate(pool.map(lambda r:check(r,plan,pace), rows),1):
            writer.writerow(row)
            passed+=row[-1]=="PASS"
            failed+=row[-1]!="PASS"
            if i % 100==0 or i==len(rows):
                stream.flush()
                print(f"{i}/{len(rows)} checked: {passed} PASS, {failed} exceptions",flush=True)
    for locale, path in plan.get("resourceDirectories", {}).items():
        status, headers, reply = retrieve(path, pace)
        if (status != 200 or headers.get("X-FAS-Public-Migration") != "page"
                or "noindex" not in headers.get("X-Robots-Tag", "").lower()
                or html.fromstring(reply).get("lang") != locale):
            raise ValueError(f"Resource directory unavailable for {locale}")
    count = sitemap(("/sitemap.xml", "/sitemap_index.xml"), plan, documents, pace)
    for path in sorted(native_links):
        status, headers, body = retrieve(path, pace)
        if status != 200 or "noindex" not in headers.get("X-Robots-Tag", "").lower() or not body:
            raise ValueError(f"Native destination unavailable: {path} ({status})")
    for locale, home in plan.get("localeHomes", {}).items():
        entry = plan["routes"].get(f"/{locale}", {})
        if entry.get("kind") != "redirect":
            continue
        status, headers, _ = retrieve(f"/{locale}", pace)
        if status != 301 or headers.get("Location") != home:
            raise ValueError(f"Duplicate language home at /{locale}")
        if documents[home].get("lang") != locale:
            raise ValueError(f"Incorrect language home for {locale}")
    robots_status, _, robots = retrieve("/robots.txt", pace)
    if robots_status != 200 or not re.search(rb"(?im)^disallow:\s*/\s*$", robots):
        raise ValueError("Staging robots.txt does not block indexing")
    print(json.dumps({"urlCount": len(rows), "passed": passed, "exceptions": failed, "sitemapPages": count,
                      "internalLinks": known_links, "nativeDestinations": len(native_links),
                      "testDigest": hashlib.sha256(args.audit.read_bytes()).hexdigest()}))
    raise SystemExit(0 if failed==0 else 1)


if __name__=="__main__":
    main()
