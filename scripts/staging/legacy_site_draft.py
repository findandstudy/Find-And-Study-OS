"""Prepare a staging archive draft list from the New Pages directory."""

import argparse
import json
import re
from pathlib import Path


DIRECTORIES = {"/en/study-resources/", "/tr/study-resources/"}
PRESERVED = re.compile(
    r"/(?:[a-z]{2}/)?(?:yos|ales|kampus-elcisi|student-visa-and-acceptance-letter|"
    r"how-do-i-get-a-student-visa-and-acceptance-letter-to-study-in-turkey|"
    r"turkiyede-okumak-icin-ogrenci-vizesini-ve-kabul-mektubunu-nasil-alabilirim|"
    r"turkiye-ogrenci-vizesi-ve-ikamet-adim-adim-surec)/"
)
MARKER = re.compile(r'<script\b[^>]*\bid="staging-imported-page"[^>]*>(.*?)</script>', re.S)


def create_drafts(source: Path, destination: Path) -> dict:
    manifest = json.loads(source.read_bytes())
    if manifest.get("version") != 1 or "drafts" in manifest:
        raise ValueError("expected an original version 1 archive")
    routes = manifest["routes"]
    draft = set(DIRECTORIES)
    retained = set()
    inventories = []
    for path in sorted(DIRECTORIES):
        route = routes[path]
        if route["kind"] != "page":
            raise ValueError("expected a directory page")
        html = (source.parent / route["file"]).read_text(encoding="utf-8")
        match = MARKER.search(html)
        if not match:
            raise ValueError("directory marker missing")
        inventory = json.loads(match[1])["directory"]
        inventories.append({(entry["path"], entry["kind"]) for entry in inventory})
        for entry in inventory:
            url = entry["path"]
            listed = routes.get(url)
            if not listed or listed["kind"] != "page":
                raise ValueError(f"catalogue entry lacks an archive page: {url}")
            if entry["kind"] == "blog" or PRESERVED.fullmatch(url):
                retained.add(url)
            else:
                draft.add(url)
    required = {"/en/yos/", "/en/ales/", "/kampus-elcisi/", "/en/student-visa-and-acceptance-letter/"}
    if inventories[0] != inventories[1] or not required <= retained or retained & draft:
        raise ValueError("directory coverage or retained routes do not match")
    with destination.open("x", encoding="utf-8") as output:
        json.dump({**manifest, "drafts": sorted(draft)}, output, ensure_ascii=False, separators=(",", ":"))
    return {"listed": len(inventories[0]), "drafts": len(draft), "retained": len(retained)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    print(json.dumps(create_drafts(args.source, args.destination)))
