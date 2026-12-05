import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { pool } from "@workspace/db";

/** Actual built UI + owned fixture sessions. No fulfilled HTTP or auth cache. */
export async function assertAlternativePreparationBrowser(input:{origin:string;applicationId:number;staffCookie:string;staffId:number;studentCookie:string;programName:string}) {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
  assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  assert.match(input.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const previous=(await pool.query("SELECT language FROM users WHERE id=$1",[input.staffId])).rows[0].language;
  const browser=await chromium.launch({headless:true,executablePath:"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
  const errors:string[]=[],folder="/tmp/alternative-preparation-browser";
  await mkdir(folder,{recursive:true});
  try {
    for(const [lang,width] of [["en",1440],["tr",390],["ar",390]] as const){
      await pool.query("UPDATE users SET language=$2 WHERE id=$1",[input.staffId,lang]);
      const labels=JSON.parse(await readFile(new URL(`../../edcons/src/lib/i18n/translations/${lang}.json`,import.meta.url),"utf8")).applicationAlternatives;
      const context=await browser.newContext({viewport:{width,height:1000},acceptDownloads:true});
      await context.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin===input.origin||["data:","blob:"].includes(url.protocol))await route.continue();else await route.abort("blockedbyclient");});
      await context.addCookies(input.staffCookie.split("; ").map(part=>{const split=part.indexOf("=");return {name:part.slice(0,split),value:part.slice(split+1),url:input.origin,sameSite:"Lax" as const,httpOnly:part.startsWith("sid=")};}));
      const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));page.setDefaultTimeout(15000);
      await page.goto(`${input.origin}/staff/applications/${input.applicationId}`);
      const panel=page.locator("details").filter({has:page.locator("summary",{hasText:labels.title})}).last();
      await panel.waitFor();if(!await panel.evaluate(element=>(element as HTMLDetailsElement).open))await panel.locator("summary").click();
      await panel.getByText(labels.preparationNotice,{exact:false}).waitFor();
      await panel.getByText(input.programName,{exact:true}).waitFor();
      assert.equal(await panel.getByRole("button",{name:"PDF",exact:true}).count(),0,"unpublished draft has no PDF/share action");
      assert.equal(await panel.getByRole("checkbox").count(),0,"draft is not an approval preview");
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${lang} overflow`);
      await panel.screenshot({path:`${folder}/${lang}-${width}.png`});await context.close();
    }
    assert.deepEqual(errors,[]);
    return {languages:3,unpublishedDraftViews:3,horizontalOverflow:0,runtimeErrors:0,externalProviderRequests:0};
  } finally {await pool.query("UPDATE users SET language=$2 WHERE id=$1",[input.staffId,previous]);await browser.close();}
}
