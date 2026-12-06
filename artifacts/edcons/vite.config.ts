import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { copyFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { configureProxyCleanup } from "./dev/proxyCleanup";

const isBuild = process.argv.includes("build");
// A deployable public build must not inherit NODE_ENV=test from the CI test
// runner: that bundles React's development runtime and dev-only overlays.
if (isBuild) process.env.NODE_ENV = "production";
const isProd = process.env.NODE_ENV === "production";

const rawPort = process.env.PORT;
const port = rawPort ? Number(rawPort) : 3000;

if (!isBuild && !rawPort) {
  throw new Error(
    "PORT environment variable is required for dev server.",
  );
}

const basePath = process.env.BASE_PATH || "/";
const siteBaseUrl = (process.env.BASE_URL || "https://findandstudy.com").replace(/\/$/, "");

const injectSiteBaseUrl = {
  name: "inject-site-base-url",
  transformIndexHtml(html: string) {
    return html.replace(/__SITE_BASE_URL__/g, siteBaseUrl);
  },
};

export default defineConfig({
  base: basePath,
  plugins: [
    {
      name: "university-onboarding-setup-workbook",
      apply: "build",
      closeBundle() {
        const require = createRequire(import.meta.url);
        const xlsxPath = path.join(path.dirname(require.resolve("xlsx")), "dist", "xlsx.full.min.js");
        copyFileSync(xlsxPath, path.resolve(import.meta.dirname, "dist/public/university-onboarding-setup/xlsx.full.min.js"));
      },
    },
    {
      name: 'bounded-ui-locale-packs',
      enforce: 'pre',
      load(id) {
        const match = /\/src\/lib\/i18n\/translations\/([a-z]{2})\.json\?ui-part=([01])&raw$/.exec(id);
        if (!match) return;
        const file = id.split('?')[0];
        this.addWatchFile(file);
        const source = JSON.parse(readFileSync(file, 'utf8'));
        const part = Number(match[2]);
        const values = Object.fromEntries(Object.entries(source.uiText || {}).filter(([key]) => parseInt(key.slice(-1), 16) % 2 === part));
        return `export default ${JSON.stringify(values)};`;
      },
      transform(code, id) {
        if (!/\/src\/lib\/i18n\/translations\/[a-z]{2}\.json(?:\?import)?$/.test(id)) return;
        const source = JSON.parse(code);
        delete source.uiText;
        return { code: JSON.stringify(source), map: null };
      },
    },
    injectSiteBaseUrl,
    react(),
    tailwindcss(),
    // Bundle analysis (opt-in): ANALYZE=1 pnpm --filter @workspace/edcons build
    // → dist/stats.html treemap. devDependency only, never in prod runtime.
    ...(isBuild && process.env.ANALYZE
      ? [
          (await import("rollup-plugin-visualizer")).visualizer({
            filename: "dist/stats.html",
            gzipSize: true,
            template: "treemap" as const,
          }),
        ]
      : []),
    ...(process.env.NODE_ENV !== "production"
      ? [
          runtimeErrorOverlay({
            filter: (error: Error) => {
              if (error.message === "(unknown runtime error)") return false;
              if (error.message?.includes("HTTP 401")) return false;
              if (error.message?.includes("HTTP 403")) return false;
              return true;
            },
          }),
        ]
      : []),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, ".."),
            }),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
    dedupe: ["react", "react-dom", "@tanstack/react-query"],
  },
  root: path.resolve(import.meta.dirname),
  esbuild: isProd
    ? { drop: ["console", "debugger"] }
    : undefined,
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    // The API SSR shell reads this manifest to preload only the active locale
    // and public route chunk. This removes a mobile network waterfall without
    // pulling portal-only modules into the anonymous entry bundle.
    manifest: true,
    // Production maps must not be published with the static web root. Enable
    // hidden maps only for an explicit private error-monitoring upload step.
    sourcemap: !isProd && process.env.GENERATE_SOURCEMAPS === "1" ? "hidden" : false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const uiLocale = /\/translations\/([a-z]{2})\.json\?ui-part=([01])&raw$/.exec(id);
          if (uiLocale) return `ui-text-${uiLocale[1]}-${uiLocale[2]}`;
          if (!id.includes("node_modules")) return undefined;
          // The Pages-only static preview renderer must remain lazy. Bundling
          // react-dom/server.browser with the public React runtime makes every
          // anonymous visitor download an editor-only rendering engine.
          if (id.includes("/react-dom/server.browser") || id.includes("/react-dom/cjs/react-dom-server")) {
            return "detail-preview-renderer";
          }
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/") || id.includes("react/jsx-runtime")) {
            return "vendor-react";
          }
          if (id.includes("@tanstack/react-query")) return "vendor-react";
          // Do not collapse every Radix package into one eagerly preloaded
          // chunk. Public navigation needs only Slot/Button; a forced shared
          // chunk pulled dialogs, menus, selects and other portal-only code
          // into every anonymous visit.
          if (id.includes("react-phone-number-input") || id.includes("libphonenumber-js")) {
            return "vendor-phone";
          }
          // Keep PDF libraries inside the lazy feature chunk that imports
          // them. A named manual chunk made Vite preload ~127 KB gzip of PDF
          // code from index.html for every visitor, including users who never
          // open Course Finder / proposal generation.
          if (id.includes("/xlsx/")) return "vendor-excel";
          if (id.includes("/framer-motion/")) return "vendor-motion";
          if (id.includes("@dnd-kit/") || id.includes("@hello-pangea/dnd")) return "vendor-dnd";
          // One icon chunk avoids dozens of latency-bound HTTP/1 requests in
          // the local/mobile fallback path. Unlike the former Radix bucket it
          // remains small and tree-shaken enough for the public budget.
          if (id.includes("/lucide-react/") || id.includes("/react-icons/")) return "vendor-icons";
          // NOTE: recharts/d3/victory-vendor are deliberately NOT manually
          // chunked. Splitting them into a separate vendor chunk created a
          // circular chunk (vendor-charts <-> vendor-react) whose ES-module
          // init order broke production at runtime ("Cannot access 'S' before
          // initialization" -> blank screen on every page). They stay in the
          // lazy dashboard route chunks, which loads them on demand anyway.
          if (id.includes("/wouter/")) return "vendor-router";
          return undefined;
        },
      },
    },
  },
  server: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
    proxy: {
      "/api": {
        target: process.env.API_PROXY_TARGET || "http://localhost:8080",
        changeOrigin: true,
        configure: configureProxyCleanup,
      },
    },
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
