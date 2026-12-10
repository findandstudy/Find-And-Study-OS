"""Reconcile a public sitemap with the exact project attachment inventory.

The supplement contains URLs and routing classifications, without analytics or
page bodies, and is checked against the original inventory digest before use.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

from legacy_site_capture import ORIGIN, SOURCE_HOSTS, RateLimit, fetch, priority, read_inventory
from legacy_site_prepare import path_language

XML_NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"


def sitemap_inventory():
    pace=RateLimit(3)

    def read(url):
        status, _, _, content = fetch(url, pace, 18_000_000)
        if status != 200:
            raise RuntimeError("Public sitemap request failed")
        return ET.fromstring(content)

    index=read(ORIGIN + "/sitemap_index.xml")
    children=[x.text for x in index.findall(f"{XML_NS}sitemap/{XML_NS}loc") if x.text]
    if not 1 <= len(children) <= 20 or any(urlsplit(x).hostname not in SOURCE_HOSTS for x in children):
        raise ValueError("Unexpected public sitemap index")
    with ThreadPoolExecutor(max_workers=3) as pool:
        return {x.text for tree in pool.map(read, children) for x in tree.findall(f"{XML_NS}url/{XML_NS}loc")
                if x.text and urlsplit(x.text).hostname in SOURCE_HOSTS}


def inventory_digest(values):
    return hashlib.sha256("\n".join(sorted(values)).encode("utf-8")).hexdigest()


def serialize(file, value):
    file.write_text(json.dumps(value, ensure_ascii=True, separators=(",",":")), encoding="utf-8")


def supplement(attachment, destination):
    rows=read_inventory(attachment)
    declared={r["old_url"]:r for r in rows}
    current=sitemap_inventory()
    extra=sorted(set(declared)-current)
    removed=sorted(current-set(declared))
    overrides={}
    for url,row in declared.items():
        override={}
        if row["http"]=="410":
            override["http"]="410"
        if row["action"]=="301 → harici":
            override["new_url"]=row["new_url"]
        if row["lang"].lower()!=path_language(urlsplit(url).path or "/"):
            override["lang"]=row["lang"]
        if override:
            overrides[url]=override
    preferred=[r["old_url"] for r in sorted(rows,key=priority,reverse=True)[:65]]
    serialize(destination,dict(source=ORIGIN,urls=len(rows),digest=inventory_digest(declared),
                               additions=extra,exclusions=removed,overrides=overrides,priority=preferred))
    print(json.dumps({"inventory":len(rows),"currentSitemap":len(current),"deltaAdd":len(extra),
                      "deltaExclude":len(removed),"overrides":len(overrides)}))


def materialize(seed, destination):
    supplement=json.loads(seed.read_text(encoding="utf-8-sig"))
    if supplement["source"]!=ORIGIN:
        raise ValueError("Unexpected inventory source")
    live=(sitemap_inventory() - set(supplement["exclusions"])) | set(supplement["additions"])
    if len(live)!=supplement["urls"] or inventory_digest(live)!=supplement["digest"]:
        raise ValueError("The public sitemap changed. Use the exact current attachment inventory.")
    ordered=list(dict.fromkeys(supplement["priority"] + sorted(live)))
    result=[]
    for n,url in enumerate(ordered):
        row={"old_url":url,"lang":path_language(urlsplit(url).path or "/").upper(),"http":"",
             "new_url":"","web_clicks_16m":len(ordered)-n}
        row.update(supplement["overrides"].get(url,{}))
        result.append(row)
    serialize(destination,result)
    print(json.dumps({"materialized":len(result),"exactInventory":True}))


if __name__=="__main__":
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument("command", choices=("supplement","materialize"))
    args.add_argument("source",type=Path)
    args.add_argument("destination",type=Path)
    opts=args.parse_args()
    if opts.command=="supplement":
        supplement(opts.source,opts.destination)
    else:
        materialize(opts.source,opts.destination)
