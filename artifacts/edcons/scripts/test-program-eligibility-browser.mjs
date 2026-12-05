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
const selected={id:101,name:"TEST Computer Engineering",universityName:"TEST University",country:"Türkiye",countryCode:"TR",academicStatus:"not_met",status:"review_required",reasons:[{code:"grade_not_met",outcome:"fail"}]};
const alternative={...selected,id:102,universityName:"TEST Alternative",academicStatus:"met",status:"compatible",city:"Istanbul",fee:10100,currency:"USD",feeType:"Per Year",reasons:[]};
try{for(const locale of ["en","tr"])for(const width of [1440,390]){
 const page=await browser.newPage({viewport:{width,height:950}}),errors=[],requests=[];
 page.setDefaultTimeout(12000);page.on("pageerror",error=>errors.push(error.message));await page.addInitScript(lang=>localStorage.setItem("edcons_lang",lang),locale);
 let failNext=false;
 await page.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin!==base){await route.abort();return;}if(!url.pathname.startsWith("/api/")){await route.continue();return;}
 let body={},status=200;
 if(url.pathname==="/api/auth/me"){status=401;body={error:"Unauthorized"};}
 else if(url.pathname==="/api/public/countries")body={data:[{code:"TR",name:"Türkiye"}]};
 else if(url.pathname==="/api/catalog-options")body={grouped:{grading_systems:[],exams:[]}};
 else if(url.pathname==="/api/public/student-registration/matches"){
  const input=route.request().postDataJSON();requests.push(input);assert.equal(input.nationalityCode,"TR");
  if(failNext){failNext=false;status=503;body={error:"INTERNAL_DATABASE_SECRET_MUST_NOT_APPEAR"};}
  else {const current=input.selectedProgramId===102?alternative:selected;body={programs:[selected,alternative],destinations:[{code:"TR",name:"Türkiye",compatible:1,reviewRequired:1}],meta:{compatible:1,reviewRequired:1,excluded:0,truncated:true,alternativeSearchLimited:false},preview:input.selectedProgramId?{hash:"a".repeat(64),body:{selected:current,assessment:{academicStatus:current.academicStatus,decision:current.status,reasons:current.reasons},alternatives:current.id===101?[{program:alternative,location:"same_city",priceComparison:"comparable"},{program:{...alternative,id:103,currency:"EUR",feeType:"Per Semester"},location:"same_city",priceComparison:"separate"}]:[],authorizationEffect:"NONE"}}:null};}
 }
 else if(route.request().method()!=="GET")throw new Error(`Unexpected write ${url.pathname}`);
 await route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
 });
 await page.goto(`${base}/${locale}/login`);
 const copy=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url),"utf8"));
 await page.getByRole("button",{name:copy.login.studentRegistration,exact:true}).click();
 const find=page.getByRole("button",{name:locale==="tr"?"Uygun seçenekleri bul":"Find matching options",exact:true});assert.equal(await find.isDisabled(),true);
 const combos=page.getByRole("combobox");await combos.nth(0).click();await page.getByRole("option",{name:"Türkiye",exact:true}).click();
 await combos.nth(1).click();await page.getByRole("option").first().click();await combos.nth(2).click();await page.getByRole("option").first().click();
 await find.click();
 await page.getByText(locale==="tr"?"Kontrol edilen katalog sınırlıdır; sonuçlar bütün seçenekleri kapsamaz.":"The checked catalogue is limited; these results are not exhaustive.",{exact:true}).waitFor();
 const choose=locale==="tr"?"Seç":"Choose";
 await page.getByRole("button",{name:choose,exact:true}).first().click();
 const preview=page.getByRole("region",{name:locale==="tr"?"Seçim önizlemesi":"Selection preview",exact:true});await preview.waitFor();
 await preview.getByText(locale==="tr"?"Bilinen koşulları karşılayan alternatifler":"Alternatives matching known requirements",{exact:true}).waitFor();
 await preview.getByText(locale==="tr"?"Notun gerekli asgari puanın altında.":"Your grade is below the required minimum.",{exact:true}).waitFor();
 assert((await preview.innerText()).includes(locale==="tr"?"akademik koşulları karşılamıyor":"does not meet these academic requirements"));
 await preview.getByText(locale==="tr"?"Ücreti ayrı gösterilir; fiyat sırasına katılmaz":"Fee shown separately; not price-ranked",{exact:false}).waitFor();
 const previous=await preview.innerText();failNext=true;await page.getByRole("button",{name:locale==="tr"?"Seçildi":"Selected",exact:true}).click();await page.getByRole("alert").waitFor();assert.equal((await page.locator("body").innerText()).includes("INTERNAL_DATABASE_SECRET"),false);assert.equal(await preview.innerText(),previous);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
 await page.screenshot({path:`/tmp/program-eligibility-browser/${locale}-${width}.png`,fullPage:true});
 await preview.getByRole("button",{name:choose,exact:true}).first().click();await preview.getByText(locale==="tr"?"Kontrol edilen katalogda doğrulanmış alternatif bulunamadı.":"No verified alternative was found",{exact:false}).waitFor();
 await page.getByRole("button",{name:locale==="tr"?"Hesap oluşturmaya devam et":"Continue to create account",exact:true}).click();
 await page.getByRole("heading",{name:copy.login.createAccount,exact:true}).waitFor(); // Account form only; never submit.
 assert.deepEqual(errors,[]);assert.equal(requests.filter(r=>r.selectedProgramId===101).length,2);console.log(JSON.stringify({locale,width,mandatoryNationality:true,academicReviewPreview:true,comparableAndSeparateFees:true,errorPreservesPreview:true,noApplicationOrAccountWrite:true,errors}));await page.close();
}}catch(error){for(const context of browser.contexts())for(const page of context.pages()){await page.screenshot({path:"/tmp/program-eligibility-browser/failure.png",fullPage:true});console.error("OVERFLOW",await page.evaluate(()=>Array.from(document.querySelectorAll("body *")).filter(node=>{const r=node.getBoundingClientRect();return r.right>innerWidth+1||r.left< -1;}).slice(0,12).map(node=>({tag:node.tagName,text:node.textContent?.slice(0,100),width:node.getBoundingClientRect().width,right:node.getBoundingClientRect().right,classes:node.className}))));}throw error;}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
