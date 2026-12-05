// Built UI with synthetic intercepted API. No staging/Apply/provider requests.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import path from "node:path";
const {chromium}=createRequire(new URL("../../api-server/package.json",import.meta.url))("playwright-core");
const root=fileURLToPath(new URL("../dist/public/",import.meta.url));
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,"http://localhost").pathname,target=path.resolve(root,path.extname(p)?p.slice(1):"index.html");if(!target.startsWith(root)){res.writeHead(404).end();return;}const types={".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".png":"image/png",".woff2":"font/woff2"};res.setHeader("Content-Type",types[path.extname(target)]||"text/html");res.end(await readFile(target));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const base=`http://127.0.0.1:${server.address().port}`,browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||"/usr/bin/chromium"});
await mkdir("/tmp/existing-document-browser",{recursive:true});
try{
 for(const [locale,width,impersonated] of [["en",1440,false],["tr",390,false],["ar",390,false],["en",1440,true]])for(const mode of impersonated?["manual"]:["ai","manual"]){
  const copy=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
  const page=await browser.newPage({viewport:{width,height:900}}),writes=[],errors=[];
  const profile={id:77,userId:99,firstName:"TEST",lastName:"STUDENT",highSchool:"EXISTING SCHOOL",gpa:"3 / 4",languageScore:"TEST_REVIEW 7"};
  const original=structuredClone(profile);let approved=false;
  const selectedIdentityFields=mode==="manual"&&!impersonated?{addressCity:"GUJRAT",cityOfBirth:"LAHORE",gender:"male"}:{};
  const document={id:101,studentId:77,name:"TEST diploma.pdf",type:"diploma",status:"pending",mimeType:"application/pdf",fileKey:"test/diploma.pdf",createdAt:"2026-12-05T00:00:00Z"};
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(lang=>localStorage.setItem("edcons_lang",lang),locale);
  await page.route("**/*",async route=>{
   const url=new URL(route.request().url());if(url.origin!==base){await route.abort();return;}if(!url.pathname.startsWith("/api/")){await route.continue();return;}
   const method=route.request().method();let body={},status=200;
   if(url.pathname==="/api/auth/me")body={id:99,firstName:"TEST",lastName:"STUDENT",role:"student",email:"test@findandstudy.com",isActive:true,emailVerified:true,language:locale,permissions:[],isImpersonating:impersonated};
   else if(url.pathname==="/api/students/me")body=profile;
   else if(url.pathname==="/api/documents")body=[document];
   else if(url.pathname==="/api/students/me/document-intake/requests")body={data:approved?[]:[{id:1,documentId:101,name:document.name}]};
   else if(url.pathname==="/api/students/me/document-intake/provider-policy")body={hash:"a".repeat(64),providers:[{provider:"anthropic",model:"fixture-primary"},{provider:"openai",model:"fixture-backup"}],fallbackCount:1};
   else if(url.pathname==="/api/students/me/document-intake/preview"){
    const data=route.request().postDataJSON();writes.push({kind:"preview",data});
    body={proposalId:"00000000-0000-4000-8000-000000000001",mode:data.mode,fields:data.mode==="ai"?{gpa:"3.5 / 4",languageScore:"TEST_REVIEW 7.5"}:selectedIdentityFields,current:profile,documentIds:[101]};
   }else if(url.pathname==="/api/students/me/document-intake/approve"){
    const data=route.request().postDataJSON();writes.push({kind:"approve",data});Object.assign(profile,data.changes);approved=true;body={approved:true};
   }else if(url.pathname==="/api/catalog-options")body={grouped:{grading_systems:[{id:1,value:"4-point",isActive:true,metadata:{schemaVersion:1,scale:4,min:0,max:4,step:0.01}}],exams:[{id:2,value:"TEST review exam",isActive:true,metadata:{schemaVersion:1,code:"TEST_REVIEW",kind:"numeric",min:0,max:9,step:0.5,inputMode:"number",sourceUrl:"https://example.test/exam",checkedAt:"2026-12-05"}}]}};
   else if(url.pathname==="/api/applications")body={data:[]};
   else if(url.pathname==="/api/students/me/missing-docs")body=[];
   else if(url.pathname==="/api/notification-preferences")body={preferences:{popup:false}};
   else if(url.pathname==="/api/settings/available-years")body={years:[2026]};
   else if(url.pathname.includes("notifications")||url.pathname.includes("popup"))body=[];
   else if(method!=="GET"&&!url.pathname.startsWith("/api/activity/"))throw new Error(`Unexpected mutation ${method} ${url.pathname}`);
   if(url.pathname.endsWith("/events")){await route.fulfill({status:200,contentType:"text/event-stream",body:": fixture\n\n"});return;}
   await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
  });
  const directLink=locale==="en"&&mode==="manual";
  await page.goto(base+"/student/documents"+(directLink?"?reviewDoc=101":""));
  if(!directLink)await page.getByRole("region",{name:copy.studentIntake.review,exact:true}).getByRole("button",{name:copy.studentIntake.read,exact:true}).click();
  const dialog=page.getByRole("dialog");await dialog.waitFor();
  assert.equal(await dialog.locator('input[type="file"]').count(),0,"existing documents must never be uploaded again");
  assert.equal(await dialog.getByRole("button",{name:copy.studentIntake.read,exact:true}).isEnabled(),false);
  assert.equal(writes.length,0);
  if(mode==="ai"){
   await dialog.getByRole("checkbox",{name:copy.studentIntake.readConsent,exact:true}).check();
   await dialog.getByRole("button",{name:copy.studentIntake.read,exact:true}).click();
  }else await dialog.getByRole("button",{name:copy.studentIntake.manual,exact:true}).click();
  await dialog.getByText(copy.studentIntake.review,{exact:true}).waitFor();
  assert.deepEqual(profile,original,"preview must not write the profile");
  assert.deepEqual(writes[0].data,{documentIds:[101],mode,consent:true,...(mode==="ai"?{providerPolicyHash:"a".repeat(64)}:{})});
  if(mode==="ai"){
   await dialog.getByRole("checkbox",{name:copy.account.gpa,exact:true}).check();
   await dialog.getByRole("checkbox",{name:copy.account.languageScore,exact:true}).check();
  }
  if(mode==="manual"&&!impersonated){
   for(const key of ["addressCity","cityOfBirth","gender"]){
    const checkbox=dialog.getByRole("checkbox",{name:copy.account[key],exact:true});assert.equal(await checkbox.isChecked(),false);await checkbox.check();
    if(key==="gender")await dialog.getByRole("combobox",{name:copy.account[key],exact:true}).selectOption("male");
    else await dialog.getByRole("textbox",{name:copy.account[key],exact:true}).fill(selectedIdentityFields[key]);
   }
   assert.deepEqual(profile,original,"selected identity fields remain a preview until explicit approval");
  }
  const confirmation=dialog.getByRole("button",{name:mode==="ai"||Object.keys(selectedIdentityFields).length?copy.studentIntake.approve:copy.common.confirm,exact:true});
  assert.equal(await confirmation.isEnabled(),false);
  if(impersonated){
   assert.equal(await dialog.getByRole("checkbox",{name:copy.studentIntake.approveConsent,exact:true}).isDisabled(),true);
   await dialog.getByText(copy.studentIntake.directSessionRequired,{exact:true}).waitFor();
   assert.equal(writes.length,1);assert.deepEqual(profile,original);
   await page.screenshot({path:`/tmp/existing-document-browser/impersonated-en-1440.png`});
   console.log(JSON.stringify({locale,width,impersonated:true,previewOnly:true,profileUnchanged:true}));await page.close();continue;
  }
  await dialog.getByRole("checkbox",{name:copy.studentIntake.approveConsent,exact:true}).check();
  await page.screenshot({path:`/tmp/existing-document-browser/${locale}-${width}-${mode}.png`});
  await confirmation.click();await dialog.getByText(copy.studentIntake.profileSaved,{exact:true}).waitFor();
  assert.equal(writes.length,2);const approvedPayload=writes[1].data;
  assert.equal(approvedPayload.consent,true);assert.equal(approvedPayload.reviewOnly,mode==="manual"&&!Object.keys(selectedIdentityFields).length);
  assert.deepEqual(approvedPayload.changes,mode==="ai"?{gpa:"3.5 / 4",languageScore:"TEST_REVIEW 7.5"}:selectedIdentityFields);
  assert.equal(profile.highSchool,original.highSchool);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({locale,width,mode,noUpload:true,explicitConsents:true,selectedFieldsOnly:true,errors}));
  await page.close();
 }
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
