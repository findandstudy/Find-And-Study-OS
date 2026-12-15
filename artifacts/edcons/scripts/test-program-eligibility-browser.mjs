// Built UI + synthetic intercepted HTTP. No remote requests, registration or personal data.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import path from "node:path";
const {chromium}=createRequire(new URL("../../api-server/package.json",import.meta.url))("playwright-core");
const root=path.resolve(fileURLToPath(new URL("../dist/public/",import.meta.url)));
const server=createServer(async(req,res)=>{try{const p=new URL(req.url,"http://localhost").pathname,target=path.resolve(root,path.extname(p)?p.slice(1):"index.html");if(!target.startsWith(root+path.sep)){res.writeHead(404).end();return;}res.setHeader("Content-Type",({".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".woff2":"font/woff2"})[path.extname(target)]||"text/html");res.end(await readFile(target));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const base=`http://127.0.0.1:${server.address().port}`,browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||"/usr/bin/chromium"});
await mkdir("/tmp/program-eligibility-browser",{recursive:true});
const selected={id:101,name:"TEST Computer Engineering",universityName:"TEST University",country:"Türkiye",countryCode:"TR",language:"English",field:"Engineering",academicStatus:"not_met",status:"review_required",reasons:[{code:"grade_not_met",outcome:"fail"}]};
const alternative={...selected,id:102,universityName:"TEST Alternative",academicStatus:"met",status:"compatible",city:"Istanbul",fee:10100,currency:"USD",feeType:"Per Year",reasons:[]};
try{for(const locale of ["en","tr"])for(const width of [1440,768,390,414,375]){
 const fallback=width===375,graduate=width===768 || width===414 || fallback,manualOnly=width===414;
 const schoolKey=graduate?"universityBachelor":"highSchool";
 const labels=graduate?["bachelor_certificate","bachelor_transcript","passport","photograph","cv","recommendation_letter","language_score"]:["cv"];
 const groupSizes=[];
 let resendCount=0,returning=false;
 let reads=0,begun=0,submitted=0;const page=await browser.newPage({viewport:{width,height:950}}),errors=[],requests=[];
 page.setDefaultTimeout(12000);page.on("pageerror",error=>errors.push(error.message));await page.addInitScript(lang=>localStorage.setItem("edcons_lang",lang),locale);
 const paged=width===1440 || width===390;
 let failNext=false;
 await page.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin!==base){await route.abort();return;}if(!url.pathname.startsWith("/api/")){await route.continue();return;}
 let body={},status=200;
 if(url.pathname==="/api/auth/me"){status=401;body={error:"Unauthorized"};}
 else if(url.pathname==="/api/auth/register"){
   const input=route.request().postDataJSON();
   assert.equal(input.registrationStep,"start");assert.equal(input.matchingProfile,undefined);begun++;
   status=201;body={registrationIntent:"a".repeat(64),requiresVerification:false};
 }
 else if(url.pathname==="/api/auth/registration/submit"){
   const request=route.request(),payload=request.postDataJSON();submitted++;
   assert.equal(request.headers()["x-registration-intent"],"a".repeat(64));
   assert.equal(payload.details.firstName,"EDITED");assert.equal(payload.details[schoolKey],"Corrected school");
   if(graduate)assert.equal(payload.details.highSchool,undefined);
   assert.equal(payload.matchingProfile.selectedProgramId,102);assert.equal(payload.programId,102);
   assert.equal(payload.confirmed,true);assert.deepEqual(payload.documents.map(doc=>doc.label).sort(),[...labels].sort());
   assert(!("leadId" in payload));assert(!("email" in payload.details));
   status=201;body={submitted:true,requiresVerification:true,verificationSent:width!==390};
 }
 else if(url.pathname==="/api/auth/login"){
   assert.equal(returning,true);
   status=403;body={code:"REGISTRATION_VERIFY_EMAIL",mailReceipt:"b".repeat(64)};
 }
 else if(url.pathname==="/api/auth/resend-verification-email"){
   assert.equal(route.request().headers()["x-registration-intent"],(returning?"b":"a").repeat(64));
   assert.equal(route.request().postDataJSON().email,"applicant@example.invalid");
   assert.equal(++resendCount,1);
   body={verificationSent:!returning};
 }
 else if(url.pathname==="/api/public/countries")body={data:[{code:"TR",name:"Türkiye",dialCode:"+90"}]};
 else if(url.pathname==="/api/catalog-options")body={grouped:{grading_systems:[],exams:[]}};
 else if(url.pathname==="/api/public/programs/102/document-requirements")body=labels.map((documentType,sortOrder)=>({documentType,mandatory:true,sortOrder}));
 else if(url.pathname==="/api/public/ai/document-provider-policy")body={hash:"d".repeat(64),providers:[{provider:"openai",model:"Test"}]};
 else if(url.pathname==="/api/public/ai/extract-document"){
   const command=route.request().postDataJSON();assert.equal(command.providerConsent,true);reads++;
   groupSizes.push(command.documents.length);
   assert.ok(command.documents.length<=5);
   body={extracted:reads===1?{firstName:"Test",lastName:"Example",highSchool:"Synthetic school"}:{universityBachelor:"Synthetic university"}};
   if(fallback && reads===2){status=503;body={error:"PROVIDER_ERROR_MUST_NOT_APPEAR"};}
 }
 else if(url.pathname==="/api/public/student-registration/matches"){
  const input=route.request().postDataJSON();requests.push(input);assert.equal(input.nationalityCode,"TR");
  if(paged && input.cards) {
    const rows=[{...selected,universityId:1},{...alternative,universityId:2}];
    const late={...alternative,id:304,name:"ZZZ 104",universityId:3,universityName:"ZZZ College",language:"French / German",field:"Arts"};
    if(input.browseSearch || input.browseLanguage || input.cards.field || input.cards.offset){
      const matches=(!input.browseSearch||input.browseSearch==="zzz 104") &&
        (!input.browseLanguage||["French","German"].includes(input.browseLanguage)) && (!input.cards.field||input.cards.field==="Arts");
      body={programs:matches?[late]:[],meta:{truncated:false}};
    } else {
      const all=[...rows,late];
      body={programs:rows,meta:{truncated:true,nextOffset:2},facets:{partial:false,currencies:["USD"],
        universities:all.map(p=>({id:p.universityId,name:p.universityName,country:p.country,code:p.countryCode})),
        rows:all.map(p=>({universityId:p.universityId,language:p.language,field:p.field,count:1}))}};
    }
  }
  else if(failNext){failNext=false;status=503;body={error:"INTERNAL_DATABASE_SECRET_MUST_NOT_APPEAR"};}
  else {const current=input.selectedProgramId===102?alternative:selected;body={details:{id:current.id,duration:"48 months",intakes:"September",description:"Public course description",tuition:{amount:10100,currency:"USD",verified:true}},programs:[selected,alternative,...Array.from({length:105},(_,i)=>({...selected,id:200+i,name:`ZZZ ${i}`,universityName:"ZZZ College",language:"French",field:"Arts"}))],destinations:[{code:"TR",name:"Türkiye",compatible:1,reviewRequired:1}],meta:{compatible:1,reviewRequired:1,excluded:0,truncated:true,alternativeSearchLimited:false},preview:input.selectedProgramId?{hash:"a".repeat(64),body:{selected:current,assessment:{academicStatus:current.academicStatus,decision:current.status,reasons:current.reasons},alternatives:current.id===101?[{program:alternative,location:"same_city",priceComparison:"comparable"},{program:{...alternative,id:103,currency:"EUR",feeType:"Per Semester"},location:"same_city",priceComparison:"separate"}]:[],authorizationEffect:"NONE"}}:null};}
 }
 else if(route.request().method()!=="GET")throw new Error(`Unexpected write ${url.pathname}`);
 await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
 });
 await page.goto(`${base}/${locale}/login`);
 const copy=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
 await page.getByRole("button",{name:copy.login.studentRegistration,exact:true}).click();
 await page.getByRole("heading",{name:copy.login.createAccount,exact:true}).waitFor();
 assert.equal(await page.locator("#study-nationality").count(),0);
 assert.equal(begun,0);
 const form=page.locator("form").filter({has:page.locator("#register-first-name")});
 await page.locator("#register-first-name").fill("Student");await page.locator("#register-last-name").fill("Test");
 await page.locator("#register-email").fill("applicant@example.invalid");
 await page.locator("#register-phone").locator("..").getByRole("button").first().click();
 await page.getByRole("button",{name:/\+90$/}).first().click();
 await page.locator("#register-phone").fill("5550000000");
 for(const input of ["#register-password","#register-confirm"])await page.locator(input).fill("Example-only-123");
 await form.locator("button[type=submit]").click();
 await page.locator("#study-nationality").waitFor();
 assert.equal(await page.locator('[aria-current="step"]').count(),0);
 assert.equal(begun,1);assert.equal(submitted,0);
 const find=page.getByRole("button",{name:locale==="tr"?"Uygun seçenekleri bul":"Find matching options",exact:true});assert.equal(await find.isDisabled(),true);
 await page.locator("#study-nationality").click();await page.getByRole("option",{name:"Türkiye",exact:true}).click();
 await page.locator("#study-education").click();await page.getByRole("option").nth(graduate?1:0).click();await page.locator("#study-target").click();await page.getByRole("option").nth(graduate?1:0).click();
 const exam=page.locator('select').filter({has:page.locator('option[value="__none__"]')});
 await exam.selectOption({label:locale==="tr"?"Henüz girmedim":"Not taken yet"});
 await find.click();
 await page.locator('[aria-current="step"]').getByText(copy.nav.programs,{exact:true}).waitFor({state:"attached"});
 const grid=page.getByTestId("program-grid");
 await grid.waitFor();
 const limited=page.getByText(copy.registrationBrowse.limited,{exact:true});
 if(paged) {
   assert.equal(await limited.count(),0);
   await page.getByRole("heading",{name:new RegExp(copy.registrationBrowse.programs)}).getByText("3",{exact:true}).waitFor();
 } else await limited.waitFor();
 assert.equal(await grid.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length),width>=1380?3:width>=640?2:1);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 if(width>=1024) assert((await grid.boundingBox()).width>width*0.65);
 if(width>=640) {
   const top=await grid.locator("article h3").evaluateAll(headings=>headings.slice(0,2).map(h=>h.getBoundingClientRect().top));
   assert.ok(top.length===2 && Math.abs(top[1]-top[0])<=1);
 } else {
   const [sort,filters]=await Promise.all([page.locator(".registration-sort").boundingBox(),page.locator("#match-filters").boundingBox()]);
   assert.ok(Math.abs(sort.y-filters.y)<=1 && sort.x+sort.width<=filters.x);
 }
 await page.screenshot({path:`/tmp/program-eligibility-browser/list-${locale}-${width}.png`});
 const search=page.locator("#match-search");
 if(paged){
   assert.equal(await page.locator("#program-info-304").count(),0);
   await page.getByRole("button",{name:copy.workPipelines.showMore,exact:true}).click();
   await page.locator("#program-info-304").waitFor();
   assert.equal(requests.at(-1).cards.offset,2);
 }
 await search.fill("zzz 104");
 await page.getByText("ZZZ 104",{exact:true}).waitFor();
 if(width<1024) await page.locator("#match-filters").click();
 await page.locator("#match-language").click();await page.getByRole("option",{name:"English",exact:true}).click();
 assert.equal(await page.getByText("ZZZ 104",{exact:true}).count(),0);
 await page.locator("#match-language").click();await page.getByRole("option",{name:"French",exact:true}).click();
 await page.locator("#match-field").click();await page.getByRole("option",{name:"Arts",exact:true}).click();
 if(width<1024) await page.getByRole("dialog").getByRole("button",{name:copy.common.done,exact:true}).click();
 await page.getByText("ZZZ 104",{exact:true}).waitFor();
 if(paged) {
   const last=requests.at(-1);
   assert.equal(last.browseLanguage,"French");assert.equal(last.cards.field,"Arts");
   assert.equal(last.browseSearch,"zzz 104");assert.equal(last.cards.offset,0);
 } else assert.equal(requests.length,1);
 assert.equal(requests[0].languageTest,undefined);assert.equal(requests[0].languageOverall,undefined);
 await page.getByRole("heading",{name:new RegExp(copy.registrationBrowse.programs)}).locator("..").getByRole("button").click();
 assert.equal(await search.inputValue(),"");
 const choose=locale==="tr"?"Seç":"Choose";
 await page.locator("#program-info-101").click();
 await page.getByRole("region",{name:copy.registrationBrowse.preview,exact:true}).waitFor();
 assert.equal(submitted,0);
 await page.getByRole("button",{name:copy.registrationBrowse.back,exact:true}).click();
 assert.equal(await page.locator("#program-info-101").evaluate(b=>document.activeElement===b),true);
 await page.locator("#program-choose-101").click();
 const preview=page.getByRole("region",{name:locale==="tr"?"Seçim önizlemesi":"Selection preview",exact:true});await preview.waitFor();
 await preview.getByText(copy.applicationAlternatives.title,{exact:true}).waitFor();
 await preview.getByText(locale==="tr"?"Notun gerekli asgari puanın altında.":"Your grade is below the required minimum.",{exact:true}).waitFor();
 assert((await preview.innerText()).includes(locale==="tr"?"akademik koşulları karşılamıyor":"does not meet these academic requirements"));
 await preview.getByText(copy.applicationAlternatives.separate,{exact:true}).waitFor();
 const previous=await preview.innerText();failNext=true;await preview.getByRole("button",{name:choose,exact:true}).first().click();await page.getByRole("alert").waitFor();assert.equal((await page.locator("body").innerText()).includes("INTERNAL_DATABASE_SECRET"),false);assert.equal(await preview.innerText(),previous);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
 await page.screenshot({path:`/tmp/program-eligibility-browser/${locale}-${width}.png`,fullPage:true});
 await preview.getByRole("button",{name:choose,exact:true}).first().click();
 await page.locator("#registration-next-documents").waitFor();
 await page.getByText("Public course description",{exact:true}).waitFor();
 await page.getByText("48 months",{exact:true}).waitFor();
 await page.getByText(copy.apply.requiredDocuments,{exact:true}).waitFor();
 await page.screenshot({path:`/tmp/program-eligibility-browser/details-${locale}-${width}.png`});
 assert.equal(await page.locator("#registration-documents-title").count(),0);
 await page.locator("#registration-next-documents").click();
 await page.locator("#registration-documents-title").waitFor();
 assert.equal(await page.locator("#match-search").count(),0);
 assert.equal(await page.locator("#register-first-name").count(),0);
 const manual=page.getByRole("button",{name:/Enter my details manually|Bilgilerimi elle gireceğim/i});
 assert.equal(await manual.isDisabled(),true);
 for(const [index,label] of labels.entries()){
   await page.locator("input[type=file]").nth(index).setInputFiles({name:label+".pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.7 synthetic "+index)});
   await page.getByText(label+".pdf",{exact:true}).first().waitFor();
 }
 const analyze=page.getByRole("button",{name:copy.apply.analyzeWithAi,exact:true});
 await analyze.waitFor();assert.equal(await analyze.isDisabled(),true);assert.equal(reads,0);
 if(manualOnly)await manual.click();
 else {
   const consent=page.getByTestId("document-ai-disclosure").getByRole("checkbox");await consent.check();
   await analyze.click();
   if(fallback){
     await page.getByText(copy.studentIntake.analysisFailed,{exact:true}).waitFor();
     assert.ok(!(await page.locator("body").innerText()).includes("PROVIDER_ERROR_MUST_NOT_APPEAR"));
     await manual.click();
   }
 }
 await page.getByRole("heading",{name:copy.apply.stepReview,exact:true}).waitFor();
 assert.deepEqual(groupSizes,manualOnly?[]:graduate?[5,1]:[1]);
 assert.equal(await page.locator("#review-firstName").inputValue(),manualOnly||fallback?"STUDENT":"TEST");
 await page.locator("#review-firstName").fill("Edited");
 assert.equal(await page.locator("#registration-"+schoolKey).inputValue(),manualOnly||fallback?"":graduate?"Synthetic university":"Synthetic school");
 if(graduate){
   assert.equal(await page.locator("#registration-highSchool").count(),0);
   assert.equal(await page.locator('label[for="registration-universityBachelor"]').innerText(),copy.account.universityBachelor);
 }
 await page.locator("#registration-"+schoolKey).fill("Corrected school");
 assert.equal(submitted,0);
 const submit=page.getByRole("button",{name:copy.apply.submitApplication,exact:true});
 assert.equal(await submit.isDisabled(),true);
 await page.locator('form input[type=checkbox]').check();
 await submit.click();
 await page.getByRole("heading",{name:copy.apply.appSubmitted,exact:true}).waitFor();
 assert.equal(submitted,1);assert.equal(begun,1);
 const resend=page.getByRole("button").filter({hasText:copy.studentIntake.resendLink});
 if(width===390){
   await page.getByText(copy.studentIntake.mailUnconfirmed,{exact:true}).waitFor();
   await resend.click();
 }
 await page.getByText(copy.studentIntake.checkLink,{exact:true}).waitFor();
 assert.equal(resendCount,width===390?1:0);
 assert.equal(await resend.isDisabled(),true);
 if(width===414){
   returning=true;
   await page.reload();
   await page.locator("#login-email").fill("applicant@example.invalid");
   await page.locator("#login-password").fill("Example-only-123");
   await page.locator("form").filter({has:page.locator("#login-email")}).locator("button[type=submit]").click();
   await resend.waitFor();
   assert.equal(resendCount,0);
   assert.equal(await page.locator("#login-password").inputValue(),"");
   await resend.click();
   await page.getByText(copy.studentIntake.mailUnconfirmed,{exact:true}).waitFor();
   assert.equal(resendCount,1);
   assert.equal(await resend.isDisabled(),true);
   await page.locator("#login-email").fill("other@example.invalid");
   assert.equal(await resend.count(),0);
   assert.equal(submitted,1);
 }
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
 assert.deepEqual(errors,[]);assert.equal(requests.filter(r=>r.selectedProgramId===102).length,2);console.log(JSON.stringify({locale,width,mandatoryNationality:true,academicReviewPreview:true,comparableAndSeparateFees:true,errorPreservesPreview:true,mockedRegistration:true,submissionCount:submitted,errors}));await page.close();
}}catch(error){for(const context of browser.contexts())for(const page of context.pages()){await page.screenshot({path:"/tmp/program-eligibility-browser/failure.png",fullPage:true});console.error("OVERFLOW",await page.evaluate(()=>Array.from(document.querySelectorAll("body *")).filter(node=>{const r=node.getBoundingClientRect();return r.right>innerWidth+1||r.left< -1;}).slice(0,12).map(node=>({tag:node.tagName,text:node.textContent?.slice(0,100),width:node.getBoundingClientRect().width,right:node.getBoundingClientRect().right,classes:node.className}))));}throw error;}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
