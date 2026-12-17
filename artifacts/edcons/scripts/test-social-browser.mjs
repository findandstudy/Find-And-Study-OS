import { createRequire } from "node:module";
import { resolve, sep, extname } from "node:path";
import assert from "node:assert/strict";
const { chromium } = createRequire(
  new URL("../../api-server/package.json", import.meta.url),
)("playwright-core");
const root = resolve("dist/public"),
  base = "http://127.0.0.1:48891";
const browser = await chromium.launch({
  args: ["--disable-background-networking", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND"],
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
try {
  for (const [ready, language] of [
    [false, "en"],
    [true, "en"],
    [true, "ar"],
  ]) {
    const role = "super_admin",
      page = await browser.newPage({
        offline: true,
        serviceWorkers: "block",
        timezoneId: "America/New_York",
      });
    const errors = [],
      calls = [],
      writes = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(10000);
    const brief = {
      id: crypto.randomUUID(),
      channel_copy: { linkedin: "LinkedIn caption" },
      title: "Study in Istanbul",
      channels: ["facebook", "linkedin"],
      status: "APPROVED",
      locales: ["tr"],
      content_kind: "POST",
      media_refs: [],
      caption: "Test copy",
      version: "1",
    };
    const accounts = ["meta", "linkedin"].map((provider, i) => ({
      id: crypto.randomUUID(),
      provider,
      display_name: "Account " + i,
      status: "VERIFIED", integration_ready:true, integration_key:"fixture_"+i, account_key:"test_"+i,
      account_kind: "PAGE",
    }));
    const publications = Array.from({ length: 101 }, (_, i) => ({
      id: crypto.randomUUID(),
      title: "Publication " + (i + 1),
      program_name: "Test program " + (i + 1),
      delivery_blocked: i === 100,
      account_name: "Account 0",
      channel: "facebook",
      time_zone: "UTC",
      scheduled_for: "2031-04-01T15:00:00Z",
      status: "DRAFT",
    }));
    let ads = 0, creativeReads = 0, creativeUnavailable = true;
    let fixtureReady = false, checks = 0;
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
          permissions: [
            "dashboard.view",
            "social.manage",
            "social.approve",
            "social.view",
          ],
          language,
        };
      if (p.includes("agents/me"))
        json = { accessTier: "full", status: "active" };
      if (p === "/api/settings/client") json = { companyName: "Find & Study" };
      if (p === "/api/settings/available-years") json = { years: [2026] };

      if (p.startsWith("/api/social/")) {
        calls.push(p);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        json = { data: [] };
        if (p.endsWith("/creative-requests")) {
          creativeReads++;
          if (creativeUnavailable)
            return route.fulfill({status:503,json:{error:"TEST_UNAVAILABLE"}});
          json = { data: [], creativeGate: { enabled: false } };
        }
        if (p.endsWith("/performance"))
          json = {
            data: [],
            providerConnectionGate: { enabled: false },
            totals: { total: 2, observed: 1, oldest_observation: "2031-04-01T15:00:00Z", newest_observation: "2031-04-01T15:00:00Z" },
          };
        if (p.endsWith("/attribution"))
          json = {
            period: { from: "2026-12-01", to: "2026-12-16" },
            summary: {},
            providerMetrics: {},
            spendByCurrency: [],
            briefs: [],
            applicationStages: [],
            groups: [],
          };
        if (p.endsWith("/context"))
          json = {
            enabled: ready,
            mode: "manage",
            tenantId: "test",
            organizationId: "test",
            workerScopeReady: fixtureReady, publisherConfigured:fixtureReady, providerConnectionGate:{enabled:fixtureReady,allowedProviders:["meta"]},
          };
        if (p.endsWith("/overview"))
          json = {
            briefCounts: [{ status: "APPROVED", count: 1 }],
            accountCounts: [],
            publicationCounts: [],
            briefs: [
              brief,
              {
                ...brief,
                id: crypto.randomUUID(),
                channel_copy: {},
                title: "Video draft",
                status: "DRAFT",
                content_kind: "VIDEO",
                channels: ["youtube"],
                created_by_legacy_user_id: 97123,
              },
            ],
            workerHealth: [],
          };
        if (p.endsWith("/accounts")) json = { data: [...accounts,{...accounts[0],id:crypto.randomUUID(),account_key:"empty:test",integration_ready:false,integration_key:null,status:"DISCONNECTED"}] };
        if(p.endsWith("/account-integrations")) json={data:[{key:"instagram",name:"Instagram",category:"social"}]};
        if (p.endsWith("/targets"))
          json = {
            data: accounts.map((a, i) => ({
              accountId: a.id,
              name: a.display_name,
              channel: i ? "linkedin" : "facebook",
              caption: i ? "LinkedIn caption" : "Test copy",
            })),
          };
        if (p.endsWith("/publications"))
          json = {
            data: publications.slice(offset, offset + 50),
            more: offset < 100,
          };
        if (p.endsWith("/ad-campaigns") && ++ads === 1)
          return route.fulfill({
            status: 503,
            json: { error: "TEST_UNAVAILABLE" },
          });
        if (route.request().method() === "POST") {
          writes.push(route.request().postDataJSON());
          json = { id: crypto.randomUUID() };
          if(p.endsWith("/verify")){
            assert.equal(p,"/api/social/accounts/"+accounts[0].id+"/verify");
            json={status:"VERIFIED",outcome:++checks===1?"RETRYABLE_FAILURE":"VERIFIED"};
          }
        }
      }
      return route.fulfill({ json });
    });
    await page.addInitScript((lang) => {
      localStorage.setItem("edcons_lang_last_user", "97123");
      localStorage.setItem("edcons_lang_hint_97123", lang);
    }, language);
    await page.goto(base + "/admin/social");
    try {
      if (!ready) {
        await page.getByText("Organization not ready.").waitFor();
        assert.deepEqual(calls, ["/api/social/context"]);
      } else {
        await page
          .getByText("Publication 1", { exact: true })
          .first()
          .waitFor();
        for (const width of [375, 820, 1440]) {
          await page.setViewportSize({ width, height: 960 });
          assert.ok(
            await page
              .getByRole("tabpanel")
              .evaluate((e) => e.scrollWidth <= e.clientWidth + 2),
            "calendar overflow " + width,
          );
        }
        if (language === "ar") {
          await page.locator('html[dir="rtl"]').waitFor({ state: "attached" });
          await page.getByRole("button", { name: "جدولة · النشر" }).waitFor();
          assert.deepEqual(errors, []);
          console.log("SOCIAL_RTL_OK");
          await page.close();
          continue;
        }
        const dates = page.getByRole("tabpanel").locator('input[type="date"]');
        await page.getByRole("button",{name:"Week",exact:true}).click();
        assert.equal(Date.parse(await dates.last().inputValue())-Date.parse(await dates.first().inputValue()),6*86400000);
        await page.getByRole("button",{name:"Month",exact:true}).click();
        assert.ok((await dates.first().inputValue()).endsWith("-01"));
        for (const n of [51, 101]) {
          await page.getByRole("button", { name: "Next", exact: true }).click();
          await page.getByText("Publication " + n, { exact: true }).waitFor();
        }
        await page.getByText("Test program 101",{exact:true}).waitFor();
        await page.getByText(/On hold until prior/).waitFor();
        await page.getByRole("button", { name: "Plan publication" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.locator("select").first().selectOption(brief.id);
        for (const check of await dialog.getByRole("checkbox").all())
          await check.check();
        await dialog.getByText("Account 0", { exact: false }).waitFor();
        await dialog.getByRole("checkbox").first().check();
        await dialog.getByRole("checkbox").last().check();
        const when = dialog.locator("input[type=datetime-local]");
        const save = dialog.getByRole("button", { name: "Create draft" });
        for (const time of ["2030-03-10T02:30", "2030-11-03T01:30"]) {
          await when.fill(time);
          assert.ok(await save.isDisabled());
        }
        await when.fill("2030-11-03T09:30");
        await save.click();
        await dialog.waitFor({ state: "hidden" });
        assert.equal(writes.length, 1);
        assert.equal(writes[0].targets.length, 2);
        assert.equal(writes[0].scheduledFor, "2030-11-03T14:30:00.000Z");
        await page.getByRole("tab", { name: "Content", exact: true }).click();
        const content = page.getByRole("tabpanel");
        await content
          .locator("summary")
          .filter({ hasText: "facebook" })
          .click();
        const preview = content.getByRole("article", { name: "Preview" });
        await preview.getByText("Test copy").waitFor();
        await content
          .getByRole("button", { name: "LinkedIn", exact: true })
          .click();
        await preview.getByText("LinkedIn caption").waitFor();
        assert.equal(await preview.getByText("Test copy").count(), 0);
        await content
          .locator('input[type="file"][accept="video/mp4"]')
          .waitFor();
        assert.ok(
          await content
            .getByRole("button", { name: "Submit", exact: true })
            .isDisabled(),
        );
        await page.getByRole("tab", { name: "AI studio" }).click();
        const alert=page.getByRole("tabpanel").getByRole("alert").filter({hasText:"Could not load this list."});
        await alert.waitFor();
        const readsBeforeRetry = creativeReads;
        creativeUnavailable = false;
        await alert.getByRole("button",{name:"Retry"}).click();
        await alert.waitFor({state:"hidden"});
        assert.ok(creativeReads > readsBeforeRetry);
        await page.getByRole("tab",{name:"Performance",exact:true}).click();
        await page.getByText(/Measurement times · UTC/).waitFor();
        await page.getByRole("tab", { name: "CRM attribution" }).click();
        await page
          .getByRole("tabpanel")
          .locator("select")
          .selectOption("account");
        await page.getByRole("tab", { name: "Advertising" }).click();
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await page.getByText("No ad campaigns yet.").waitFor();
        await page.getByRole("tab",{name:"Accounts",exact:true}).click();
        await page.getByText("Publishing service configuration is incomplete.").waitFor();
        assert.equal(await page.getByRole("button",{name:"Verify connection",exact:true}).first().isDisabled(),true);
        await page.getByRole("button",{name:"Link integration"}).click();
        const modal=page.getByRole("dialog");
        assert.equal(await modal.locator("input[value='empty:test']").isDisabled(),true);
        const submit=modal.getByRole("button",{name:"Link integration"});
        assert.equal(await submit.isDisabled(),true);
        await modal.locator("select:enabled").selectOption("instagram");
        assert.equal(await submit.isEnabled(),true);
        fixtureReady=true;
        await page.reload();
        await page.getByRole("tab",{name:"Accounts",exact:true}).click();
        const verify=page.getByRole("button",{name:"Verify connection",exact:true});
        assert.equal(await verify.last().isDisabled(),true);
        await verify.first().click();
        await page.getByText("Verification inconclusive. Try again.").first().waitFor({timeout:5000});
        assert.equal(await page.getByText("Account access verified").count(),0);
        await verify.first().click();
        await page.getByText("Account access verified").first().waitFor({timeout:5000});
        assert.equal(checks,2);
      }
      assert.deepEqual(errors, []);
      console.log("SOCIAL_BROWSER_OK", ready, writes.length);
    } catch (e) {
      console.error(
        "ui",
        calls.slice(-14),
        await page.locator("details").allTextContents(),
        errors.slice(0, 1),
        (await page.locator("body").innerText()).slice(-350),
      );
      throw e;
    }
    await page.close();
  }
} finally {
  await browser.close();
}
