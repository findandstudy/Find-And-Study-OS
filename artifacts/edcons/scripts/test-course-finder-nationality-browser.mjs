// Real built UI with synthetic intercepted API only. No external requests or business writes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const target = path.resolve(root, path.extname(pathname) ? pathname.slice(1) : "index.html");
    if (!target.startsWith(root + path.sep)) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", ({ ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" })[path.extname(target)] || "text/html");
    res.end(await readFile(target));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
await mkdir("/tmp/course-finder-nationality-browser", { recursive: true });
const countries = [{ code: "PK", name: "Pakistan" }, { code: "TR", name: "Türkiye" }];
const program = { id: 101, name: "TEST Nationality Engineering", universityId: 201, universityName: "TEST Nationality University", country: "Türkiye", city: "Istanbul", degree: "Bachelor", language: "English", duration: "4 Years", tuitionFee: 10000, discountedFee: null, currency: "USD", feeType: "Per Year", universityType: "Private", universityStatus: "open", scholarship: 0, intakes: "September", tuition: { status: "unverified", amount: null, currency: null } };
const catalogueOnlyProgram = { ...program, id: 102, name: "TEST General Catalogue Programme" };
const facets = { countries: ["Türkiye"], cities: ["Istanbul"], universityTypes: ["Private"], universities: [{ id: 201, name: program.universityName }], degrees: ["Bachelor"], languages: ["English"], fields: [], feeRange: { min: 10000, max: 10000 } };
try {
  for (const [role, locale, width, known] of [[null, "en", 1440, false], [null, "tr", 390, false], ["student", "tr", 390, true], ["agent", "ar", 390, false], ["staff", "en", 1440, false], ["super_admin", "en", 1440, false]]) {
    const canBrowse = role !== "student";
    const page = await browser.newPage({ viewport: { width, height: 950 } });
    const errors = [], writes = [], reads = [];
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(lang => localStorage.setItem("edcons_lang", lang), locale);
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== base) { await route.abort(); return; }
      if (!url.pathname.startsWith("/api/")) { await route.continue(); return; }
      let body = [], status = 200;
      if (url.pathname === "/api/auth/me") {
        if (role) body = { id: 987654, role, firstName: "SYNTHETIC", lastName: "NATIONALITY", email: "nat-browser@findandstudy.com", language: locale, isActive: true, emailVerified: true, permissions: [] };
        else { status = 401; body = { error: "Unauthorized" }; }
      } else if (url.pathname === "/api/course-finder/applicant-context") body = { schemaVersion: 1, authorizationEffect: "NONE", countries, nationalityCode: known ? "PK" : null, source: known ? "student" : "missing" };
      else if (url.pathname === "/api/course-finder" || url.pathname === "/api/course-finder/filters") {
        assert.equal(url.searchParams.has("enrollmentFee"),false,"removed filter must not survive in outgoing search or facet queries");
        reads.push(url.searchParams);
        if (!role) assert.equal(url.searchParams.get("scope"), "public");
        const applicantSearch = url.searchParams.get("applicationSearch") === "1";
        if (applicantSearch) assert.equal(url.searchParams.get("nationalityCode"), "PK");
        else {
          assert.ok(canBrowse, "public and advisor surfaces can browse without nationality");
          for (const key of ["applicationSearch", "nationalityCode", "studentId", "leadId"]) assert.equal(url.searchParams.has(key), false);
        }
        const programs = applicantSearch ? [program] : [program, catalogueOnlyProgram];
        body = url.pathname.endsWith("/filters") ? facets : { data: programs, meta: { total: programs.length, page: 1, limit: 24, totalPages: 1 } };
      } else if (url.pathname === "/api/students/me") body = { id: 999, userId: 987654, firstName: "SYNTHETIC", lastName: "NATIONALITY", nationality: "Pakistani" };
      else if (url.pathname === "/api/settings/available-years") body = { years: [2026] };
      else if (url.pathname === "/api/notification-preferences") body = { preferences: { popup: false } };
      else if (url.pathname.endsWith("/events")) { await route.fulfill({ status: 200, contentType: "text/event-stream", body: ": synthetic\n\n" }); return; }
      else if (method !== "GET") {
        if (["/api/activity/session/start", "/api/activity/event", "/api/activity/page-visit", "/api/activity/heartbeat"].includes(url.pathname)) body = { id: 1, sessionId: 1 };
        else { writes.push(`${method} ${url.pathname}`); status = 405; }
      }
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(base + (role ? `/${role === "super_admin" ? "staff" : role}/course-finder?enrollmentFee=with` : `/${locale}/programs?enrollmentFee=with`));
    const nationality = page.locator("[data-applicant-nationality] button[role=combobox]");
    const menu=page.locator("[data-nationality-menu]");
    async function checkMenuAppearance() {
      const appearance=await menu.evaluate(m=>{
        const input=m.querySelector("input"), item=m.querySelector('[cmdk-item][data-selected="true"]');
        const style=getComputedStyle(input), row=item&&getComputedStyle(item);
        return {rootFontSize:parseFloat(getComputedStyle(document.documentElement).fontSize),outline:style.outlineStyle,focusRing:style.boxShadow,fontSize:style.fontSize,inputHeight:input.getBoundingClientRect().height,
          rowBackground:row?.backgroundColor,rowFont:row?.fontSize,emptyHasTick:!!m.querySelector('[data-value="__clear_nationality__"] svg')};
      });
      assert.equal(appearance.outline,"none","one thin search focus ring, no second outline");
      assert.notEqual(appearance.focusRing,"none","keyboard focus remains visible with a thin ring");
      assert.equal(parseFloat(appearance.fontSize),appearance.rootFontSize*.75);assert.equal(appearance.inputHeight,appearance.rootFontSize*1.75);
      assert.equal(parseFloat(appearance.rowFont),appearance.rootFontSize*.75);
      assert.ok(/(?:, | \/ )0\.1\)$/.test(appearance.rowBackground),"keyboard row uses pale primary tint, not solid blue");
      assert.equal(appearance.emptyHasTick,false,"empty nationality is never marked as selected");
    }
    async function chooseNationality(code) {
      await nationality.click();
      await page.waitForFunction(()=>{const m=document.querySelector("[data-nationality-menu]");return m&&getComputedStyle(m).opacity==="1"&&m.getAnimations().every(a=>a.playState==="finished")});
      await checkMenuAppearance();
      await page.screenshot({path:`/tmp/course-finder-nationality-browser/menu-${role ?? "public"}-${locale}-${width}.png`});
      const input=menu.locator("input");
      await input.fill(code ? "Paki" : "");
      if(code) assert.equal(await menu.locator("[cmdk-item]").count(),1,"search filters the system catalog");
      const box=await menu.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1,"menu stays inside viewport");
      if(code) await input.press("Enter");
      else await menu.locator('[cmdk-item][data-value="__clear_nationality__"]').click();
      await menu.waitFor({state:"hidden"});
    }
    await nationality.waitFor();
    assert.equal(await page.getByText("Any enrolment fee",{exact:true}).count(),0,"removed filter is absent");
    if(locale==="en"&&!known) assert.equal(await nationality.textContent(),canBrowse ? "Nationality not set" : "All Nationalities");
    assert.equal(await nationality.getAttribute("aria-required"), String(!canBrowse));
    assert.equal(await page.locator('[data-applicant-nationality] label .text-destructive').count(), canBrowse ? 0 : 1);
    assert.equal(await page.locator("[data-applicant-nationality] label svg").count(),1,"nationality label has an icon");
    if(!known) {
      const closedBackground=await nationality.evaluate(e=>getComputedStyle(e).backgroundColor);
      await nationality.click();
      await page.mouse.move(0,0);
      await page.waitForFunction(()=>document.querySelector("[data-applicant-nationality] button[role=combobox]").getAnimations().every(a=>a.playState==="finished"));
      await page.waitForFunction(()=>{const m=document.querySelector("[data-nationality-menu]");return m&&m.getAnimations().every(a=>a.playState==="finished")});
      assert.equal(await nationality.evaluate(e=>getComputedStyle(e).backgroundColor),closedBackground,"opening alone does not create selected trigger color");
      await checkMenuAppearance();
      assert.deepEqual(await menu.locator("[cmdk-item]").evaluateAll(items=>items.map(item=>item.dataset.value)),["__clear_nationality__","PK","TR"],"choices exactly match the system catalog");
      await menu.locator("input").fill("zzzz-nothing");
      assert.equal(await menu.locator("[cmdk-empty]").isVisible(),true,"empty search state");
      await menu.locator("input").press("Escape");
      await menu.waitFor({state:"hidden"});
      assert.equal(await nationality.evaluate(element=>document.activeElement===element),true,"Escape restores trigger focus");
    }
    assert.equal(await nationality.evaluate(element => {
      const field = element.closest("[data-applicant-nationality]");
      return field?.parentElement?.classList.contains("grid") && field.parentElement.firstElementChild === field;
    }), true, "nationality must be the first field inside the shared filter grid");

    if (known) { await page.waitForFunction(() => document.querySelector("[data-applicant-nationality] button[role=combobox]")?.textContent.includes("Pakistan")); assert.equal(await nationality.isDisabled(), true); }
    else {
      if (canBrowse) {
        await page.getByText(catalogueOnlyProgram.name, { exact: true }).first().waitFor();
        assert.ok(reads.length > 0 && reads.every(params => !params.has("applicationSearch")));
      } else assert.equal(reads.length, 0, "student search still waits for nationality");
      await chooseNationality("PK");
      await page.getByText(catalogueOnlyProgram.name, { exact: true }).first().waitFor({ state: "hidden" });
      assert.ok(reads.some(params => params.get("applicationSearch") === "1"));
    }
    await page.getByText(program.name, { exact: true }).first().waitFor();
    assert.ok(reads.length > 0);
    if (role && width >= 1024) {
      const geometry=await page.locator('[data-testid="course-finder-results-toolbar"]').evaluate(element=>({
        sameRow:Math.abs(element.getBoundingClientRect().bottom-element.previousElementSibling.getBoundingClientRect().bottom)<2,
        atInlineEnd:getComputedStyle(element).justifyContent==="flex-end",
        hasThreeColumns:getComputedStyle(element).gridColumnEnd==="span 3"
      }));
      assert.deepEqual(geometry,{sameRow:true,atInlineEnd:true,hasThreeColumns:true},"toolbar must use the free right-hand cells beside the tuition filter");
    }

    if (!known) {
      await chooseNationality("");
      if (canBrowse) await page.getByText(catalogueOnlyProgram.name, { exact: true }).first().waitFor();
      else await page.waitForFunction(() => !document.body.textContent.includes("TEST Nationality Engineering"));
      await chooseNationality("PK");
      await page.getByText(program.name, { exact: true }).first().waitFor();
    }
    assert.deepEqual(errors, []); assert.deepEqual(writes, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${role ?? "public"} overflow`);
    await page.screenshot({ path: `/tmp/course-finder-nationality-browser/${role ?? "public"}-${locale}-${width}.png`, fullPage: true });
    console.log(JSON.stringify({ role: role ?? "public", locale, width, catalogueWithoutNationality: canBrowse, knownNationalityReused: known, businessWrites: 0, errors }));
    await page.close();
  }
  // HTML is produced by the real widget route in the guarded PostgreSQL suite,
  // not a separately maintained copy of its JavaScript or markup.
  const catalog = JSON.parse(await readFile("/tmp/nationality-search-catalog.json", "utf8"));
  assert.ok(catalog.some(c=>c.code==="PK")&&catalog.some(c=>c.code==="TR"),"actual disposable system catalog is retained");
  const unsafeLabel = '<img src="/xss-probe" onerror="window.EW_TEST_XSS=1">';
  const widgetCountries=[...catalog,{code:"XSS",name:unsafeLabel},...Array.from({length:200},(_,i)=>({code:`TEST${i}`,name:`TEST catalog scroll ${i}`}))];
  for(const [mode,locale,width,known] of [["course_finder","en",1440,false],["course_finder","en",390,false],["course_finder","ar",390,false],["combined","en",390,false],["combined","ar",390,false],["course_finder","en",390,true]]) {
    const widgetHtml=await readFile(`/tmp/nationality-search-widget-${mode}${locale==="ar"?"-ar":""}.html`,"utf8");
    const page=await browser.newPage({viewport:{width,height:950}});
    const errors=[],searches=[],unsafeRequests=[];let resizeEvents=0;
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",async route=>{
      const url=new URL(route.request().url());
      if(url.origin===base&&url.pathname==="/host-fixture") {
        await route.fulfill({contentType:"text/html",body:`<html><body style="margin:0"><iframe id="widget" src="/widget-fixture?t=TEST_ONLY" style="width:100%;height:300px;border:0"></iframe><script>const f=document.querySelector('iframe');addEventListener('message',e=>{if(e.origin!==location.origin||e.source!==f.contentWindow||e.data.type!=='edcons-resize')return;const h=e.data.height;if(Number.isFinite(h)&&h>=100&&h<=20000){f.style.height=h+'px';document.body.dataset.resizes=String(Number(document.body.dataset.resizes||0)+1);}});</script></body></html>`});return;
      }
      if(url.origin===base&&url.pathname==="/widget-fixture") {await route.fulfill({contentType:"text/html",body:widgetHtml});return;}
      if(url.pathname==="/xss-probe")unsafeRequests.push(url.href);
      let body;
      if(url.pathname.endsWith("/config"))body={mode,presetFilters:{},lockedFilters:[],hiddenFilters:[]};
      else if(url.pathname.endsWith("/applicant-context"))body={schemaVersion:1,authorizationEffect:"NONE",countries:widgetCountries,nationalityCode:known?"PK":null,source:known?"student":"missing"};
      else if(url.pathname.endsWith("/programs")||url.pathname.endsWith("/filters")) {
        searches.push(url.searchParams);
        const catalogue = url.searchParams.get("catalogue") === "1";
        if (catalogue) {
          assert.equal(known, false);
          assert.equal(url.searchParams.has("applicationSearch"), false);
          assert.equal(url.searchParams.has("nationalityCode"), false);
        } else {
          assert.equal(url.searchParams.get("applicationSearch"), "1");
          assert.equal(url.searchParams.get("nationalityCode"), "PK");
        }
        const data = catalogue ? [program, catalogueOnlyProgram] : [program];
        body = url.pathname.endsWith("/filters") ? facets : {data,meta:{total:data.length,page:1,totalPages:1}};
      } else {await route.abort();return;}
      assert.equal(route.request().method(),"GET");assert.equal(url.searchParams.get("t"),"TEST_ONLY","widget access-token transport is preserved");
      await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(body)});
    });
    await page.goto(base+"/host-fixture");
    const frame=page.frameLocator("#widget"),trigger=frame.locator("#ew-f-nationality"),menu=frame.locator("#ew-nationality-menu"),input=frame.locator("#ew-nationality-search");
    await trigger.waitFor();assert.equal(await frame.locator("#ew-f-enrollmentFee").count(),0);
    assert.equal(await trigger.evaluate(e=>e.closest('.ew-filters')?.firstElementChild===e.closest('[data-applicant-nationality]')),true);
    assert.equal(await frame.locator('.ew-nationality-label svg').count(),1);
    if(known) {
      assert.equal(await trigger.isDisabled(),true);await frame.getByText(program.name,{exact:true}).first().waitFor();assert.equal(await menu.isHidden(),true);
    } else {
      await frame.getByText(catalogueOnlyProgram.name, {exact:true}).first().waitFor();
      assert.ok(searches.length > 0 && searches.every(params => params.get("catalogue") === "1"));
      assert.equal(await trigger.getAttribute("aria-required"), "false");
      const initialReads = searches.length;
      const emptyLabel = await trigger.innerText();
      assert.equal(emptyLabel, locale === "ar" ? "الجنسية غير محددة" : "Nationality not set");
      const closedBg=await trigger.evaluate(e=>getComputedStyle(e).backgroundColor);
      await frame.locator("#ew-choose-nationality").click();await menu.waitFor({state:"visible"});
      assert.equal(await trigger.evaluate(e=>getComputedStyle(e).backgroundColor),closedBg);
      assert.equal(await frame.locator('.ew-nationality-option').count(),widgetCountries.length+1);
      assert.equal(await frame.locator('.ew-nationality-option[aria-selected=true]').count(),0,"empty selection has no selected row");
      assert.equal(await frame.getByText(unsafeLabel,{exact:true}).count(),1,"catalog labels are escaped text");
      assert.equal(await frame.locator('img[src="/xss-probe"]').count(),0);
      const appearance=await input.evaluate(e=>({outline:getComputedStyle(e).outlineStyle,height:e.getBoundingClientRect().height,shadow:getComputedStyle(e).boxShadow}));
      assert.equal(appearance.outline,"none");assert.equal(appearance.height,28);assert.notEqual(appearance.shadow,"none");
      await input.fill("zzzz-no-result");assert.equal(await frame.locator('.ew-nationality-empty').isVisible(),true);assert.equal(searches.length,initialReads,"search does not issue program or provider requests");
      await input.press("Escape");assert.equal(await menu.isHidden(),true);assert.equal(await trigger.evaluate(e=>document.activeElement===e),true);
      await trigger.press("ArrowDown");await menu.waitFor({state:"visible"});await input.fill("PK");assert.equal(await frame.locator('.ew-nationality-option').count(),1);
      await input.press("ArrowDown");await input.press("ArrowUp");
      const box=await menu.evaluate(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight}});
      assert.ok(box.left>=0&&box.right<=box.width+1&&box.top>=0&&box.bottom<=box.height+1,"iframe menu is not clipped");
      await input.press("Enter");await frame.getByText(program.name,{exact:true}).first().waitFor();
      await frame.getByText(catalogueOnlyProgram.name,{exact:true}).first().waitFor({state:"hidden"});
      assert.ok(searches.some(params => params.get("applicationSearch") === "1"));
      assert.equal(await frame.locator("#ew-choose-nationality").count(),0);
      await trigger.click();await input.fill("PK");assert.equal(await frame.locator('.ew-nationality-option[aria-selected=true] .ew-nationality-marker svg').count(),1,"only a real selected country is ticked");
      await page.screenshot({path:`/tmp/course-finder-nationality-browser/widget-${mode}-${locale}-${width}-selected.png`,fullPage:true});
      await input.fill(emptyLabel);await input.press("Enter");
      await frame.getByText(catalogueOnlyProgram.name,{exact:true}).first().waitFor();
      assert.equal(await frame.locator("#ew-choose-nationality").isVisible(),true);
      await trigger.click();await frame.locator('#ew-app').click({position:{x:2,y:2}});assert.equal(await menu.isHidden(),true,"outside click closes menu");
      await trigger.click();await input.press("Tab");assert.equal(await menu.isHidden(),true,"keyboard focus is not trapped");
    }
    assert.deepEqual(errors,[]);assert.deepEqual(unsafeRequests,[]);
    assert.equal(await trigger.evaluate(()=>window.EW_TEST_XSS),undefined);
    assert.ok(await trigger.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.waitForFunction(()=>{const f=document.querySelector('#widget'),root=f.contentDocument.querySelector('.ew-root');return f.clientHeight<=Math.max(root.scrollHeight,root.offsetHeight)+24;});
    resizeEvents=await page.evaluate(()=>Number(document.body.dataset.resizes||0));assert.ok(resizeEvents>0,"real iframe resize bridge remains functional");
    await page.screenshot({path:`/tmp/course-finder-nationality-browser/widget-${mode}-${locale}-${width}.png`,fullPage:true});
    console.log(JSON.stringify({role:"generated-widget",mode,locale,width,known,systemCatalog:catalog.length,stressCatalog:widgetCountries.length,searchAndKeyboard:true,iframeResize:true,businessWrites:0,errors}));await page.close();
  }
  for (const mode of ["lead_form", "application_only"]) {
    const formHtml = await readFile(`/tmp/nationality-search-widget-${mode}.html`, "utf8");
    const page = await browser.newPage({ viewport: { width:390, height:950 } });
    const errors=[];let contextReads=0; page.on("pageerror", error=>errors.push(error.message));
    await page.route("**/*", async route => {
      const url=new URL(route.request().url());
      if(url.origin===base && url.pathname==="/form-fixture") { await route.fulfill({status:200,contentType:"text/html",body:formHtml});return; }
      assert.equal(route.request().method(),"GET","form loading must not write data");
      if(url.pathname.endsWith("/config")) await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({mode,presetFilters:{},lockedFilters:[],hiddenFilters:[]})});
      else if(url.pathname.endsWith("/applicant-context")) { contextReads++;await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({countries,nationalityCode:null,source:"missing"})}); }
      else await route.abort();
    });
    await page.goto(base+"/form-fixture");
    await page.locator('input[name="firstName"]').waitFor();
    assert.equal(contextReads,1,"standalone forms must load the system catalog before rendering");
    assert.ok(formHtml.includes("applicantContext.countries[ni].name"),"review nationality options share the fetched catalog");
    assert.ok(!formHtml.includes("var NATIONALITIES="),"no independent nationality list may be embedded");
    assert.deepEqual(errors,[]);await page.close();
    console.log(JSON.stringify({mode,systemCatalog:true,businessWrites:0,errors}));
  }
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
