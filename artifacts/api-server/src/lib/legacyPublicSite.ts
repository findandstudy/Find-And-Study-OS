import express, { type RequestHandler } from "express";
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { JSDOM } from "jsdom";
import { publicCatalogCsp } from "./publicCatalogRenderContract";

type FileRoute = { kind: "page" | "asset" | "sitemap" | "style"; file: string; type: string };
type Route = FileRoute | { kind: "redirect"; target: string } | { kind: "gone" } | { kind: "not-found" };

const stagingHost = "staging.findandstudy.com";
const productionHost = "www.findandstudy.com";
const allowedAssetTypes = new Set([
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/x-icon",
  "image/vnd.microsoft.icon", "image/svg+xml", "application/pdf",
]);
const nativeRedirectTargets = new Set(["/en/contact", "/en/programs", "/en/agency/apply", "/en/login"]);
const stagingGuideSuccessors = new Map([
  ["/en/yos/", "/en/guides/tr-yos-guide-international-students-14"],
  ["/en/ales/", "/en/guides/ales-guide-international-graduate-applicants-turkiye-15"],
]);
const fileTypes = { page: "text/html", sitemap: "application/xml", style: "text/css" } as const;

function canonicalLookup(value: string): string | null {
  if (!value.startsWith("/") || value.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(value)) return null;
  const segments = value.split("/");
  try {
    return segments.map((segment) => {
      const decoded = decodeURIComponent(segment);
      if (decoded === "." || decoded === ".." || /[\\/\u0000-\u001f\u007f]/.test(decoded)) throw new Error("path segment");
      return encodeURIComponent(decoded);
    }).join("/");
  } catch {
    return null;
  }
}

function stagingGuideLink(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^(?:\/|https?:\/\/)/i.test(value)) return;
  try {
    const url = new URL(value, `https://${stagingHost}`);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port
      || ![stagingHost, productionHost, "findandstudy.com"].includes(url.hostname)) return;
    const target = stagingGuideSuccessors.get(url.pathname.endsWith("/") ? url.pathname : url.pathname + "/");
    return target && target + url.search + url.hash;
  } catch {
    return;
  }
}

function rewriteStagingGuideLinks(html: string, frontendEntry: string | undefined): string {
  if (!/\/en\/(?:yos|ales)\b/.test(html)) return html;
  const dom = new JSDOM(html);
  try {
    const document = dom.window.document;
    for (const anchor of document.querySelectorAll("a[href]")) {
      const target = stagingGuideLink(anchor.getAttribute("href"));
      if (target) anchor.setAttribute("href", target);
    }
    for (const alternate of document.querySelectorAll('link[rel="alternate"][hreflang][href]')) {
      // The new English editorial guides are not reciprocal translations of these archive pages.
      if (stagingGuideLink(alternate.getAttribute("href"))) alternate.remove();
    }
    const marker = document.getElementById("staging-imported-page");
    if (marker?.textContent) {
      const payload = JSON.parse(marker.textContent);
      const english = stagingGuideLink(payload.alternates?.en);
      if (english) payload.alternates.en = english;
      if (Array.isArray(payload.directory)) {
        for (const entry of payload.directory) {
          const target = stagingGuideLink(entry?.path);
          if (target) {
            entry.originalPath ??= entry.path;
            entry.path = target;
          }
        }
        if (frontendEntry && payload.kind === "directory") {
          const entry = document.querySelector('script[type="module"][src^="/assets/index-"]');
          entry?.setAttribute("src", frontendEntry);
        }
      }
      marker.textContent = JSON.stringify(payload).replaceAll("<", "\\u003c");
    }
    return dom.serialize();
  } finally {
    dom.window.close();
  }
}

function isManagedApplicationPath(value: string): boolean {
  return /^\/(?:api|assets|admin|staff|agent|student|institution|embed|uploads|university-onboarding(?:-setup)?)(?:\/|$)/i.test(value);
}

function validRedirect(target: string): boolean {
  if (canonicalLookup(target) && !target.startsWith("//") && !isManagedApplicationPath(target)) return true;
  try {
    const url = new URL(target);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && ["portal.findandstudy.com", "www.dormbooking.com"].includes(url.hostname);
  } catch {
    return false;
  }
}

