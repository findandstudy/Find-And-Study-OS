import { createRequire } from "node:module";
import { resolve, sep, extname } from "node:path";
import assert from "node:assert/strict";
const { chromium } = createRequire(
  new URL("../../api-server/package.json", import.meta.url),
)("playwright-core");
const root = resolve("dist/public"),
  base = "https://staging.findandstudy.com";
const browser = await chromium.launch({
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
try {
  for (const [role, area] of [
    ["super_admin", "admin"],
    ["student", "student"],
    ["agent", "agent"],
    ["staff", "staff"],
    ["sub_agent", "agent"],
  ]) {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const admin = role === "super_admin";
    const event = {
      id: crypto.randomUUID(),
      title: "Exploring new programmes",
      description: "Welcome",
      slots: [],
      venue: "",
      meeting: "",
      kind: "webinar",
      mode: "online",
      zone: "Europe/Istanbul",
      duration: 60,
      start: new Date(Date.now() + 86400000).toISOString(),
      status: "published",
      channels: ["email"],
      revision: 1,
      audiences: ["agent"],
      replies: [],
      jobs: [],
      yes: 3,
      no: 2,
      attended: 0,
    };
    let votes = 0;
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url()),
        p = url.pathname;
      if (url.origin !== base) return route.abort();
      if (!p.startsWith("/api/")) {
        const file = resolve(root, extname(p) ? p.slice(1) : "index.html");
        if (!file.startsWith(root + sep)) return route.abort();
        return route.fulfill({ path: file }).catch(() => route.abort());
      }
      if (p.endsWith("/events"))
        return route.fulfill({ contentType: "text/event-stream", body: "" });
      let json = [];
      if (p.includes("notification-preferences"))
        json = { preferences: { popup: false } };
      if (p === "/api/auth/me")
        json = {
          id: 97123,
          role,
          firstName: "Test",
          lastName: "User",
          email: "viewer@example.invalid",
          isActive: true,
          emailVerified: true,
          accessMode: "approved",
          permissions: ["dashboard.view"],
          language: "en",
        };
      if (p.includes("agents/me"))
        json = { accessTier: "full", status: "active" };
      if (p === "/api/settings/client") json = { companyName: "Find & Study" };
      if (p === "/api/settings/available-years") json = { years: [2026] };
      if (p.startsWith("/api/webinars")) json = { admin, events: [event] };
      if (p.endsWith("/answer")) {
        votes++;
        event.mine = route.request().postDataJSON();
        json = { ok: true };
      }
      if (p === "/api/webinars/options")
        json = {
          email: { templates: [], accounts: [] },
          whatsapp: { templates: [], accounts: [] },
        };
      if (p === "/api/work-pipelines/options")
        json = { branches: [], people: [] };
      return route.fulfill({ json });
    });
    await page.goto(base + "/" + area + "/events");
    await page.getByText(event.title).first().waitFor();
    const widths = async () => {
      for (const width of [375, 820, 1440]) {
        await page.setViewportSize({ width, height: 950 });
        assert.ok(
          await page
            .locator(".webinars")
            .evaluate((node) => node.scrollWidth <= node.clientWidth + 2),
          "overflow " + width,
        );
      }
    };
    await widths();
    await page.getByText("View details", { exact: true }).click();
    await page.getByText("Event details", { exact: true }).first().waitFor();
    await widths();
    if (admin) {
      await page.getByText("Edit or reschedule").click();
      await page.getByText("Add reminder").click();
      await widths();
    } else {
      await page.getByText("I’ll attend", { exact: true }).click();
      await page.getByText("You’re going").waitFor();
      await page.getByText("I can’t attend", { exact: true }).click();
      await page.getByText("You declined").waitFor();
      assert.equal(votes, 2);
    }
    assert.deepEqual(errors, []);
    console.log("WEBINAR_BROWSER_OK", role);
    await page.close();
  }
} finally {
  await browser.close();
}
