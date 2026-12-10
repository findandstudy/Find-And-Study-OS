"""Check every declared legacy URL on the staging origin. No form is submitted."""

from __future__ import annotations

import argparse
import csv
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree as ET

from lxml import html

from legacy_site_capture import RateLimit
from legacy_site_prepare import NATIVE_TARGETS, map_path

STAGING = "https://staging.findandstudy.com"
PRIMARY = "https://www.findandstudy.com"


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def retrieve(path, pace):
    url = urljoin(STAGING, path)
    if urlsplit(url).netloc != urlsplit(STAGING).netloc:
        raise ValueError("Check target is not staging")
    for _ in range(2):
        pace.wait()
        try:
            opener = build_opener(NoRedirects())
            with opener.open(Request(url, headers={"User-Agent":"FindAndStudy-Migration-UAT/1.0"}), timeout=12) as response:
                return response.status, response.headers, response.read(12_000_000)
        except HTTPError as error:
            return error.code, error.headers, b""
        except (URLError, OSError, TimeoutError):
            continue
    return 0, {}, b""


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
            wanted+="?"+target.query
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


def sitemap(roots, plan, pace):
    ns="{http://www.sitemaps.org/schemas/sitemap/0.9}"
    lang_ns="{http://www.w3.org/1999/xhtml}"
    site={}
    for root in roots:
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
                site[page.path]={link.get("hreflang"):urlsplit(link.get("href")).path for link in u.findall(f"{lang_ns}link")}
    for page,group in site.items():
        for locale,target in group.items():
            if locale!="x-default":
                assert target in site and page in site[target].values(), ("Nonreciprocal alternate",page,target)
    return len(site)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", type=Path)
    parser.add_argument("audit", type=Path)
    parser.add_argument("--rate", type=float, default=5)
    args=parser.parse_args()
    assert 0 < args.rate <= 6
    report=args.pack.parent/"reports"/"url-gecis-haritasi.csv"
    with report.open(encoding="utf-8-sig", newline="") as stream:
        reader=csv.reader(stream)
        next(reader)
        rows=list(reader)
    plan=json.loads((args.pack/"routes.json").read_text(encoding="utf-8"))
    assert len(rows)==plan["inventoryCount"] and len({r[0] for r in rows})==len(rows)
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
    count=sitemap(("/sitemap.xml","/sitemap_index.xml"),plan,pace)
    print(json.dumps({"urlCount":len(rows),"passed":passed,"exceptions":failed,"sitemapPages":count,"testDigest":hashlib.sha256(args.audit.read_bytes()).hexdigest()}))
    raise SystemExit(0 if failed==0 else 1)


if __name__=="__main__":
    main()
