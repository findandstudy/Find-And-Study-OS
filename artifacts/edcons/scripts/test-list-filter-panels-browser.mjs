// Exercise the real compiled routes against isolated, intercepted fixtures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const origin = "http://127.0.0.1:4191";
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
const routes = {
  "/staff/applications": 9, "/staff/leads": 9, "/staff/students": 8, "/staff/pipelines": 2,
  "/agent/leads": 2, "/agent/students": 4, "/agent/applications": 2,
};

async function run(width, height, language, theme) {
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block" });
  const errors = [];
  let role, reference;
  page.setDefaultTimeout(8500);
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(({ language, theme }) => {
    localStorage.setItem("edcons_lang", language);
    localStorage.setItem("edcons_theme", theme);
  }, { language, theme });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (!p.startsWith("/api/")) {
      const file = path.resolve(root, path.extname(p) ? p.slice(1) : "index.html");
      if (!file.startsWith(root)) return route.abort();
      try { return await route.fulfill({ path: file }); } catch { return route.abort(); }
    }
    if (p.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": test\n\n" });
    let json = [];
    if (p === "/api/auth/me") json = { id: 1331, role, firstName: "Filter", lastName: "Demo",
      email: "filter@example.invalid", language, isActive: true, emailVerified: true,
      permissions: ["students", "leads", "applications"], agentStaffPermissions: ["students","leads","applications"] };
    else if (p === "/api/settings/available-years") json = { years: [2026] };
    else if (p === "/api/settings/client") json = { companyName: "Example" };
    else if (p === "/api/agents/me") json = { companyName: "Test agency" };
    else if (p === "/api/work-pipelines/feature") json = { enabled: true };
    else if (p === "/api/work-pipelines/options") json = { people: [], sources: [], canManage: true };
    else if (p === "/api/work-pipelines") json = { items: [], nextOffset: null };
    else if (p.startsWith("/api/pipeline-stages/")) json = [
      { id: 1, key: "new", name: "First", label: "First", color: "#64748b", order: 0 },
    ];
    else if (["/api/leads", "/api/applications", "/api/students"].includes(p))
      json = { data: [], meta: { page: 1, total: 0, limit: 25, totalPages: 1 } };
    else if (p === "/api/notification-preferences") json = { preferences: { popup: false, sound: false, browser: false } };
    else if (p.includes("/branding/logo")) return route.fulfill({ status: 404 });
    return route.fulfill({ json });
  });

  try {
    for (const [route, count] of Object.entries(routes)) {
      role = route.startsWith("/agent/") ? "agent" : "super_admin";
      await page.goto(origin + route);
      const trigger = page.locator("[data-list-filter-trigger]");
      // First visit resets legacy preferences. Start measurements as a returning user.
      if (!reference) {
        await trigger.waitFor();
        if (await page.evaluate(() => !localStorage.getItem("edcons_theme"))) await page.reload();
      }
      await page.waitForFunction(wanted => document.documentElement.classList.contains("dark") === wanted, theme === "dark");
      await trigger.click();
      const panel = page.locator("[data-list-filter-panel]");
      await panel.waitFor();
      const fields = panel.locator("[data-filter-fields]");
      await panel.evaluate(async el => Promise.all(el.getAnimations().map(a => a.finished)));
      const rect = await panel.boundingBox();
      assert(rect && rect.y >= -1 && rect.x >= -1 && rect.y + rect.height <= height + 1 && rect.x + rect.width <= width + 1);
      const controls = await fields.locator("label").evaluateAll(labels => labels.map(label => {
        const node = label.control;
        if (!node) throw new Error("Missing association for " + label.textContent);
        const s = getComputedStyle(node), icon = node.querySelector(".select-chevron");
        return { label: label.textContent, id: node.id, kind: node.getAttribute("role"),
          frame: [s.borderColor, s.borderWidth, s.borderRadius, s.height, s.fontSize, s.fontWeight,
            s.paddingInlineStart, s.paddingInlineEnd, s.boxShadow, s.backgroundColor,
            icon && getComputedStyle(icon).width] };
      }));
      assert.equal(controls.length, count);
      assert.equal(new Set(controls.map(c => c.id)).size, count);
      assert.equal(new Set(controls.map(c => c.label)).size, count);
      if (!reference) {
        const sample = controls.find(c => c.kind === "combobox");
        if (language === "en") assert.equal(sample.label, "University Type");
        reference = sample.frame;
        assert.equal(reference[1], "1px");
        assert.notEqual(reference[8], "none");
        assert.ok(reference.at(-1));
      }
      for (const control of controls) assert.deepEqual(control.frame, reference, route + " " + control.label);
      assert(await fields.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      const footer = panel.locator("button").last();
      const footerY = (await footer.boundingBox()).y;
      await fields.evaluate(el => { el.scrollTop = el.scrollHeight; });
      assert.equal((await footer.boundingBox()).y, footerY);
      if (route === "/staff/applications") {
        const combo = panel.locator('[role="combobox"]').first();
        await combo.click();
        await page.getByRole("listbox").waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("listbox").waitFor({state:"hidden"});
        const multi = panel.locator("[data-searchable-filter]").last();
        await multi.click();
        const menu = page.locator("[data-searchable-filter-options]");
        const search = menu.getByRole("textbox");
        await search.fill("no-match-0000");
        assert.equal(await menu.getByRole("checkbox").count(), 0);
        await search.fill("");
        await menu.getByRole("checkbox").first().click();
        await menu.getByRole("checkbox").nth(1).click();
        assert.equal(await menu.locator('[aria-checked="true"]').count(), 2);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        assert(await panel.isVisible());
        await panel.locator("button").first().click();
        assert.equal(await fields.locator('button[aria-label]').count(), 0);
      }
      await footer.click();
      await panel.waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      console.log("PASS", route, width, height, language, theme, count);
    }
  } catch (err) {
    console.error("FAIL", page.url(), language, errors.slice(0, 2));
    throw err;
  } finally { await page.close(); }
}

try {
  await run(1440, 900, "en", "light");
  await run(375, 667, "tr", "light");
  await run(768, 1024, "ar", "dark");
  await run(844, 390, "en", "dark");
} finally { await browser.close(); }
