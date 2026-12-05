import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

/** Actual built UI, disposable records, actual session/CSRF and HTTP routes.
 * No fulfilled requests, authentication cache seed or external integration.
 */
export async function assertApplicationAlternativesBrowser(options: { origin:string; applicationId:number; staffCookie:string; studentCookie:string; programName:string }) {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
  assert.match(options.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const browser=await chromium.launch({headless:true,executablePath:"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
  const errors:string[]=[],folder="/tmp/alternative-offer-browser";
  await mkdir(folder,{recursive:true});
  try{
    for(const [role,cookie,width] of [["staff",options.staffCookie,1440],["student",options.studentCookie,390]] as const){
      const context=await browser.newContext({viewport:{width,height:1000},acceptDownloads:true});
      await context.route("**/*",async route=>{
        const target=new URL(route.request().url());
        if(target.origin===options.origin||["data:","blob:"].includes(target.protocol))await route.continue();else await route.abort("blockedbyclient");
      });
      await context.addCookies(cookie.split("; ").map(part=>{const split=part.indexOf("=");return {name:part.slice(0,split),value:part.slice(split+1),url:options.origin,sameSite:"Lax" as const,httpOnly:part.startsWith("sid=")};}));
      const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));
      page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(15000);
      const path=role==="staff"?`/staff/applications/${options.applicationId}`:`/student/applications?applicationId=${options.applicationId}`;
      await page.goto(options.origin+path);
      const panel=page.locator("details").filter({has:page.locator("summary",{hasText:"Alternative programs"})}).last();
      await panel.waitFor();
      if(!await panel.getAttribute("open")){
        // An empty open attribute is truthy semantically; use the DOM property.
        if(!await panel.evaluate(element=>(element as HTMLDetailsElement).open))await panel.locator("summary").click();
      }
      await panel.getByText(options.programName,{exact:true}).waitFor();
      if(role==="staff"){
        await panel.getByRole("button",{name:"Preview alternatives",exact:true}).click();
        await panel.getByRole("checkbox").check();
        const published=page.waitForResponse(response=>response.url().endsWith("/alternatives/publish")&&response.request().method()==="POST");
        await panel.getByRole("button",{name:"Share with student",exact:true}).click();
        assert.equal((await published).status(),200);
        await panel.getByRole("button",{name:"PDF",exact:true}).waitFor();
      }else{
        const decided=page.waitForResponse(response=>response.url().endsWith("/alternatives/decision")&&response.request().method()==="POST");
        await panel.getByRole("button",{name:"I am interested",exact:true}).first().click();
        assert.equal((await decided).status(),200);
        await panel.getByText("Your response has been recorded.",{exact:true}).waitFor();
      }
      assert.match(await panel.innerText(),/64 \/ 100/);
      assert.match(await panel.innerText(),/65 \/ 100/);
      const downloaded=page.waitForEvent("download");
      await panel.getByRole("button",{name:"PDF",exact:true}).click();
      const file=await downloaded;await file.saveAs(`${folder}/${role}-offer.pdf`);
      assert.equal(await file.failure(),null);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${role} horizontal overflow`);
      await page.screenshot({path:`${folder}/${role}-${width}.png`,fullPage:true});
      if(role==="student"){
        await panel.getByRole("link",{name:"Continue to program",exact:true}).click();
        await page.screenshot({path:`${folder}/student-continue.png`,fullPage:true});
        console.log(JSON.stringify({browserStep:"student_program_navigation",path:new URL(page.url()).pathname,search:new URL(page.url()).search}));
        await page.waitForURL(/\/student\/course-finder\?programId=/,{timeout:15000});
        try { await page.getByRole("dialog").waitFor(); }
        catch(error) {
          await page.screenshot({path:`${folder}/student-continue-failed.png`,fullPage:true});
          console.error(JSON.stringify({browserStep:"student_program_failed",errors,path:new URL(page.url()).pathname,body:(await page.locator("body").innerText()).slice(-1500)}));
          throw error;
        }
        assert.ok((await page.getByRole("dialog").innerText()).includes(options.programName));
      }
      console.log(JSON.stringify({browserStep:"completed",role}));
      await context.close();
    }
    assert.deepEqual(errors,[]);
    return {roles:2,actualUiPublishes:1,actualStudentChoices:1,actualPdfDownloads:2,overflow:0,runtimeErrors:0,externalProviderRequests:0};
  }finally{await browser.close();}
}
