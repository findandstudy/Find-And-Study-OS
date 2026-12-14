// Run with the staging build and network disabled. All prompts and responses
// are disposable UI fixtures. Never send an actual account to this script.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import path from "node:path";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const origin = "https://staging.findandstudy.com";
const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" };
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
try {
  for (const [width, height, lang] of [[320,568,"tr"],[390,670,"en"],[768,1024,"tr"],[1024,768,"en"],[1440,900,"en"]]) {
    const page = await browser.newPage({ viewport: {width, height}, isMobile: width < 1025, hasTouch: width < 1025, serviceWorkers: "block" });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.name));
    const user = { id: 21, role: "admin", language: lang, email: "demo@example.invalid" };
    const codes = Array.from({length:10}, (_,i) => "MOCK-ONLY-TEST-000" + i);
    const login = "/" + lang + "/login";
    const setupKey = "DEMO".repeat(8);
    let setup = true, posts = 0, confirmed = 0, externalHeader = false, localHeaders = false;
    await page.addInitScript(u => localStorage.setItem("edcons_auth_v2", JSON.stringify({ data:u,ts:Date.now() })),user);
    await page.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.origin !== origin) {
        if (req.headers()["x-csrf-token"]) externalHeader = true;
        return route.abort();
      }
      if (p === "/api/auth/me") return route.fulfill({status:401,json:{}});
      if (p === "/api/fixture") {
        localHeaders = !!req.headers()["x-csrf-token"] && req.headers()["x-test"] === "ok";
        return route.fulfill({json:{}});
      }
      if (p === "/api/auth/login") {
        posts++;
        assert.ok(req.headers()["x-csrf-token"]);
        return route.fulfill({ json:{mfa: setup ? {step:"setup", setupKey, uri:"otpauth://totp/Demo?secret="+setupKey} : {step:"verify"}} });
      }
      if (p === "/api/auth/mfa/verify") {
        confirmed++;
        assert.ok(req.headers()["x-csrf-token"]);
        const {method,code} = req.postDataJSON();
        if (setup && method === "totp" && code === "123456") return route.fulfill({json:{user,recoveryCodes:codes}});
        return route.fulfill({status:401,json:{error: method === "recovery" ? "MFA_CHALLENGE_EXPIRED" : "MFA_CODE_INVALID"}});
      }
      if (p.startsWith("/api/")) return route.fulfill({json:/destinations|popup|notifications/.test(p) ? [] : {}});
      const file = path.resolve(root, p === login ? "index.html" : p.slice(1));
      if (!file.startsWith(root)) return route.abort();
      const body = await readFile(file).catch(() => null);
      return body ? route.fulfill({body, contentType:mime[path.extname(file)] || "text/html"}) : route.fulfill({status:404});
    });
    const enter = async () => {
      await page.goto(origin + login);
      await page.locator("#login-email").fill(user.email);
      await page.locator("#login-password").fill("fixture-only");
      await page.locator('form button[type="submit"]').click();
      await page.locator("#authenticator-code").waitFor();
      assert.equal(await page.locator("#login-password").count(), 0);
    };
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await enter();
    assert.equal(await page.evaluate(() => localStorage.getItem("edcons_auth_v2")), null);
    const field = page.locator("#authenticator-code");
    assert.ok(!await field.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator("svg[height='192']").count(),1);
    await page.locator("details summary").click();
    assert.equal(await page.locator("details code").textContent(),setupKey);
    await fits();
    await field.fill("000001");
    await field.press("Enter");
    await page.locator('[role="alert"]').waitFor();
    assert.equal(await field.inputValue(),"");
    await field.fill("123456");
    await field.press("Enter");
    await page.locator("li").filter({hasText:codes[0]}).waitFor();
    assert.equal(await page.locator("li").filter({hasText:"MOCK-ONLY"}).count(),10);
    assert.equal(await page.locator("details code").count(),0);
    assert.ok(await page.evaluate(() => !JSON.stringify([localStorage,sessionStorage]).includes("MOCK-ONLY")));
    await fits();
    setup = false;
    await enter();
    assert.equal(await page.locator("details code").count(),0);
    await page.getByRole("button",{name:/Use a recovery code|Yedek kod kullan/}).click();
    assert.equal(await field.getAttribute("type"),"password");
    await field.fill(codes[0]);
    await field.press("Enter");
    await page.locator("#login-password").waitFor();
    assert.equal(await page.locator("#login-password").inputValue(),"");
    await page.evaluate(async () => {
      await fetch(new Request(new URL("/api/fixture",location.href), {method:"POST",headers:{"x-test":"ok"}}));
      await fetch("https://fixture.invalid/test", {method:"POST"}).catch(() => {});
    });
    assert.ok(!externalHeader && localHeaders);
    assert.deepEqual([posts,confirmed,errors],[2,3,[]]);
    console.log("PASS",width,height,lang,"setup, invalid, recovery, expiry, cache, origin");
    await page.close();
  }
} finally { await browser.close(); }
