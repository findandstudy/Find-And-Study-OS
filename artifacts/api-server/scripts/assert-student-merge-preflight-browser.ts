import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { pool } from "@workspace/db";

export async function assertStudentMergePreflightBrowser(input:{origin:string;reviewer:{id:number};reviewerCookie:string;sourceId:number;targetId:number}){
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
  assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  assert.match(input.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const previous=(await pool.query("SELECT language FROM users WHERE id=$1",[input.reviewer.id])).rows[0].language;
  const browser=await chromium.launch({headless:true,executablePath:"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
  const errors:string[]=[],folder="/tmp/merge-preflight-browser";await mkdir(folder,{recursive:true});
  try{
    for(const [lang,width] of [["en",1440],["tr",390],["ar",390]] as const){
      await pool.query("DELETE FROM pg_rate_limits WHERE key=$1",[`student-merge-preflight:user:${input.reviewer.id}`]);
      await pool.query("UPDATE users SET language=$2,permission_overrides=NULL WHERE id=$1",[input.reviewer.id,lang]);
      const labels=JSON.parse(await readFile(new URL(`../../edcons/src/lib/i18n/translations/${lang}.json`,import.meta.url),"utf8")).studentMerge;
      const context=await browser.newContext({viewport:{width,height:1000}});
      await context.route("**/*",async route=>{const target=new URL(route.request().url());if(target.origin===input.origin||["data:","blob:"].includes(target.protocol))await route.continue();else await route.abort("blockedbyclient");});
      await context.addCookies(input.reviewerCookie.split("; ").map(part=>{const split=part.indexOf("=");return{name:part.slice(0,split),value:part.slice(split+1),url:input.origin,sameSite:"Lax" as const,httpOnly:part.startsWith("sid=")};}));
      const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));page.setDefaultTimeout(15000);
      await page.goto(input.origin+"/admin/data-quality");
      const row=page.locator("div.rounded-lg.border.p-3").filter({hasText:`${input.sourceId}, ${input.targetId}`}).first();
      await row.getByRole("button",{name:labels.preview,exact:true}).click();
      const dialog=page.getByRole("dialog");await dialog.getByRole("button",{name:labels.preview,exact:true}).click();
      await dialog.getByText(labels.closed,{exact:true}).waitFor();
      assert.equal(await dialog.getByRole("button",{name:/^(Merge|Birleştir)$/}).count(),0,"no merge command");
      assert.equal((await dialog.innerText()).includes("{count}"),false,"counts interpolated");
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${lang} horizontal overflow`);
      await dialog.screenshot({path:`${folder}/${lang}-${width}.png`});
      await pool.query("UPDATE users SET permission_overrides=$2::jsonb WHERE id=$1",[input.reviewer.id,JSON.stringify({"students.edit":false})]);
      const denied=page.waitForResponse(r=>r.url().endsWith("/student-merge/preview")&&r.request().method()==="POST");
      await dialog.getByRole("button",{name:labels.preview,exact:true}).click();assert.equal((await denied).status(),403);
      await dialog.getByRole("alert").getByText(labels.error,{exact:true}).waitFor();
      assert.equal(await dialog.getByText(labels.closed,{exact:true}).count(),0,"stale result cleared on denial");
      await context.close();
    }
    assert.deepEqual(errors,[]);
    return {languages:3,actualPreviews:3,currentRevocations:3,horizontalOverflow:0,runtimeErrors:0,mergedRecords:0,providerRequests:0};
  }finally{await pool.query("UPDATE users SET language=$2,permission_overrides=NULL WHERE id=$1",[input.reviewer.id,previous]);await browser.close();}
}
