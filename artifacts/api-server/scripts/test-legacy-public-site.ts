import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest, type Server } from "node:http";
import { createLegacyPublicSite } from "../src/lib/legacyPublicSite";
import { JSDOM } from "jsdom";

const staging = "staging.findandstudy.com";
const production = "www.findandstudy.com";
const file = "pages/" + "a".repeat(64) + ".html";

function bundle(routes: Record<string, unknown>, html = '<!doctype html><html lang="tr"><h1>Programme</h1></html>', drafts?: unknown) {
  const directory = mkdtempSync(join(tmpdir(), "legacy-site-staging-"));
  mkdirSync(join(directory, "pages"));
  writeFileSync(join(directory, file), html);
  writeFileSync(join(directory, "routes.json"), JSON.stringify({ version: 1, inventoryCount: 1, routes, drafts }));
  return directory;
}

const page = () => ({ kind: "page", type: "text/html", file });
const address = (server: Server) => {
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  return "http://127.0.0.1:" + a.port;
};

function request(url: string, path: string, options?: RequestInit, host = staging) {
  return new Promise<Response>((resolve, reject) => {
    const req = httpRequest(url + path, { method: options?.method ?? "GET", headers: { host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.once("end", () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode,
        headers: Object.entries(res.headers).flatMap(([key, value]) =>
          typeof value === "string" ? [[key, value]] : (value ?? []).map(item => [key, item])),
      })));
    });
    req.once("error", reject);
    req.end();
  });
}

