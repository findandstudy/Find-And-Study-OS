// Built application, synthetic intercepted API only. No remote systems or credentials.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import path from "node:path";
const {chromium}=createRequire(new URL("../../api-server/package.json",import.meta.url))("playwright-core");
const root=fileURLToPath(new URL("../dist/public/",import.meta.url));
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,"http://localhost").pathname,target=path.resolve(root,path.extname(p)?p.slice(1):"index.html");if(!target.startsWith(root)){res.writeHead(404).end();return;}res.setHeader("Content-Type",({".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".woff2":"font/woff2"})[path.extname(target)]||"text/html");res.end(await readFile(target));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const base=`http://127.0.0.1:${server.address().port}`,browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||"/usr/bin/chromium"});
await mkdir("/tmp/document-disclosure-public-browser",{recursive:true});
const program={id:1,name:"TEST Synthetic Program",universityId:1,universityName:"TEST University",countryName:"Türkiye",cityName:"Istanbul",degree:"Bachelor",language:"English",tuitionFee:1000,currency:"USD",feeType:"Per Year",duration:"4 Years",isActive:true};
const facets={countries:["Türkiye"],cities:["Istanbul"],universityTypes:["private"],universities:[{id:1,name:"TEST University"}],degrees:["Bachelor"],languages:["English"],fields:[],feeRange:{min:0,max:2000}};
try{for(const width of [1440,390]){
 const page=await browser.newPage({viewport:{width,height:950}}),commands=[],errors=[];page.setDefaultTimeout(10_000);
 page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/*",async route=>{
  const u=new URL(route.request().url());if(u.origin!==base){await route.abort();return;}if(!u.pathname.startsWith("/api/")){await route.continue();return;}
  const method=route.request().method();let body={},status=200;
  if(u.pathname==="/api/auth/me"){status=401;body={error:"Not authenticated"};}
  else if(u.pathname==="/api/course-finder/applicant-context")body={nationalityCode:null,source:"missing",countries:[{name:"Türkiye",code:"TR"}]};
  else if(u.pathname==="/api/course-finder")body={data:[program],meta:{total:1,totalPages:1,page:1}};
  else if(u.pathname==="/api/course-finder/filters")body=facets;
  else if(u.pathname.includes("document-requirements"))body=[{documentType:"passport",mandatory:false,sortOrder:0}];
  else if(u.pathname==="/api/countries"||u.pathname==="/api/public/countries")body={data:[{id:1,name:"Türkiye",code:"TR",dialCode:"+90"}]};
  else if(u.pathname==="/api/public/ai/document-provider-policy"){assert.ok(route.request().headers()["x-application-session"]);body={hash:"c".repeat(64),providers:[{provider:"gemini",model:"fixture-primary"},{provider:"anthropic",model:"fixture-backup"}]};}
  else if(u.pathname==="/api/public/lead")body={leadId:1};
  else if(u.pathname==="/api/public/ai/extract-document"){commands.push(route.request().postDataJSON());if(commands.length===1){status=503;body={error:"AI analysis unavailable"};}else body={extracted:{passportNumber:"QA0004729",dateOfBirth:"2004-04-12",gender:"female",nationality:"Türkiye",gpa:"3.72 / 4",languageScore:"IELTS_ACADEMIC 6.5"},warnings:[]};}
  else if(u.pathname.includes("notifications")||u.pathname.includes("popup"))body=[];
  else if(method!=="GET"&&!u.pathname.startsWith("/api/activity/"))throw new Error(`Unexpected ${method} ${u.pathname}`);
  await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
 });
 await page.goto(base+"/en/programs?programId=1");const dialog=page.getByRole("dialog");await dialog.waitFor();
 const inputs=dialog.locator('input');await inputs.nth(0).fill("TEST");await inputs.nth(1).fill("PUBLIC");await dialog.locator('input[type="email"]').fill("TEST-disclosure@findandstudy.com");
 await dialog.getByRole("button",{name:"Code",exact:true}).click();await dialog.getByRole("button",{name:/\+90/}).click();await dialog.locator('input[inputmode="numeric"]').fill("5550000000");
 await dialog.getByRole("button",{name:"Next",exact:true}).click();const card=page.getByTestId("document-ai-disclosure");await card.getByText("2. anthropic · fixture-backup",{exact:true}).waitFor();
 await dialog.locator('input[type="file"]').first().setInputFiles({name:"TEST-public.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\nTEST ONLY\n%%EOF")});
 const analyze=dialog.getByRole("button",{name:"Analyze with AI & Continue",exact:true});assert.equal(await analyze.isEnabled(),false);assert.equal(commands.length,0);
 await card.getByRole("checkbox").check();await card.scrollIntoViewIfNeeded();await page.screenshot({path:`/tmp/document-disclosure-public-browser/public-${width}-consent.png`});await analyze.click();
 await dialog.getByRole("alert").filter({hasText:"AI analysis unavailable"}).waitFor();
 await card.getByRole("checkbox").check();await analyze.click();
 await dialog.locator('input[value="QA0004729"]').waitFor();
 assert.equal(await dialog.locator('input[type="email"]').inputValue(),"TEST-disclosure@findandstudy.com");
 assert.equal(commands.length,2);assert.equal(commands[1].providerConsent,true);assert.equal(commands[1].providerPolicyHash,"c".repeat(64));assert.equal(commands[1].documents.length,1);assert.deepEqual(errors,[]);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));await page.screenshot({path:`/tmp/document-disclosure-public-browser/public-${width}.png`});
 console.log(JSON.stringify({audience:"public",width,explicitConsent:true,noProfileWrite:true,errors}));await page.close();
}}catch(error){for(const context of browser.contexts())for(const page of context.pages()){
 const details=page.getByRole("button",{name:/errorBoundary.details|technical details/i});
 if(await details.isVisible())await details.click();
 console.error("PUBLIC_FAILURE",page.url(),(await page.locator("body").innerText()).slice(0,4000));
}throw error;}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
