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
      writes = [], draftWrites=[];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(10000);
    const brief = {
      id: crypto.randomUUID(),
      channel_copy: { instagram: "Instagram caption", linkedin: "LinkedIn caption" },
      title: "Study in Istanbul",
      channels: ["facebook", "instagram", "linkedin"],
      status: "APPROVED",
      locales: ["tr"],
      content_kind: "POST",
      media_refs: [{kind:"image",ref:"synthetic-cover"}],
      caption: "Test copy",
      version: "1",
    };
    const accounts = ["meta", "instagram", "linkedin"].map((provider, i) => ({
      id: crypto.randomUUID(),
      provider,
      display_name: "Account " + i,
      status: "VERIFIED", integration_ready:true, integration_key:"fixture_"+i, account_key:"test_"+i,
      account_kind: i===1 ? "PROFILE" : "PAGE",
    }));
    const publications = Array.from({ length: 101 }, (_, i) => ({
      id: crypto.randomUUID(),
      title: "Publication " + (i + 1),
      slot_conflict:i===4||i===100?true:undefined,
      account_id: i===4||i===100 ? accounts[1].id : i===2||i===3 ? accounts[0].id : crypto.randomUUID(),
      program_name: "Test program " + (i + 1),
      delivery_blocked: i === 100,
      account_name: i===1 ? "Account 1" : "Account 0",
      channel: i===1 ? "instagram" : "facebook",
      last_error_code: i===1 ? "FIXTURE_RETRY" : null,
      time_zone: "UTC",
      scheduled_for: "2031-04-01T15:00:00Z",
      status: i===0 ? "PUBLISHED" : i===1 ? "FAILED" : "DRAFT",
    }));
    let targetMode="ok", targetReads=0, releaseTargets, targetStarted;
    const waitingForTarget=new Promise(resolve=>{targetStarted=resolve});
    const targetRows=accounts.map((a,i)=>({
      accountId:a.id, name:a.display_name, channel:brief.channels[i],
      caption:brief.channel_copy[brief.channels[i]]??brief.caption,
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
        if(p.endsWith("/catalog")){
          const item={destination:[11,"Demo country",null],university:[22,"Demo school","11"],program:[33,"Demo course","22"]}[url.searchParams.get("kind")];
          return route.fulfill({json:{data:item && url.searchParams.get("parent")===item[2]?[{id:item[0],name:item[1]}]:[],more:false}});
        }
        if(p.endsWith("/briefs")&&route.request().method()==="POST"){
          draftWrites.push(route.request().postDataJSON());
          return route.fulfill({json:{id:crypto.randomUUID()}});
        }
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
                media_refs: [],
                channels: ["youtube"],
                created_by_legacy_user_id: 97123,
              },
            ],
            workerHealth: [],
          };
        if (p.endsWith("/accounts")) json = { data: [...accounts,{...accounts[0],id:crypto.randomUUID(),account_key:"empty:test",integration_ready:false,integration_key:null,status:"DISCONNECTED"}] };
        if(p.endsWith("/account-integrations")) json={data:[{key:"instagram",name:"Instagram",category:"social"}]};
        if (p.endsWith("/targets")) {
          targetReads++;
          if (targetMode==="slow") await new Promise(resolve=>{releaseTargets=resolve;targetStarted()});
          if (targetMode==="error") return route.fulfill({status:503,json:{error:"FIXTURE_UNAVAILABLE"}});
          json = {data:targetMode==="empty" ? [] : targetMode==="lost" ? targetRows.slice(1)
            : targetMode==="changed" ? targetRows.map((t,i)=>i===1 ? {...t,caption:"New Instagram text"} : t)
            : targetMode==="locale" ? [...targetRows,...["tr","en"].map(locale=>({...targetRows[0],locale,caption:locale==="tr"?"Merhaba":"Hello"}))] : targetRows};
        }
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
        await page.getByRole("button",{name:"New brief",exact:true}).click();
        const editor=page.getByRole("dialog");
        for(const [label,id] of [["Destination","11"],["University","22"],["Program","33"]]){
          await editor.getByRole("combobox",{name:label,exact:true}).selectOption(id);
        }
        await editor.getByText(/Media needed for publication/).waitFor();
        await editor.getByRole("button",{name:"Facebook",exact:true}).click();
        await editor.locator("summary").filter({hasText:"Other channels"}).click();
        await editor.getByText(/Threads · Pinterest/).waitFor();
        assert.equal(await editor.getByRole("button",{name:"Threads"}).count(),0);
        await editor.locator("summary").filter({hasText:"Channel versions"}).click();
        await editor.getByRole("button",{name:"en · Curriculum"}).first().click();
        await editor.getByRole("button",{name:"tr · Application dates"}).first().click();
        for(const [lang,text] of [["tr","Merhaba"],["en","Hello"]]){
          await editor.locator("summary").filter({hasText:"Facebook · "+lang}).click();
          await editor.getByLabel("facebook:"+lang,{exact:true}).fill(text);
        }
        await editor.locator("summary").filter({hasText:"Preview"}).click();
        const draft=editor.getByRole("article",{name:"Preview"});
        await draft.getByText(/Explore the curriculum/).waitFor();
        await editor.getByRole("button",{name:"Facebook",exact:true}).last().click();
        await draft.getByText(/Başvuru tarihleri/).waitFor();
        assert.equal(await draft.getByText(/Explore the curriculum/).count(),0);
        for(const width of [375,820,1440]){
          await page.setViewportSize({width,height:900});
          assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+2),"brief overflow "+width);
        }
        await editor.getByRole("button",{name:"Cancel",exact:true}).click();
        await editor.waitFor({state:"hidden"});
        assert.equal(writes.length,0);
        assert.equal(await page.getByText("Another plan uses this account and time").count(),3);
        assert.equal(draftWrites.length,0);
        await page.getByRole("button",{name:"New brief",exact:true}).click();
        for(const label of ["Title","Objective","Audience"]){
          await editor.getByText(label,{exact:true}).first().locator("..").locator("input,textarea").first().fill("Demo "+label);
        }
        await editor.getByRole("button",{name:"Create draft",exact:true}).click();
        await editor.waitFor({state:"hidden"});
        assert.equal(draftWrites.length,1);
        const saved=draftWrites[0];
        assert.deepEqual([saved.destinationId,saved.universityId,saved.programId],[11,22,33]);
        assert.deepEqual(saved.locales,["tr","en"]);
        assert.equal(saved.channelCopy["facebook:tr"],"Merhaba");
        assert.equal(saved.channelCopy["facebook:en"],"Hello");
        assert.match(saved.channelCopy.facebook,/Başvuru tarihleri/);
        assert.match(saved.channelCopy.instagram,/Demo course.*Demo school.*Demo country/);
        assert.equal(saved.utm.medium,"social");
        console.log("CATALOG_OK local languages preview conflict widths mock save scoped ids");
        const entry = n => page.getByRole("tabpanel").getByRole("article").filter({has:page.getByText("Publication "+n,{exact:true})});
        await entry(1).getByText("Published",{exact:true}).waitFor();
        await entry(2).getByText("Failed",{exact:true}).waitFor();
        await entry(2).getByText("Account 1",{exact:true}).waitFor();
        await entry(2).getByText("FIXTURE_RETRY",{exact:true}).waitFor();
        assert.equal(await entry(1).getByText("FIXTURE_RETRY").count(),0);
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
        const account = n => dialog.getByRole("checkbox",{name:new RegExp("Account "+n)});
        await account(0).check();
        await account(1).check();
        await dialog.getByText("Test copy",{exact:true}).waitFor();
        await dialog.getByText("Instagram caption",{exact:true}).waitFor();
        for(const width of [320,390,820,1440]){
          await page.setViewportSize({width,height:800});
          assert.ok(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+2),"planning overflow "+width);
        }
        const when = dialog.locator("input[type=datetime-local]");
        const save = dialog.getByRole("button", { name: "Create draft" });
        for (const time of ["2030-03-10T02:30", "2030-11-03T01:30"]) {
          await when.fill(time);
          assert.ok(await save.isDisabled());
        }
        await when.fill("2030-11-03T09:30");
        targetMode="slow";
        await save.click();
        await dialog.getByText("Checking accounts…").waitFor({timeout:5000});
        assert.ok(await save.isDisabled());
        assert.equal(writes.length,0);
        await waitingForTarget;
        assert.ok(releaseTargets);
        targetMode="error";
        releaseTargets();
        await dialog.getByText(/Could not check accounts/).waitFor({timeout:5000});
        assert.ok(await save.isDisabled());
        assert.equal(await dialog.getByRole("checkbox").count(),0);
        targetMode="lost";
        await dialog.getByRole("button",{name:"Retry"}).click();
        await dialog.getByText(/Account or caption changed/).waitFor({timeout:5000});
        assert.equal(await account(0).count(),0);
        assert.ok(await account(1).isChecked());
        assert.equal(writes.length,0);
        targetMode="changed";
        await save.click();
        await dialog.getByText(/Accounts · 0\/20/).waitFor({timeout:5000});
        assert.ok(await save.isDisabled());
        assert.equal(writes.length,0);
        await account(1).check();
        await dialog.getByText("New Instagram text").waitFor();
        targetMode="empty";
        await save.click();
        await dialog.getByText("No eligible accounts").waitFor({timeout:5000});
        assert.ok(await save.isDisabled());
        assert.equal(writes.length,0);
        const reads = targetReads;
        await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
        targetMode="ok";
        await page.getByRole("button",{name:"Plan publication"}).click();
        await dialog.locator("select").first().selectOption(brief.id);
        await account(0).waitFor({timeout:5000});
        assert.ok(targetReads>reads);
        assert.ok(!await account(0).isChecked() && !await account(1).isChecked());
        await account(0).check();
        await account(1).check();
        await when.fill("2030-11-03T09:30");
        await save.click();
        await dialog.waitFor({ state: "hidden" });
        assert.equal(writes.length, 1);
        assert.deepEqual(writes[0].targets,targetRows.slice(0,2).map(({accountId,channel})=>({accountId,channel})));
        assert.equal(writes[0].timeZone,"America/New_York");
        console.log("PLAN_OK refresh delay retry removal caption empty reopen multi-account DST mobile");
        assert.equal(writes[0].scheduledFor, "2030-11-03T14:30:00.000Z");
        // Retain the original Facebook + LinkedIn draft scenario alongside Facebook + Instagram.
        await page.getByRole("button",{name:"Plan publication"}).click();
        await dialog.locator("select").first().selectOption(brief.id);
        await account(2).waitFor();
        assert.equal(await dialog.getByRole("checkbox").count(), 3);
        for (const check of await dialog.getByRole("checkbox").all()) await check.check();
        await dialog.getByText("LinkedIn caption",{exact:true}).waitFor();
        await account(1).uncheck();
        await when.fill("2030-11-03T09:30");
        await save.click();
        await dialog.waitFor({state:"hidden"});
        assert.equal(writes.length,2);
        assert.deepEqual(writes[1].targets,[targetRows[0],targetRows[2]].map(({accountId,channel})=>({accountId,channel})));
        assert.equal(writes[1].scheduledFor,"2030-11-03T14:30:00.000Z");
        console.log("LEGACY_PAIR_OK Facebook LinkedIn");
        targetMode="locale";
        await page.getByRole("button",{name:"Plan publication"}).click();
        await dialog.locator("select").first().selectOption(brief.id);
        const languageChoice=lang=>dialog.getByRole("checkbox",{name:new RegExp("facebook "+lang,"i")});
        await languageChoice("en").check();
        await dialog.getByText("Hello",{exact:true}).waitFor();
        await languageChoice("tr").check();
        assert.equal(await languageChoice("en").isChecked(),false);
        await dialog.getByText("Merhaba",{exact:true}).waitFor();
        await when.fill("2030-11-03T10:30");
        await save.click();
        await dialog.waitFor({state:"hidden"});
        assert.deepEqual(writes[2].targets,[{accountId:targetRows[0].accountId,channel:"facebook",locale:"tr"}]);
        targetMode="ok";
        console.log("LANGUAGE_OK");
        await page.getByRole("tab", { name: "Content", exact: true }).click();
        const content = page.getByRole("tabpanel");
        await content
          .locator("summary")
          .filter({ hasText: "facebook" })
          .click();
        const preview = content.getByRole("article", { name: "Preview" });
        await preview.getByText("Test copy").waitFor();
        await content.getByRole("button",{name:"Instagram",exact:true}).click();
        await preview.getByText("Instagram caption").waitFor();
        assert.equal(await preview.getByText("Test copy").count(),0);
        await content.getByRole("button",{name:"Facebook",exact:true}).click();
        await preview.getByText("Test copy").waitFor();
        assert.equal(await preview.getByText("Instagram caption").count(),0);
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