test("staging drafts block direct addresses and aliases without changing retained routes", async () => {
  const html = '<script id="staging-imported-page" nonce="__FAS_LEGACY_PAGE_NONCE__">{}</script>';
  const directory = bundle({
    "/archive/": page(), "/keep/": page(),
    "/old-archive/": { kind: "redirect", target: "/archive/" },
  }, html, ["/archive/"]);
  const app = express();
  app.use(createLegacyPublicSite({ directory, mode: "staging-themed-additions", robotsMode: "disallow" }));
  app.use((_req, res) => { res.send("native"); });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const url = address(server);
    for (const path of ["/archive/", "/archive", "/old-archive/?utm_source=test"]) {
      const result = await request(url, path);
      assert.equal(result.status, 404);
      assert.match(result.headers.get("x-robots-tag") ?? "", /noindex/);
      assert.equal(await result.text(), "Not found");
    }
    assert.equal((await request(url, "/archive/", { method: "HEAD" })).status, 404);
    assert.equal((await request(url, "/keep/")).status, 200);
    assert.equal(await (await request(url, "/archive/", {}, production)).text(), "native");
    assert.throws(() => createLegacyPublicSite({ directory, mode: "published", robotsMode: "published" }), /draft/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test("legacy content is served on the original address, with single-hop 301s on staging only", async () => {
  const dirs = bundle({
    "/tr/program/": page(),
    "/tr/%C3%B6rnek/": page(),
    "/tr/old/": { kind: "redirect", target: "/tr/program/" },
    "/contact/": { kind: "redirect", target: "/en/contact" },
    "/removed/": { kind: "gone" },
    "/missing/": { kind: "not-found" },
  });
  const app = express();
  app.use(createLegacyPublicSite({ directory: dirs, mode: "staging", robotsMode: "disallow" }));
  app.get("/staff/", (_req, res) => res.send("protected application"));
  app.get("/en/contact", (_req, res) => res.send("native contact"));
  app.use((_req, res) => { res.status(404).send("other application route"); });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const url = address(server);
    const response = await request(url, "/tr/program/");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<h1>Programme<\/h1>/);
    assert.match(response.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.match(response.headers.get("content-security-policy") ?? "", /form-action 'none'/);
    assert.equal((await request(url, "/tr/%c3%b6rnek/", { method: "HEAD" })).status, 200);
    const redirect = await request(url, "/tr/old/?utm_source=test&session=discard");
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get("location"), "/tr/program/?utm_source=test");
    assert.equal((await request(url, "/contact/")).headers.get("location"), "/en/contact");
    assert.equal((await request(url, "/removed/")).status, 410);
    assert.equal((await request(url, "/missing/")).status, 404);
    assert.equal((await request(url, "/wp-content/uploads/unknown.png")).status, 404);
    assert.equal(await (await request(url, "/staff/")).text(), "protected application");
    assert.equal((await request(url, "/tr/program/", {}, production)).status, 404);
    assert.equal((await request(url, "/tr/program/", { method: "POST" })).status, 404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dirs, { recursive: true, force: true });
  }
});

test("snapshot skips unmanaged modes and rejects protected routes and non-terminal redirects", () => {
  const invalid = [
    { "/staff/": { kind: "gone" } },
    { "/one/": { kind: "redirect", target: "/two/" }, "/two/": { kind: "redirect", target: "/one/" } },
    { "/one/": { kind: "redirect", target: "https://example.com/" } },
  ];
  for (const routes of invalid) {
    const dir = bundle(routes);
    try {
      assert.throws(() => createLegacyPublicSite({ directory: dir, mode: "staging", robotsMode: "disallow" }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const good = bundle({ "/": page() });
  try {
    assert.throws(() => createLegacyPublicSite({ directory: good, mode: "published", robotsMode: "disallow" }));
    assert.throws(() => createLegacyPublicSite({ directory: good, mode: "unapproved", robotsMode: "published" }));
  } finally {
    rmSync(good, { recursive: true, force: true });
  }
});

test("staging additions cannot replace the homepage, native sections, or redirect rules", () => {
  for (const routes of [
    { "/": page() },
    { "/tr/": page() },
    { "/en/programs/": page() },
    { "/fr/contact": page() },
    { "/former-page/": { kind: "redirect", target: "/en/contact" } },
    { "/missing/": { kind: "gone" } },
  ]) {
    const dir = bundle(routes);
    try {
      for (const mode of ["staging-additions", "staging-themed-additions"]) {
        assert.throws(() => createLegacyPublicSite({
          directory: dir, mode, robotsMode: "disallow",
        }), /staging addition conflicts with an existing route/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const directory = bundle({ "/tr/yos-tr/": page() });
  try {
    assert.doesNotThrow(() => createLegacyPublicSite({
      directory, mode: "staging-additions", robotsMode: "disallow",
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("themed additions use the native script policy and remain staging-only", async () => {
  const path = "/tr/yos/";
  const previousPath = "/tr/yos-tr/";
  const html = '<div id="root"><h1>TR-YÖS</h1></div><script id="staging-imported-page" type="application/json" nonce="__FAS_LEGACY_PAGE_NONCE__">{"version":1}</script>';
  const dirs = bundle({ [path]: page(), [previousPath]: { kind: "redirect", target: path } }, html);
  const app = express();
  app.use(createLegacyPublicSite({ directory: dirs, mode: "staging-themed-additions", robotsMode: "disallow" }));
  app.use((_req, res) => { res.status(404).send("native route"); });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const url = address(server);
    const result = await request(url, path);
    const next = await request(url, path, { method: "HEAD" });
    assert.equal(result.status, 200);
    const csp = result.headers.get("content-security-policy");
    assert.ok(csp);
    const nonce = /script-src 'self' 'nonce-([^']+)'/.exec(csp)?.[1];
    assert.ok(nonce);
    assert.equal(await result.text(), html.replaceAll("__FAS_LEGACY_PAGE_NONCE__", nonce));
    assert.match(result.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.equal(next.status, 200);
    assert.equal(await next.text(), "");
    assert.notEqual(csp, next.headers.get("content-security-policy"));
    const redirect = await request(url, previousPath + "?utm_source=migration&session=omit");
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get("location"), path + "?utm_source=migration");
    assert.match(redirect.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.equal((await request(url, previousPath, {}, production)).status, 404);
    assert.equal((await request(url, path, {}, production)).status, 404);
    assert.equal((await request(url, "/tr")).status, 404);
    writeFileSync(join(dirs, file), "<h1>Old layout</h1>");
    assert.equal((await request(url, path)).status, 503);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dirs, { recursive: true, force: true });
  }
});

test("staging retires the two superseded English exam guides and keeps the full visa process", async () => {
  const redirects = [
    ["/en/yos/", "/en/guides/tr-yos-guide-international-students-14"],
    ["/en/ales/", "/en/guides/ales-guide-international-graduate-applicants-turkiye-15"],
  ] as const;
  const visa = "/en/student-visa-and-acceptance-letter/";
  const html = '<div id="root">Archived guide</div><script id="staging-imported-page" nonce="__FAS_LEGACY_PAGE_NONCE__"></script>';
  const dir = bundle(Object.fromEntries([...redirects.map(([old]) => [old, page()]), [visa, page()]]), html);
  const app = express();
  app.use(createLegacyPublicSite({ directory: dir, mode: "staging-themed-additions", robotsMode: "disallow" }));
  for (const [, target] of redirects) app.get(target, (_req, res) => res.send("Current guide"));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const url = address(server);
    for (const [old, target] of redirects) {
      const get = await request(url, old + "?utm_source=archive&session=private");
      assert.equal(get.status, 301);
      assert.equal(get.headers.get("location"), target + "?utm_source=archive");
      assert.match(get.headers.get("x-robots-tag") ?? "", /noindex/);
      const head = await request(url, old, { method: "HEAD" });
      assert.equal(head.status, 301);
      assert.equal(head.headers.get("location"), target);
      assert.equal((await request(url, target)).status, 200);
      assert.equal((await request(url, old, { method: "POST" })).status, 404);
      assert.equal((await request(url, old, {}, production)).status, 404);
    }
    assert.equal((await request(url, visa)).status, 200);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("staging directory and language links go directly to the surviving exam guides", async () => {
  const old = "/en/yos/";
  const target = "/en/guides/tr-yos-guide-international-students-14";
  const path = "/en/study-resources/";
  const html = `<!doctype html><html><head>
    <link rel="canonical" href="https://${staging}${path}">
    <link rel="alternate" hreflang="en" href="https://${staging}${old}">
    <link rel="alternate" hreflang="x-default" href="https://${staging}${old}">
    <link rel="alternate" hreflang="tr" href="https://${staging}/tr/yos/">
    <script type="module" src="/assets/index-previous.js"></script>
    </head><body><a href="${old}">TR-YÖS</a><a href="https://example.test${old}">External</a>
    <script id="staging-imported-page" type="application/json" nonce="__FAS_LEGACY_PAGE_NONCE__">
    {"kind":"directory","alternates":{"en":"${old}","tr":"/tr/yos/"},"directory":[{"path":"${old}"}]}
    </script></body></html>`;
  const dir = bundle({ [path]: page(), [old]: page() }, html);
  const app = express();
  app.use(createLegacyPublicSite({ directory: dir, mode: "staging-themed-additions", robotsMode: "disallow", frontendEntry: "assets/index-current.js" }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const response = await request(address(server), path);
    assert.equal(response.status, 200);
    const dom = new JSDOM(await response.text());
    const document = dom.window.document;
    try {
      assert.deepEqual([...document.querySelectorAll("a")].map(link => link.getAttribute("href")),
        [target, "https://example.test" + old]);
      assert.equal(document.querySelector('link[rel="canonical"]')?.getAttribute("href"), "https://" + staging + path);
      assert.equal(document.querySelector('script[type="module"]')?.getAttribute("src"), "/assets/index-current.js");
      assert.deepEqual([...document.querySelectorAll('link[rel="alternate"]')].map(link => link.getAttribute("hreflang")), ["tr"]);
      const marker = document.getElementById("staging-imported-page")!;
      assert.match(marker.getAttribute("nonce") ?? "", /^[A-Za-z0-9+/]+$/);
      assert.deepEqual(JSON.parse(marker.textContent ?? ""), {
        kind: "directory", alternates: { en: target, tr: "/tr/yos/" }, directory: [{ path: target, originalPath: old }],
      });
    } finally {
      dom.window.close();
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a themed alias must be an available path pointing directly to a page in the same snapshot", () => {
  const alias = (target: string) => ({ kind: "redirect", target });
  for (const routes of [
    { "/en/programs/": alias("/tr/yos/"), "/tr/yos/": page() },
    { "/staff/": alias("/tr/yos/"), "/tr/yos/": page() },
    { "/tr/yos-tr/": alias("/tr/yos/") },
    { "/tr/yos-tr/": alias("/tr/yos-2026/"), "/tr/yos-2026/": alias("/tr/yos/"), "/tr/yos/": page() },
  ]) {
    const directory = bundle(routes);
    try {
      assert.throws(() => createLegacyPublicSite({ directory, mode: "staging-themed-additions", robotsMode: "disallow" }));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