function fileRoute(value: Record<string, unknown>, root: string): FileRoute {
  const kind = value.kind;
  if (kind !== "page" && kind !== "asset" && kind !== "sitemap" && kind !== "style") throw new Error("legacy file kind");
  if (typeof value.file !== "string" || !/^(?:pages|media|discovery|style)\/[a-f0-9]{64}\.(?:html|xml|bin|css)$/.test(value.file)) {
    throw new Error("legacy file name");
  }
  if ((kind === "asset" && (typeof value.type !== "string" || !allowedAssetTypes.has(value.type)))
    || (kind !== "asset" && value.type !== fileTypes[kind])) throw new Error("legacy content type");
  const file = realpathSync(join(root, value.file));
  const inside = relative(root, file);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside) || !statSync(file).isFile()) {
    throw new Error("legacy file is outside its sealed snapshot");
  }
  return { kind, file, type: value.type as string };
}

function canAddToStaging(path: string, kind: unknown): boolean {
  if (kind === "asset") return /^\/legacy-site\/media\/[a-f0-9]{64}$/.test(path);
  if (kind === "style") return path === "/legacy-site/theme.css";
  if (kind !== "page" || /^\/(?:[a-z]{2}\/?)?$/i.test(path)) return false;
  return !/^\/(?:[a-z]{2}\/)?(?:about|agency(?:-application)?|blog|cities|contact|countries|destinations|guides|login|programs|register|services|universities|university-onboarding(?:-setup)?|legacy-site|wp-content|sitemap(?:_index)?\.xml|sitemaps|robots\.txt)(?:\/|$)/i.test(path);
}

function loadRoutes(path: string, additionsOnly: boolean, themed: boolean) {
  if (!isAbsolute(path)) throw new Error("legacy snapshot directory must be absolute");
  const root = realpathSync(path);
  const file = join(root, "routes.json");
  if (statSync(file).size > 16_000_000) throw new Error("legacy route manifest exceeds byte budget");
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { version?: number; inventoryCount?: number; routes?: unknown; drafts?: unknown };
  if (parsed.version !== 1 || typeof parsed.inventoryCount !== "number" || parsed.inventoryCount < 1
    || !parsed.routes || typeof parsed.routes !== "object" || Array.isArray(parsed.routes)) {
    throw new Error("legacy route manifest version or shape");
  }
  const routes = new Map<string, Route>();
  for (const [key, route] of Object.entries(parsed.routes)) {
    if (routes.size >= 60_000 || key !== canonicalLookup(key) || key.startsWith("//") || isManagedApplicationPath(key)
      || !route || typeof route !== "object" || Array.isArray(route)) throw new Error("unsafe or duplicate legacy route");
    const stagingKind = themed && route.kind === "redirect" ? "page" : route.kind;
    if (additionsOnly && !canAddToStaging(key, stagingKind)) {
      throw new Error("staging addition conflicts with an existing route");
    }
    if (route.kind === "gone" || route.kind === "not-found") routes.set(key, { kind: route.kind });
    else if (route.kind === "redirect") {
      if (typeof route.target !== "string" || !validRedirect(route.target)) throw new Error("unsafe legacy redirect");
      if (themed && (canonicalLookup(route.target) !== route.target || !canAddToStaging(route.target, "page"))) {
        throw new Error("staging addition conflicts with an existing route");
      }
      routes.set(key, { kind: "redirect", target: route.target });
    } else routes.set(key, fileRoute(route, root));
  }
  for (const route of routes.values()) {
    if (route.kind !== "redirect") continue;
    if (!themed && (route.target.startsWith("https://") || nativeRedirectTargets.has(route.target))) continue;
    const target = routes.get(canonicalLookup(route.target)!);
    if (target?.kind !== "page" && (themed || target?.kind !== "asset")) throw new Error("legacy redirect does not terminate at served content");
  }
  const drafts = new Set<string>();
  if (parsed.drafts !== undefined) {
    if (!themed || !Array.isArray(parsed.drafts) || parsed.drafts.length > routes.size) {
      throw new Error("invalid staging draft list");
    }
    for (const key of parsed.drafts) {
      if (typeof key !== "string" || routes.get(key)?.kind !== "page" || drafts.has(key)) {
        throw new Error("invalid staging draft route");
      }
      drafts.add(key);
    }
    for (const [key, route] of routes) {
      if (route.kind === "redirect" && drafts.has(route.target)) drafts.add(key);
    }
  }
  return { routes, drafts };
}

