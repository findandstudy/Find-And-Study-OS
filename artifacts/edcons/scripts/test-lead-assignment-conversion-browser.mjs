// Real built UI, intercepted synthetic API only; never connects to staging/Apply/providers.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const target = path.resolve(root, path.extname(pathname) ? pathname.slice(1) : "index.html");
    if (!target.startsWith(path.resolve(root) + path.sep)) { res.writeHead(404).end(); return; }
    const mime = { ".js":"text/javascript", ".css":"text/css", ".svg":"image/svg+xml", ".png":"image/png", ".woff2":"font/woff2" };
    res.setHeader("Content-Type", mime[path.extname(target)] || "text/html"); res.end(await readFile(target));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless:true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir("/tmp/assignment-browser", { recursive:true });
try {
  for (const [locale,width] of [["en",1440],["tr",390],["ar",390]]) {
    const copy = JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
    const page = await browser.newPage({ viewport:{width,height:900} });
    await page.addInitScript(lang => localStorage.setItem("edcons_lang",lang),locale);
    const errors=[],writes=[]; let stale=true;
    const original={id:1,name:"TEST RULE",priority:0,isActive:true,countries:["Pakistan"],cities:["Istanbul"],phoneCodes:[],sources:[],universityIds:[],staffUserIds:[11],strategy:"round_robin",lastAssignedIndex:2,criteria:null};
    let rule=structuredClone(original);
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",async route=>{
      const url=new URL(route.request().url()); if(url.origin!==base){await route.abort();return;}
      if(!url.pathname.startsWith("/api/")){await route.continue();return;}
      const method=route.request().method();let body={},status=200;
      if(url.pathname==="/api/auth/me")body={id:99,firstName:"TEST",lastName:"ADMIN",role:"super_admin",language:locale,email:"test@findandstudy.com",isActive:true,emailVerified:true,permissions:[]};
      else if(url.pathname==="/api/settings/lead-assignment-rules")body={data:[rule]};
      else if(url.pathname.endsWith("/conversion-preview")) {
        const data=route.request().postDataJSON();writes.push({kind:"preview",data});
        body={criteria:{version:2,filters:{[data.mapping.countries]:rule.countries,[data.mapping.cities]:rule.cities}},previewHash:"TEST-preview"};
      } else if(url.pathname.endsWith("/convert")) {
        const data=route.request().postDataJSON();writes.push({kind:"convert",data});
        if(stale){status=409;body={error:"ASSIGNMENT_PREVIEW_STALE"};stale=false;}
        else {rule={...rule,criteria:{version:2,filters:{[data.mapping.countries]:rule.countries,[data.mapping.cities]:rule.cities}}};body=rule;}
      } else if(url.pathname==="/api/users")body={data:[{id:11,firstName:"TEST",lastName:"STAFF",email:"staff@findandstudy.com",role:"staff"}]};
      else if(url.pathname==="/api/countries")body={data:[{id:1,name:"Pakistan",code:"PK"}]};
      else if(url.pathname==="/api/cities")body={data:[{id:1,name:"Istanbul"}]};
      else if(url.pathname==="/api/universities"||url.pathname==="/api/leads/distinct-sources")body={data:[]};
      else if(url.pathname==="/api/notification-preferences")body={preferences:{popup:false}};
      else if(url.pathname==="/api/settings/available-years")body={years:[2026]};
      else if(url.pathname.includes("notifications")||url.pathname.includes("popup"))body=[];
      else if(method!=="GET"&& !url.pathname.startsWith("/api/activity/"))throw new Error(`Unexpected fixture write ${method} ${url.pathname}`);
      if(url.pathname.endsWith("/events")){await route.fulfill({status:200,contentType:"text/event-stream",body:": fixture\n\n"});return;}
      await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    });
    await page.goto(base+"/admin/settings?tab=leadAssignment");
    await page.getByRole("button",{name:copy.leadAssignment.mapFields,exact:true}).click();
    const dialog=page.getByRole("dialog");
    const confirm=dialog.getByRole("button",{name:copy.leadAssignment.confirmMapping,exact:true});
    assert.equal(await confirm.isEnabled(),false);
    await dialog.locator("#assignment-map-countries").selectOption("residenceCountry");
    await dialog.getByRole("button",{name:copy.leadAssignment.previewMapping,exact:true}).click();
    await page.getByText(copy.leadAssignment.exactFieldsOnly,{exact:true}).waitFor();
    await confirm.click();
    await page.getByRole("status").filter({hasText:copy.leadAssignment.saveFailed}).waitFor();
    assert.equal(await confirm.isEnabled(),false,"stale preview must require another preview");
    assert.equal(rule.criteria,null);
    await dialog.getByRole("button",{name:copy.leadAssignment.previewMapping,exact:true}).click();
    await page.getByText(copy.leadAssignment.exactFieldsOnly,{exact:true}).waitFor();
    await page.screenshot({path:`/tmp/assignment-browser/${locale}-${width}.png`});
    assert.ok(await dialog.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth+1));
    await confirm.click();await dialog.waitFor({state:"hidden"});
    assert.deepEqual(rule.criteria.filters,{residenceCountry:["Pakistan"],targetCity:["Istanbul"]});
    assert.equal(rule.lastAssignedIndex,2);assert.deepEqual(rule.staffUserIds,[11]);
    assert.equal(writes.filter(x=>x.kind==="convert").length,2);assert.deepEqual(errors,[]);
    console.log(JSON.stringify({locale,width,conversion:true,stalePreviewBlocked:true,originalPreserved:true,errors}));
    await page.close();
  }
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
