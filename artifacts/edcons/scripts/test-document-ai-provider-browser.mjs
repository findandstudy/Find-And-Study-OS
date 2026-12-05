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
await mkdir("/tmp/document-ai-provider-browser",{recursive:true});
try{for(const [locale,width] of [["en",1440],["tr",390],["ar",390]]){
 const copy=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
 const page=await browser.newPage({viewport:{width,height:950}}),commands=[],errors=[];let rejectNext=false;
 let row={id:11,name:"TEST extractor",slug:"test-extractor",provider:"anthropic",model:"fixture-primary",temperature:"0.20",maxTokens:4096,isActive:false,isDefault:false,systemPrompt:"",systemPromptByLang:{},fields:[{key:"firstName",label:"First name",type:"string"}],rules:{globalRules:[],perDocType:{}},scopes:["student_intake"],documentTypes:["diploma"],providerPolicyVersion:"a".repeat(64)};
 page.on("pageerror",e=>errors.push(e.message));await page.addInitScript(lang=>localStorage.setItem("edcons_lang",lang),locale);
 await page.route("**/*",async route=>{
  const url=new URL(route.request().url());if(url.origin!==base){await route.abort();return;}if(!url.pathname.startsWith("/api/")){await route.continue();return;}
  const method=route.request().method();let body={},status=200;
  if(url.pathname==="/api/auth/me")body={id:99,firstName:"TEST",lastName:"ADMIN",role:"super_admin",isActive:true,emailVerified:true,language:locale,permissions:[]};
  else if(url.pathname==="/api/ai-extractors/11"&&method==="GET")body={extractor:row};
  else if(url.pathname==="/api/ai-extractors/11/document-ai-policy"&&method==="PUT"){
   const command=route.request().postDataJSON();commands.push(command);
   if(rejectNext){status=409;body={error:"AI_PROVIDER_POLICY_REFRESH_REQUIRED"};rejectNext=false;}
   else{row={...row,providerPolicyVersion:"b".repeat(64),rules:{...row.rules,documentAiConnectionKey:command.connectionKey,documentAiFallbacks:{schemaVersion:1,fallbacks:command.fallbacks.map(b=>({...b,approvedBy:99,approvedAt:"2026-12-05T00:00:00Z"}))}}};body={extractor:row};}
  }else if(url.pathname==="/api/settings/available-years")body={years:[2026]};
  else if(url.pathname.includes("notifications")||url.pathname.includes("popup"))body=[];
  else if(url.pathname==="/api/notification-preferences")body={preferences:{popup:false}};
  else if(method!=="GET"&&!url.pathname.startsWith("/api/activity/"))throw new Error(`Unexpected mutation ${method} ${url.pathname}`);
  if(url.pathname.endsWith("/events")){await route.fulfill({status:200,contentType:"text/event-stream",body:": fixture\n\n"});return;}
  await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
 });
 await page.goto(base+"/admin/ai-extractors/11");await page.getByRole("tab",{name:copy.aiExtractor.tabModel,exact:true}).click();
 const card=page.getByTestId("document-ai-provider-policy");await card.getByText(copy.documentAiPolicy.noBackup,{exact:true}).waitFor();
 const save=card.getByRole("button",{name:copy.documentAiPolicy.save,exact:true});assert.equal(await save.isEnabled(),false);assert.equal(commands.length,0);
 await card.getByRole("button",{name:copy.documentAiPolicy.addBackup,exact:true}).click();
 const backup=card.locator("fieldset");await backup.getByLabel(copy.aiExtractor.model,{exact:true}).fill("fixture-backup");await backup.getByRole("checkbox",{name:copy.aiExtractor.scope_student_intake,exact:true}).check();
 assert.equal(await save.isEnabled(),false);await card.getByRole("checkbox",{name:copy.documentAiPolicy.confirm,exact:true}).check();await save.click();
 await card.getByText(copy.documentAiPolicy.saved,{exact:true}).waitFor();
 assert.deepEqual(commands,[{expectedVersion:"a".repeat(64),confirm:true,connectionKey:"claude",fallbacks:[{provider:"openai",connectionKey:"openai",model:"fixture-backup",scopes:["student_intake"]}]}]);
 assert.equal(await save.isEnabled(),false,"approval cannot be silently reused");
 await backup.getByLabel(copy.aiExtractor.model,{exact:true}).fill("fixture-changed");rejectNext=true;
 await card.getByRole("checkbox",{name:copy.documentAiPolicy.confirm,exact:true}).check();await save.click();
 await card.getByRole("alert").getByText(copy.documentAiPolicy.refresh,{exact:true}).waitFor();assert.equal(commands.length,2);
 await card.getByRole("button",{name:copy.common.retry,exact:true}).click();await backup.getByLabel(copy.aiExtractor.model,{exact:true}).waitFor();
 assert.equal(await backup.getByLabel(copy.aiExtractor.model,{exact:true}).inputValue(),"fixture-backup");assert.equal(await save.isEnabled(),false);
 assert.deepEqual(errors,[]);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
 await card.scrollIntoViewIfNeeded();await page.screenshot({path:`/tmp/document-ai-provider-browser/${locale}-${width}.png`});
 console.log(JSON.stringify({locale,width,explicitApproval:true,noReceiptForging:true,staleVersionRejected:true,errors}));await page.close();
}}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
