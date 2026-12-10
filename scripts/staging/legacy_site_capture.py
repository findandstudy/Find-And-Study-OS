"""Collect public WordPress responses for a reproducible migration snapshot."""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zipfile import ZipFile

ORIGIN = "https://www.findandstudy.com"
SOURCE_HOSTS = {"www.findandstudy.com", "findandstudy.com"}
USER_AGENT = "FindAndStudy-SiteMigration/1.0 (+https://www.findandstudy.com)"
HTML_MAX_BYTES = 4_000_000
ASSET_MAX_BYTES = 24_000_000
PRIVATE_PREFIXES = ("/wp-admin", "/wp-login", "/my-account", "/checkout", "/cart", "/sepet")
FILE_QUERY_EXCLUDE = {"preview", "preview_id", "preview_nonce", "token", "password", "key"}


def read_inventory(archive: Path) -> list[dict]:
    if archive.suffix == ".json":
        return json.loads(archive.read_text(encoding="utf-8-sig"))
    with ZipFile(archive) as package:
        with package.open("eski_url_tam_liste.csv") as stream:
            rows = list(csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig", newline="")))
    return list({row["old_url"]: row for row in rows}.values())


def normalized_url(raw: str) -> str:
    source = urlsplit(raw)
    if source.scheme != "https" or source.hostname not in SOURCE_HOSTS or source.username or source.password or source.port:
        raise ValueError("URL is outside the public WordPress origin")
    return urlunsplit((source.scheme, source.netloc, quote(source.path or "/", safe="/%:@!$&()*+,;=-._~"), source.query, ""))


class SameSiteRedirects(HTTPRedirectHandler):
    max_redirections = 5
    max_repeats = 2

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        try:
            target = normalized_url(newurl)
        except ValueError:
            return None
        return super().redirect_request(req, fp, code, msg, headers, target)


class RateLimit:
    def __init__(self, rate: float):
        self.interval = 1 / rate
        self.next_request = 0.0
        self.lock = threading.Lock()

    def wait(self):
        with self.lock:
            now = time.monotonic()
            start = max(now, self.next_request)
            self.next_request = start + self.interval
        if start > now:
            time.sleep(start - now)


def fetch(url: str, pace: RateLimit, maximum: int, headers: dict | None = None):
    opener = build_opener(SameSiteRedirects())
    request = Request(normalized_url(url), headers={
        "User-Agent": USER_AGENT,
        "Accept-Encoding": "gzip",
        **(headers or {}),
    })
    for attempt in range(3):
        pace.wait()
        try:
            with opener.open(request, timeout=18) as reply:
                body = reply.read(maximum + 1)
                if reply.headers.get("Content-Encoding", "").lower() == "gzip":
                    with gzip.GzipFile(fileobj=io.BytesIO(body)) as content:
                        body = content.read(maximum + 1)
                if len(body) > maximum:
                    raise ValueError("Response exceeded byte budget")
                return reply.status, reply.url, dict(reply.headers.items()), body
        except HTTPError as err:
            if err.code not in (429, 500, 502, 503, 504) or attempt == 2:
                return err.code, err.headers.get("Location") or err.url, dict(err.headers.items()), b""
            delay = err.headers.get("Retry-After", "")
            time.sleep(min(int(delay), 25) if delay.isdigit() else 1.5 * (attempt + 1))
        except (URLError, OSError, TimeoutError, ValueError):
            if attempt == 2:
                return 0, request.full_url, {}, b""
            time.sleep(1.5 * (attempt + 1))
    raise AssertionError("unreachable")


def cache_name(url: str) -> str:
    return hashlib.sha256(url.encode("utf-8")).hexdigest()


def priority(row: dict) -> tuple[int, int, int]:
    def value(key):
        return int(float(row.get(key) or 0))
    return (value("web_clicks_16m"), value("image_clicks_16m"), value("ga4_sessions_12m"))


def capture(row, folder: Path, pace: RateLimit):
    url = row["old_url"]
    parsed = urlsplit(url)
    file = folder / (cache_name(url) + ".json")
    if file.is_file():
        prior = json.loads(file.read_text(encoding="utf-8"))
        if prior["status"] not in (0, 429, 500, 502, 503, 504):
            return prior["status"]
    candidate_410 = row["http"] == "410"
    upload = parsed.path.startswith("/wp-content/uploads/")
    private = parsed.path.startswith(PRIVATE_PREFIXES) or (upload and candidate_410)
    if private:
        result = {"url": url, "final": url, "status": "excluded_private_or_application", "mime": ""}
    elif upload:
        result = {"url": url, "final": url, "status": "asset", "mime": ""}
    else:
        status, target, headers, body = fetch(url, pace, HTML_MAX_BYTES, {"Accept": "text/html,application/xhtml+xml"})
        headers = {k.lower(): v for k, v in headers.items()}
        result = {"url": url, "final": target, "status": status, "mime": headers.get("content-type", ""),
                  "last_modified": headers.get("last-modified"), "bytes": len(body)}
        if status == 200 and "text/html" in result["mime"] and body:
            content = folder / (cache_name(url) + ".html.gz")
            content.write_bytes(gzip.compress(body, compresslevel=4, mtime=0))
    file.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return result["status"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--rate", type=float, default=4)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()
    if not 0 < args.rate <= 6:
        parser.error("--rate must be between 0 and 6 requests per second")
    rows = sorted(read_inventory(args.inventory), key=priority, reverse=True)
    if args.limit:
        rows = rows[:args.limit]
    folder = args.output / "source-pages"
    folder.mkdir(parents=True, exist_ok=True)
    pace = RateLimit(args.rate)
    counts: dict[str, int] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, status in enumerate(pool.map(lambda row: capture(row, folder, pace), rows), 1):
            label = str(status)
            counts[label] = counts.get(label, 0) + 1
            if i % 50 == 0 or i == len(rows):
                print(f"{i}/{len(rows)}: {json.dumps(counts, sort_keys=True)}", flush=True)
    (args.output / "capture-summary.json").write_text(json.dumps(counts, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