export function createLegacyPublicSite(options: {
  directory?: string;
  mode?: string;
  robotsMode: string;
  frontendEntry?: unknown;
}): RequestHandler {
  if (!options.directory) return (_req, _res, next) => next();
  const themed = options.mode === "staging-themed-additions";
  const additionsOnly = options.mode === "staging-additions" || themed;
  const staged = options.mode === "staging" || additionsOnly;
  const published = options.mode === "published" && options.robotsMode === "published";
  if (!staged && !published) throw new Error("legacy snapshot activation mode was not explicitly authorized");
  const { routes, drafts } = loadRoutes(options.directory, additionsOnly, themed);
  const frontendEntry = typeof options.frontendEntry === "string" && /^assets\/index-[\w-]+\.js$/.test(options.frontendEntry)
    ? "/" + options.frontendEntry : undefined;
  const hostname = staged ? stagingHost : productionHost;
  return (req, res, next) => {
    if (req.hostname !== hostname || (req.method !== "GET" && req.method !== "HEAD")) return next();
    const key = canonicalLookup(req.path);
    if (!key) return next();
    if (drafts.has(key) || drafts.has(key + "/")) {
      res.status(404).set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" })
        .type("text/plain").send("Not found");
      return;
    }
    const archived = routes.get(key);
    const successor = themed && archived?.kind === "page" ? stagingGuideSuccessors.get(key) : undefined;
    const route: Route | undefined = successor ? { kind: "redirect", target: successor } : archived;
    if (!route) {
      if (additionsOnly || !key.startsWith("/wp-content/")) return next();
      res.status(404).set("X-Robots-Tag", "noindex").type("text/plain").send("Not found");
      return;
    }
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cache-Control": staged ? "no-store" : "public, max-age=300",
      "X-FAS-Public-Migration": route.kind,
    });
    if (staged || route.kind === "gone" || route.kind === "not-found") res.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    if (route.kind === "gone") {
      res.status(410).type("text/plain").send("Gone");
      return;
    }
    if (route.kind === "not-found") {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    if (route.kind === "redirect") {
      const source = req.originalUrl.indexOf("?");
      const query = source < 0 ? "" : req.originalUrl.slice(source + 1);
      const tags = new URLSearchParams(query);
      const tracking = new URLSearchParams([...tags].filter(([key, value]) =>
        /^(?:utm_[a-z0-9_]{1,40}|gclid|gbraid|wbraid)$/i.test(key) && value.length <= 512));
      const target = !route.target.startsWith("https://") && tracking.size > 0
        ? route.target + "?" + tracking : route.target;
      res.redirect(301, target);
      return;
    }
    if (themed && route.kind === "page") {
      const startedAt = performance.now();
      void readFile(route.file, "utf8").then((html) => {
        if (!html.includes('id="staging-imported-page"') || !html.includes('nonce="__FAS_LEGACY_PAGE_NONCE__"')) {
          throw new Error("invalid themed staging page");
        }
        const nonce = randomBytes(18).toString("base64");
        const document = rewriteStagingGuideLinks(html, frontendEntry).replaceAll("__FAS_LEGACY_PAGE_NONCE__", nonce);
        res.set({
          "Content-Security-Policy": publicCatalogCsp(nonce),
          "Server-Timing": `archive-render;dur=${(performance.now() - startedAt).toFixed(1)}`,
        }).type(route.type).send(document);
      }).catch((error) => {
        if (!res.headersSent) res.status(503).type("text/plain").send("Content temporarily unavailable");
        else if (!res.writableEnded) next(error);
      });
      return;
    }
    if (route.kind === "page" || route.type === "image/svg+xml" || route.type === "application/pdf") {
      res.set("Content-Security-Policy", route.kind === "page"
        ? "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        : "sandbox; default-src 'none'");
    }
    res.type(route.type).sendFile(route.file, { cacheControl: false, dotfiles: "deny" }, (error) => {
      if (error && !res.headersSent) res.status(503).type("text/plain").send("Content temporarily unavailable");
      else if (error && !res.writableEnded) next(error);
    });
  };
}
