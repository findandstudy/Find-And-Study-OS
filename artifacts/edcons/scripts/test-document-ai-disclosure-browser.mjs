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
await mkdir("/tmp/document-disclosure-browser",{recursive:true});
try{
for(const role of ["super_admin","agent"])for(const [locale,width] of [["en",1440],["tr",390],["ar",390]]){
 const copy=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
 const page=await browser.newPage({viewport:{width,height:950}}),commands=[],errors=[];
 page.setDefaultTimeout(10_000);
 let policyHash="a".repeat(64),metadataFailure=false,metadataRequests=0,rejectNext=false;
 page.on("pageerror",error=>errors.push(error.message));page.on("console",msg=>{if(msg.type()==="error")console.error("UI_CONSOLE",msg.text());});await page.addInitScript(lang=>localStorage.setItem("edcons_lang",lang),locale);
 await page.route("**/*",async route=>{
  const url=new URL(route.request().url());if(url.origin!==base){await route.abort();return;}if(!url.pathname.startsWith("/api/")){await route.continue();return;}
  const method=route.request().method();let body={},status=200;
  if(url.pathname==="/api/auth/me")body={id:99,firstName:"TEST",lastName:"DISCLOSURE",role,isActive:true,emailVerified:true,language:locale,permissions:[],agentStaffPermissions:["students","documents"],agentId:1};
  else if(url.pathname==="/api/ai/document-provider-policy"){metadataRequests++;status=metadataFailure?503:200;body=metadataFailure?{error:"AI_DOCUMENT_UNAVAILABLE"}:{hash:policyHash,providers:[{provider:"anthropic",model:"fixture-primary"},{provider:"openai",model:"fixture-backup"}]};}
  else if(url.pathname==="/api/ai/extract-document"){commands.push(route.request().postDataJSON());if(rejectNext){rejectNext=false;status=409;body={error:"AI_PROVIDER_POLICY_REFRESH_REQUIRED"};}else body={extracted:{passportNumber:"QA0004729",dateOfBirth:"2004-04-12",gender:"female",nationality:"Türkiye",gpa:"3.72 / 4",languageScore:"IELTS_ACADEMIC 6.5"},warnings:[]};}
  else if(url.pathname==="/api/catalog-options")body={grouped:{degree:[{id:1,value:"Bachelor",isActive:true,sortOrder:1}],grading_systems:[],exams:[]}};
  else if(url.pathname.includes("document-requirements"))body=[{documentType:"passport",mandatory:false,sortOrder:0}];
  else if(url.pathname==="/api/countries")body={data:[{id:1,name:"Türkiye",code:"TR"}]};
  else if(url.pathname.startsWith("/api/pipeline-stages/"))body=[{id:1,entityType:"student",key:"new",label:"New",sortOrder:0}];
  else if(url.pathname==="/api/settings/available-years")body={years:[2026]};
  else if(url.pathname==="/api/students")body={data:[],meta:{total:0}};
  else if(url.pathname==="/api/agents/me")body={id:1,status:"active",commercialStatus:"active",isActive:true};
  else if(url.pathname==="/api/agents/me/sub-agents")body={data:[]};
  else if(url.pathname==="/api/notification-preferences")body={preferences:{popup:false}};
  else if(url.pathname==="/api/agents"||url.pathname==="/api/users"||url.pathname==="/api/staff")body={data:[]};
  else if(url.pathname.includes("notifications")||url.pathname.includes("popup"))body=[];
  else if(method!=="GET"&&!url.pathname.startsWith("/api/activity/"))throw new Error(`Unexpected mutation ${method} ${url.pathname}`);
  if(url.pathname.endsWith("/events")){await route.fulfill({status:200,contentType:"text/event-stream",body:": fixture\n\n"});return;}
  await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
 });
 await page.goto(base+(role==="agent"?"/agent/students":"/staff/students"));
 await page.getByRole("button",{name:Object.values(copy).find(value=>value&&typeof value==="object"&&"s7099d2f7" in value).s7099d2f7,exact:true}).click();
 const dialog=page.getByRole("dialog"),card=page.getByTestId("document-ai-disclosure");await card.getByText("2. openai · fixture-backup",{exact:true}).waitFor();
 const consent=card.getByRole("checkbox");assert.equal(await consent.isChecked(),false);assert.equal(commands.length,0);
 await consent.check();
 await dialog.locator('input[type="file"]').first().setInputFiles({name:"TEST-only.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\nTEST ONLY synthetic document\n%%EOF")});
 await dialog.locator('input[type="file"]').first().waitFor({state:"attached"});
 // The document state, even without a policy change, invalidates the earlier approval.
 await page.waitForFunction(()=>document.querySelector('[data-testid="document-ai-disclosure"] input')?.checked===false);
 assert.equal(await consent.isChecked(),false);assert.equal(commands.length,0);
 metadataFailure=true;await card.getByRole("button",{name:copy.common.retry,exact:true}).click();await card.getByRole("alert").waitFor();assert.equal(await consent.isEnabled(),false);
 metadataFailure=false;policyHash="b".repeat(64);await card.getByRole("button",{name:copy.common.retry,exact:true}).click();await card.getByText("2. openai · fixture-backup",{exact:true}).waitFor();
 assert.equal(await consent.isChecked(),false);await consent.check();
 await card.scrollIntoViewIfNeeded();const bounds=await card.boundingBox();assert.ok(bounds&&bounds.x>=-1&&bounds.x+bounds.width<=width+1);await page.screenshot({path:`/tmp/document-disclosure-browser/${role}-${locale}-${width}-consent.png`});
 const analyze=dialog.locator('button').filter({has:page.locator('svg.lucide-sparkles')}).last();await analyze.click();
 await page.waitForFunction(()=>!document.querySelector('[data-testid="document-ai-disclosure"]'));
 await dialog.locator('input[value="QA0004729"]').waitFor();
 assert.equal(await dialog.locator('input[type="date"]').first().inputValue(),"2004-04-12");
 assert.equal(commands.length,1);assert.equal(commands[0].providerConsent,true);assert.equal(commands[0].providerPolicyHash,"b".repeat(64));assert.equal(commands[0].documents.length,1);
 assert.equal(metadataRequests,3);assert.deepEqual(errors,[]);
 if(role==="super_admin"&&locale==="en"){
  await dialog.getByRole("button",{name:copy.common.back,exact:true}).click();await card.getByText("2. openai · fixture-backup",{exact:true}).waitFor();
  assert.equal(await consent.isChecked(),false);await consent.check();rejectNext=true;
  await dialog.locator('button').filter({has:page.locator('svg.lucide-sparkles')}).last().click();
  await dialog.getByText(copy.studentIntake.refresh,{exact:false}).waitFor();assert.equal(commands.length,2);
  await card.waitFor();
  assert.equal((await dialog.innerText()).includes("AI_PROVIDER_POLICY_REFRESH_REQUIRED"),false);
 }

 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),"no page overflow");
 await page.screenshot({path:`/tmp/document-disclosure-browser/${role}-${locale}-${width}.png`});
 console.log(JSON.stringify({role,locale,width,explicitConsent:true,changedFilesInvalidateApproval:true,metadataFailureClosed:true,noProfileWrite:true,errors}));await page.close();
}
}catch(error){for(const context of browser.contexts())for(const page of context.pages()){const details=page.getByRole("button",{name:"Technical details",exact:true});if(await details.count())await details.click();console.error("BROWSER_FAILURE",page.url(),await page.locator("body").innerText());}throw error;}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
