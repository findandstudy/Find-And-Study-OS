// Actual server-generated HTML, intercepted synthetic API only.
import assert from "node:assert/strict";
import {readFile,mkdir} from "node:fs/promises";
import {createRequire} from "node:module";
const {chromium}=createRequire(new URL("../../api-server/package.json",import.meta.url))("playwright-core");
const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||"/usr/bin/chromium"});
await mkdir("/tmp/document-disclosure-widget-browser",{recursive:true});
try{for(const inline of [false,true])for(const width of [1440,390]){
 const html=await readFile(inline?"/tmp/document-disclosure-widget-inline.html":"/tmp/document-disclosure-widget.html","utf8");
 const page=await browser.newPage({viewport:{width,height:950}}),commands=[],errors=[];page.setDefaultTimeout(10_000);
 page.on("pageerror",error=>errors.push(error.message));page.on("dialog",dialog=>{console.error("WIDGET_DIALOG",dialog.message());dialog.dismiss();});
 await page.route("**/*",async route=>{
  const u=new URL(route.request().url()),method=route.request().method();let body={};
  if(u.hostname==="widget.test"){await route.fulfill({contentType:"text/html",body:html});return;}
  if(!u.pathname.startsWith("/api/")){await route.abort();return;}
  if(u.pathname.endsWith("/config"))body={name:"TEST",presetFilters:{},lockedFilters:[],hiddenFilters:[]};
  else if(u.pathname.endsWith("/programs"))body={data:[{id:1,name:"TEST Program",universityName:"TEST University",tuitionFee:1000,currency:"USD",degree:"Bachelor",language:"English"}],meta:{total:1,totalPages:1,page:1}};
  else if(u.pathname.endsWith("/filters"))body={countries:[],cities:[],universityTypes:[],universities:[],degrees:[],languages:[],fields:[]};
  else if(u.pathname.endsWith("document-requirements"))body=[{documentType:"passport",mandatory:false,sortOrder:0}];
  else if(u.pathname.endsWith("/lead"))body={leadId:1,created:true,documentSessionToken:"TEST-widget-document-session"};
  else if(u.pathname.endsWith("/lead-documents"))body={saved:1};
  else if(u.pathname.endsWith("/document-provider-policy")){assert.equal(u.searchParams.get("scope"),"embed");assert.equal(route.request().headers()["x-application-session"],"TEST-widget-document-session");body={hash:"d".repeat(64),providers:[{provider:"anthropic",model:"fixture-primary"},{provider:"gemini",model:"fixture-backup"}]};}
  else if(u.pathname.endsWith("/extract-document")){commands.push(route.request().postDataJSON());body={extracted:{passportNumber:"TEST00018"}};}
  else if(u.pathname.endsWith("/catalog-options"))body={grouped:{exams:[],grading_systems:[]}};
  else if(method!=="GET")throw new Error(`Unexpected widget mutation ${method} ${u.pathname}`);
  await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(body),headers:{"Access-Control-Allow-Origin":"*"}});
 });
 await page.goto("http://widget.test/");if(!inline)await page.locator('[data-apply="1"]').click();
 await page.locator('input[name="firstName"]').fill("TEST");await page.locator('input[name="lastName"]').fill("WIDGET");await page.locator('input[name="email"]').fill("TEST-widget@findandstudy.com");
 await page.locator('.ew-cc-trigger').click();await page.locator('.ew-cc-item').first().click();await page.locator('input[name="phone"]').fill("5550000000");await page.locator('#ew-next-personal').click();
 const card=page.locator('.ew-provider-disclosure');await card.getByText("2. gemini · fixture-backup",{exact:true}).waitFor();const consent=page.locator('#ew-provider-consent');
 assert.equal(await consent.isChecked(),false);assert.equal(await page.locator('#ew-analyze-btn').isEnabled(),false);assert.equal(commands.length,0);
 if(!inline){
  await page.locator('[data-doc-input="passport"]').setInputFiles({name:"TEST-widget.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\nTEST ONLY\n%%EOF")});
  await page.locator('.ew-doc-status').waitFor();assert.equal(await consent.isChecked(),false);
 }
 await consent.check();assert.equal(await page.locator('#ew-analyze-btn').isEnabled(),true);
 await card.scrollIntoViewIfNeeded();await page.screenshot({path:`/tmp/document-disclosure-widget-browser/${inline?"inline":"modal"}-${width}-consent.png`});
 if(!inline){await page.locator('#ew-analyze-btn').click();await page.locator('#ew-back-upload').waitFor();assert.equal(commands.length,1);assert.equal(commands[0].providerPolicyHash,"d".repeat(64));assert.equal(commands[0].providerConsent,true);assert.equal(commands[0].scope,"embed");}
 assert.deepEqual(errors,[]);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
 await page.screenshot({path:`/tmp/document-disclosure-widget-browser/${inline?"inline":"modal"}-${width}.png`});console.log(JSON.stringify({audience:"embed",inline,width,explicitConsent:true,syntheticProviderCommands:commands.length,errors}));await page.close();
}}catch(error){for(const context of browser.contexts())for(const page of context.pages())console.error("WIDGET_FAILURE",await page.locator("body").innerText());throw error;}finally{await browser.close();}
