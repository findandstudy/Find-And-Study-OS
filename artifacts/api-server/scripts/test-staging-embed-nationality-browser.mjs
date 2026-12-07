import assert from "node:assert/strict";
import { createRequire } from "node:module";

// Opt-in, read-only staging acceptance. Never reads a partner/real-person widget.
assert.equal(process.env.STAGING_EMBED_ACCEPTANCE, "1");
assert.ok(/^staging-\d{8}T\d{6}Z-[a-f0-9]{12}$/.test(process.env.EXPECTED_STAGING_RELEASE || ""));
assert.equal(process.env.RELEASE_ID, process.env.EXPECTED_STAGING_RELEASE);
for (const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"})) assert.equal(process.env[key],value);
const origin="https://staging.findandstudy.com", slug="test-nationality-menu-20261206", prefix=`/api/public/embed/${slug}`;
const {pool}=await import("@workspace/db");
const {chromium}=createRequire(import.meta.url)("playwright-core");
let browser,phase="database",key="",token="";
const client=await pool.connect(),results=[];
try {
  await client.query("BEGIN READ ONLY");
  await client.query("SET LOCAL statement_timeout=10000");
  assert.equal((await client.query("SELECT current_database() name")).rows[0].name,"fasos_staging");
  const row=(await client.query("SELECT id,name,mode,allowed_domains,ai_bot_id,agent_id,embed_api_key FROM embed_widgets WHERE slug=$1 AND is_active=true",[slug])).rows[0];
  assert.ok(row?.name.startsWith("TEST"));assert.equal(row.mode,"course_finder");assert.deepEqual(row.allowed_domains,["staging.findandstudy.com"]);assert.equal(row.ai_bot_id,null);assert.equal(row.agent_id,null);
  key=row.embed_api_key;assert.ok(typeof key==="string"&&key.length>=32&&key.length<=256);
  const before=(await client.query("SELECT count(*)::int n FROM embed_submissions WHERE widget_id=$1",[row.id])).rows[0].n;
  await client.query("ROLLBACK");
  phase="token-gates";
  assert.equal((await fetch(origin+prefix+"/config",{redirect:"error"})).status,403);
  assert.equal((await fetch(origin+prefix+"/programs?catalogue=1",{redirect:"error"})).status,403);
  const response=await fetch(origin+prefix+"/token",{headers:{"X-Widget-Api-Key":key},redirect:"error"});assert.equal(response.status,200);
  const auth=await response.json();token=auth.token;assert.ok(typeof token==="string"&&token.length<2000);key="";
  const health=await fetch(origin+"/api/health",{redirect:"error"});assert.equal(health.status,200);assert.equal((await health.json()).releaseId,process.env.EXPECTED_STAGING_RELEASE);
  phase="browser-launch";
  browser=await chromium.launch({headless:true,executablePath:"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
  const allFilters=process.env.STAGING_MOBILE_FILTERS_ACCEPTANCE==="1";
  for(const [locale,width,height] of (allFilters?[["en",320,740],["tr",390,844],["ar",667,375]]:[["en",1440,950],["tr",390,950],["ar",390,950]])) {
    const page=await browser.newPage({viewport:{width,height},hasTouch:allFilters,isMobile:allFilters});page.setDefaultTimeout(30000);
    const errors=[],writes=[];page.on("pageerror",e=>errors.push(e.name));
    await page.route("**/*",async route=>{
      const request=route.request(),url=new URL(request.url());
      if(request.method()!=="GET"){writes.push(url.pathname);await route.abort();return;}
      if(url.origin===origin&&["widget","config","applicant-context","programs","filters"].some(end=>url.pathname===prefix+"/"+end))await route.continue();else await route.abort();
    });
    const catalogueResponse = () => page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === prefix+"/programs" && url.searchParams.get("catalogue") === "1"
        && !url.searchParams.has("nationalityCode") && !url.searchParams.has("applicationSearch");
    });
    phase=locale+":load";
    const firstCatalogue = catalogueResponse();
    await page.goto(origin+prefix+"/widget?t="+encodeURIComponent(token)+"&lang="+locale);
    assert.equal((await firstCatalogue).status(),200);
    await page.locator(".ew-card").first().waitFor();
    assert.equal(await page.locator("#ew-choose-nationality").isVisible(),true);
    const trigger=page.locator("#ew-f-nationality"),menu=page.locator("#ew-nationality-menu"),input=page.locator("#ew-nationality-search");
    await trigger.waitFor();const emptyLabel=await trigger.innerText();assert.equal(await trigger.isDisabled(),false);
    assert.equal(await page.locator("html").getAttribute("dir"),locale==="ar"?"rtl":"ltr");
    phase=locale+":empty-menu";await trigger.click();const options=await page.locator(".ew-nationality-option").count();assert.ok(options>100);assert.equal(await page.locator('.ew-nationality-option[aria-selected="true"]').count(),0);
    assert.equal(await input.evaluate(e=>getComputedStyle(e).outlineStyle),"none");assert.notEqual(await input.evaluate(e=>getComputedStyle(e).boxShadow),"none");
    await input.fill("zzzz-not-a-country");assert.equal(await page.locator(".ew-nationality-empty").isVisible(),true);await input.press("Escape");assert.equal(await menu.isHidden(),true);
    phase=locale+":search-select";
    await trigger.press("ArrowDown");
    await input.fill("PK");
    assert.equal(await page.locator(".ew-nationality-option").count(),1);
    const nationalityResponse = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === prefix+"/programs" && url.searchParams.get("nationalityCode") === "PK"
        && url.searchParams.get("applicationSearch") === "1" && !url.searchParams.has("catalogue");
    });
    await input.press("Enter");
    assert.equal((await nationalityResponse).status(),200);
    await page.locator(".ew-card").first().waitFor();
    assert.equal(await trigger.getAttribute("data-has-value"),"true");
    assert.equal(await page.locator("#ew-choose-nationality").count(),0);
    const filterResults=[];
    if(allFilters){
      for(const key of ["country","universityType","universityId","level","language","field"]){
        phase=locale+":filter:"+key;const select=page.locator("#ew-f-"+key);await select.scrollIntoViewIfNeeded();
        const geometry=await select.evaluate(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth};});assert.ok(geometry.left>=0&&geometry.right<=geometry.width+1);
        const options=await select.locator("option").count();
        if(options>1){
          const value=await select.locator("option").nth(1).getAttribute("value");
          const chosen=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname===prefix+"/programs"&&u.searchParams.get(key)===value;});await select.selectOption(value);assert.equal((await chosen).status(),200);await page.locator(".ew-skeleton").waitFor({state:"hidden"});assert.equal(await select.inputValue(),value);
          const cleared=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname===prefix+"/programs"&&!u.searchParams.has(key);});await select.selectOption("");assert.equal((await cleared).status(),200);await page.locator(".ew-card").first().waitFor();assert.equal(await select.inputValue(),"");
        }
        filterResults.push({key,options,selection:options>1?"PASS":"EMPTY_CATALOG",clear:true});
      }
      const main=page.locator("#ew-search");const searched=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname===prefix+"/programs"&&u.searchParams.get("search")==="engineering";});await main.fill("engineering");assert.equal((await searched).status(),200);
      const reset=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname===prefix+"/programs"&&!u.searchParams.has("search");});await main.fill("");assert.equal((await reset).status(),200);await page.locator(".ew-card").first().waitFor();
    }
    await trigger.click();await input.fill("PK");assert.equal(await page.locator('.ew-nationality-option[aria-selected="true"] svg').count(),1);
    await page.screenshot({path:`/tmp/embed-nationality-staging-${locale}.png`,fullPage:true});
    phase=locale+":clear";
    const clearedCatalogue = catalogueResponse();
    await input.fill(emptyLabel);
    await input.press("Enter");
    assert.equal((await clearedCatalogue).status(),200);
    await page.locator(".ew-card").first().waitFor();
    assert.equal(await trigger.getAttribute("data-has-value"),"false");
    assert.equal(await page.locator("#ew-choose-nationality").isVisible(),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    results.push({locale,width,height,options,search:true,keyboard:true,realSelectionCheck:true,catalogueBeforeSelection:true,catalogueAfterClear:true,overflow:false,businessWrites:0,...(allFilters?{filters:filterResults,programSearch:true}:{})});await page.close();
  }
  phase="submission-preservation";
  await client.query("BEGIN READ ONLY");
  await client.query("SET LOCAL statement_timeout=10000");
  const after=(await client.query("SELECT count(*)::int n FROM embed_submissions WHERE widget_id=$1",[row.id])).rows[0].n;assert.equal(after,before);
  console.log(JSON.stringify({ok:true,release:process.env.EXPECTED_STAGING_RELEASE,missingTokenDenied:true,testWidgetOnly:true,providerSends:0,submissionsPreserved:true,cases:results}));
} catch(error) {
  // No URL, API key, token, page body or database credential in test output.
  console.error(JSON.stringify({ok:false,phase,error:error?.name||"Error"}));process.exitCode=1;
} finally {
  key="";token="";if(browser)await browser.close();await client.query("ROLLBACK");client.release();await pool.end();
}
