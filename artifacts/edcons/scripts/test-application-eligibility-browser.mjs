// Real built UI, synthetic API fixtures only. No database, staging, Apply,
// provider, customer account, credential, or external network is accessed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const target = path.resolve(root, path.extname(pathname) ? pathname.slice(1) : "index.html");
    if (!target.startsWith(path.resolve(root) + path.sep)) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", mime[path.extname(target)] || "text/html");
    res.end(await readFile(target));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: "chrome" }) });
await mkdir("/tmp/application-eligibility-browser",{recursive:true});
try {
  const base=`http://127.0.0.1:${server.address().port}`;
  for (const [locale,width] of [["en",1440],["tr",390],["ar",390]]) {
    const copy=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
    const page=await browser.newPage({viewport:{width,height:950}}), errors=[],writes=[];
    page.setDefaultTimeout(15000);
    page.on("pageerror",error=>errors.push(error.message));
    await page.addInitScript(lang=>localStorage.setItem("edcons_lang",lang),locale);
    await page.route("**/*",async route=>{
      const url=new URL(route.request().url()),method=route.request().method();
      if(url.origin!==base){await route.abort();return;}
      if(!url.pathname.startsWith("/api/")){await route.continue();return;}
      let body=[],status=200;
      if(url.pathname==="/api/auth/me") body={id:987654,role:"student",firstName:"SYNTHETIC",lastName:"STUDENT",email:"test-review@findandstudy.com",language:locale,isActive:true,emailVerified:true,permissions:[]};
      else if(url.pathname==="/api/applications")body={data:[{id:777,studentId:999,stage:"eligibility_review",universityName:"TEST PRESERVED UNIVERSITY",programName:"TEST PRESERVED PROGRAM",createdAt:"2026-12-05T00:00:00Z"}],meta:{total:1,page:1,totalPages:1}};
      else if(url.pathname==="/api/students/me/application-stages")body=[{id:1,entityType:"application",key:"inquiry",label:"Inquiry",sortOrder:0,variant:"open",uploadPermissionLevel:"none"},{id:2,entityType:"application",key:"eligibility_review",label:"Admission review",sortOrder:1,variant:"partial_won",uploadPermissionLevel:"none"}];
      else if(url.pathname==="/api/students/me")body={id:999,userId:987654,firstName:"SYNTHETIC",lastName:"STUDENT"};
      else if(url.pathname==="/api/notification-preferences")body={preferences:{popup:false}};
      else if(url.pathname==="/api/settings/available-years")body={years:[2026]};
      else if(url.pathname==="/api/students/me/journey")body={schemaVersion:1,enabled:false};
      else if(method!=="GET"){
        if(["/api/activity/session/start","/api/activity/event","/api/activity/page-visit","/api/activity/heartbeat"].includes(url.pathname))body={id:1,sessionId:1};
        else{writes.push(`${method} ${url.pathname}`);status=405;}
      }
      if(url.pathname.endsWith("/events")){await route.fulfill({status:200,contentType:"text/event-stream",body:": synthetic\n\n"});return;}
      await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    });
    await page.goto(`${base}/student/applications`);
    await page.getByText(copy.applicationEligibility.reviewTitle,{exact:true}).waitFor();
    await page.getByText(copy.applicationEligibility.reviewDescription,{exact:true}).waitFor();
    await page.getByText("TEST PRESERVED PROGRAM",{exact:true}).waitFor();
    assert.equal(await page.getByText("Admission review",{exact:true}).count(),0);
    assert.equal(await page.getByText(copy.apply.appDocLabel_eligibility_review,{exact:true}).count(),2);
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${locale} overflow`);
    await page.screenshot({path:`/tmp/application-eligibility-browser/review-${locale}-${width}.png`,fullPage:true});
    console.log(JSON.stringify({locale,width,reviewWarning:true,noAdmissionClaim:true,businessWrites:0,errors}));
    await page.close();
  }
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
