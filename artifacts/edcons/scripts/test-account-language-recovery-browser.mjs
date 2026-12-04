// Real built UI, synthetic API fixtures only. No database, staging, Apply,
// provider, customer account, credential, or external network is accessed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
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
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const role of ["student", "agent", "sub_agent", "agent_staff"]) {
    const page = await browser.newPage({ viewport: { width: role === "student" ? 1440 : 390, height: 900 } });
    const errors = [], writes = [], unexpectedWrites = [];
    let savedLanguage = "en", patchStatus = 503, releasePatch;
    page.on("pageerror", error => errors.push(error.message));
    // This fixture starts with valid persisted preferences. An absent version
    // intentionally triggers the application's unrelated client-state reset.
    const versionSource = await readFile(new URL("../src/lib/client-state-version.ts", import.meta.url), "utf8");
    const version = /const CURRENT_VERSION = "([^"]+)"/.exec(versionSource)?.[1];
    assert.ok(version, "fixture must use the current client-state version");
    await page.addInitScript(version => {
      localStorage.setItem("edcons_client_state_version", version);
      if (!localStorage.getItem("edcons_lang")) localStorage.setItem("edcons_lang", "en");
    }, version);
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) { await route.abort(); return; }
      if (!url.pathname.startsWith("/api/")) { await route.continue(); return; }
      const method = route.request().method();
      let body = {}, status = 200;
      if(url.pathname === "/api/auth/me") body = { id: 987654, firstName: "SYNTHETIC", lastName: "LANGUAGE", role, language: savedLanguage, email:"synthetic@example.test", isActive:true, emailVerified:true, createdAt:"2026-01-01T00:00:00Z", permissions:[] };
      else if(url.pathname === "/api/users/987654" && method === "PATCH") {
        const data=route.request().postDataJSON();writes.push(data);
        await new Promise(resolve => { releasePatch=resolve; });
        status=patchStatus;
        if(status===200){savedLanguage=data.language;body={language:savedLanguage};}else body={error:"Synthetic language save unavailable"};
      } else if(url.pathname==="/api/notification-preferences")body={preferences:{popup:false}};
      else if(["/api/activity/session/start","/api/activity/event","/api/activity/page-visit","/api/activity/heartbeat"].includes(url.pathname)&&method==="POST")body={id:1,sessionId:1};
      else if(method!=="GET") {unexpectedWrites.push(`${method} ${url.pathname}`);status=405;}
      else if(url.pathname==="/api/agents/me/onboarding-status")body={requiresOnboarding:false,emailVerified:true,contractStatus:"signed"};
      else if(url.pathname==="/api/agents/me")body={id:55,userId:987654,effectiveFeatures:{}};
      else if(url.pathname==="/api/students/me")body={id:777,userId:987654};
      else if(url.pathname==="/api/settings/available-years")body={years:[2026]};
      else if(url.pathname.includes("popup")||url.pathname.includes("notifications"))body=[];
      if(url.pathname.endsWith("/events")){await route.fulfill({status:200,contentType:"text/event-stream",body:": synthetic\n\n"});return;}
      await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    });
    await page.goto(`${base}/${role === "student" ? "student" : "agent"}/account`);
    await page.getByRole("tab",{name:"Language",exact:true}).click();
    const turkish=page.getByRole("button",{name:/Türkçe/});
    const requested=page.waitForRequest(r=>new URL(r.url()).pathname==="/api/users/987654"&&r.method()==="PATCH");
    await turkish.evaluate(button=>{button.click();button.click();});
    await requested;
    assert.equal(writes.length,1,"double click must issue only one language save");
    assert.equal(await turkish.isDisabled(),true,"language options are disabled until the request finishes");
    for(let i=0;!releasePatch&&i<500;i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(typeof releasePatch,"function","intercepted language save must reach its controlled response");
    releasePatch();releasePatch=undefined;
    await page.getByText("Save failed",{exact:true}).waitFor();
    await page.getByRole("button",{name:/English/}).and(page.locator('[aria-pressed="true"]')).waitFor().catch(async error=>{console.error("LANG_STATE",role, await page.evaluate(()=>localStorage.getItem("edcons_lang")),await page.locator("button[aria-pressed]").evaluateAll(xs=>xs.map(x=>({name:x.textContent,pressed:x.getAttribute("aria-pressed")}))),await page.locator("body").innerText());throw error;});
    assert.equal(await page.evaluate(()=>localStorage.getItem("edcons_lang")),"en");
    assert.equal(savedLanguage,"en");
    patchStatus=200;
    const retry=page.waitForRequest(r=>new URL(r.url()).pathname==="/api/users/987654"&&r.method()==="PATCH");
    await turkish.click();await retry;
    for(let i=0;!releasePatch&&i<500;i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(typeof releasePatch,"function","intercepted language save must reach its controlled response");
    releasePatch();releasePatch=undefined;
    await turkish.and(page.locator('[aria-pressed="true"]')).waitFor();
    await page.waitForFunction(()=>localStorage.getItem("edcons_lang")==="tr");
    await page.reload();
    await page.getByRole("tab",{name:"Dil",exact:true}).click();
    await turkish.and(page.locator('[aria-pressed="true"]')).waitFor();
    assert.equal(savedLanguage,"tr");
    assert.deepEqual(writes,[{language:"tr"},{language:"tr"}]);
    assert.deepEqual(unexpectedWrites,[]);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${role}: failed language persistence keeps the previous preference visible, double-click guard, retry, successful save/reload`);
    await page.close();
  }
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
