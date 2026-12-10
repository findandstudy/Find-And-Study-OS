import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest, type Server } from "node:http";
import { createLegacyPublicSite } from "../src/lib/legacyPublicSite";

const staging = "staging.findandstudy.com";
const production = "www.findandstudy.com";
const file = "pages/" + "a".repeat(64) + ".html";

function bundle(routes: Record<string, unknown>) {
  const directory = mkdtempSync(join(tmpdir(), "legacy-site-staging-"));
  mkdirSync(join(directory, "pages"));
  writeFileSync(join(directory, file), "<!doctype html><html lang=\"tr\"><h1>Programme</h1></html>");
  writeFileSync(join(directory, "routes.json"), JSON.stringify({ version: 1, inventoryCount: 1, routes }));
  return directory;
}

const page = () => ({ kind: "page", type: "text/html", file });
const address = (server: Server) => {
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  return "http://127.0.0.1:" + a.port;
};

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
    const request = (path: string, options?: RequestInit, host = staging) => new Promise<Response>((resolve, reject) => {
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

    const response = await request("/tr/program/");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<h1>Programme<\/h1>/);
    assert.match(response.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.match(response.headers.get("content-security-policy") ?? "", /form-action 'none'/);
    assert.equal((await request("/tr/%c3%b6rnek/", { method: "HEAD" })).status, 200);
    const redirect = await request("/tr/old/?utm_source=test&session=discard");
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get("location"), "/tr/program/?utm_source=test");
    assert.equal((await request("/contact/")).headers.get("location"), "/en/contact");
    assert.equal((await request("/removed/")).status, 410);
    assert.equal((await request("/missing/")).status, 404);
    assert.equal((await request("/wp-content/uploads/unknown.png")).status, 404);
    assert.equal(await (await request("/staff/")).text(), "protected application");
    assert.equal((await request("/tr/program/", {}, production)).status, 404);
    assert.equal((await request("/tr/program/", { method: "POST" })).status, 404);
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
      assert.throws(() => createLegacyPublicSite({
        directory: dir, mode: "staging-additions", robotsMode: "disallow",
      }), /staging addition conflicts with an existing route/);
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
