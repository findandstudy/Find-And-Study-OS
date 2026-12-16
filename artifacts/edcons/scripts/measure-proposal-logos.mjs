// PDF test fixture is mounted only inside the offline staging browser.
import {createRequire} from "node:module";
import {readFile,writeFile} from "node:fs/promises";
import {resolve,sep,extname} from "node:path";
import assert from "node:assert/strict";
import {getDocument,OPS} from "pdfjs-dist/legacy/build/pdf.mjs";
const {chromium}=createRequire(new URL("../../api-server/package.json",import.meta.url))("playwright-core");
const programs=JSON.parse(await readFile("/inputs/three.json","utf8"));
const brand=await readFile("/inputs/brand");
assert.equal(programs.length,3);
const uni=Buffer.from(programs[0].universityLogoUrl.split(",")[1],"base64");
const root=resolve("dist/public"),base="http://127.0.0.1:4182";
const browser=await chromium.launch({executablePath:"/usr/bin/chromium"});
try{
const page=await browser.newPage({viewport:{width:1550,height:980},serviceWorkers:"block"});
page.setDefaultTimeout(15000);
let fetches=0;
await page.route("**/*",async route=>{
 const url=new URL(route.request().url()), p=url.pathname;
 if(url.origin!==base)return route.abort();
 if(!p.startsWith("/api/")){
  const file=resolve(root,extname(p)?p.slice(1):"index.html");
  if(!file.startsWith(root+sep))return route.abort();
  return route.fulfill({path:file}).catch(()=>route.abort());
 }
 if(p.endsWith("/events"))return route.fulfill({contentType:"text/event-stream",body:""});
 if(p.includes("branding/logo"))return route.fulfill({contentType:"image/png",body:brand});
 if(p==="/api/universities/7/logo"){fetches++;return route.fulfill({contentType:"image/svg+xml",body:uni})}
 let json=[];
 if(p.includes("notification-preferences"))json={preferences:{popup:false}};
 if(route.request().method()!=="GET")json={id:1,sessionId:1};
 if(p==="/api/auth/me")json={id:97123,role:"super_admin",firstName:"Test",lastName:"Admin",email:"proposal@example.invalid",isActive:true,emailVerified:true,permissions:[],language:"en"};
 if(p==="/api/settings/client")json={companyName:"Find & Study"};
 if(p==="/api/settings/available-years")json={years:[2026]};
 if(p.endsWith("/applicant-context"))json={source:"missing",countries:[],nationalityCode:null};
 if(p.endsWith("/filters"))json={countries:[],cities:[],universityTypes:[],universities:[],degrees:[],languages:[],fields:[],feeRange:{min:0,max:100000}};
 if(p==="/api/course-finder")json={meta:{total:3,page:1,totalPages:1,limit:24},data:programs.map(pr=>({...pr,universityLogoUrl:"/api/universities/7/logo"}))};
 return route.fulfill({json});
});
await page.addInitScript(()=>{localStorage.setItem("edcons_lang","en");localStorage.setItem("course-finder-view-mode","grid")});
await page.goto(base+"/staff/course-finder");
const choices=page.getByRole("checkbox",{name:/Select row/});
await choices.first().waitFor();assert.equal(await choices.count(),3);
for(const c of await choices.all())await c.click();
const dl=page.getByRole("button",{name:/Download proposal/i});
const timings=[];let bytes;
for(let i=0;i<10;i++){
 const t=performance.now();fetches=0;
 const [d]=await Promise.all([page.waitForEvent("download"),dl.click()]);
 bytes=await readFile(await d.path());timings.push(Math.round(performance.now()-t));
 assert.equal(fetches,1);
}
// Use the actual admin export and parse the workbook rather than just checking a download event.
const [workbook]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:/Excel/i}).click()]);
const XLSX=createRequire(import.meta.url)("xlsx");
const sheetFile=XLSX.read(await readFile(await workbook.path()),{type:"buffer"});
const exported=XLSX.utils.sheet_to_json(sheetFile.Sheets.Programs);
assert.equal(exported.length,3);
for(const program of programs){
 const match=exported.find(r=>r["Program Name"]===program.name&&r.University===program.universityName);
 assert.ok(match);
 assert.equal(String(match["Tuition Fee"]??""),String(program.tuitionFee??""));
 assert.equal(match.Language??"",program.language??"");
}
console.log("EXCEL_OK",exported.length);
const loading=getDocument({data:new Uint8Array(bytes),useSystemFonts:true,isEvalSupported:false});
const pdf=await loading.promise;
const sheet=await pdf.getPage(1),ops=await sheet.getOperatorList();
const logos=ops.fnArray.flatMap((fn,i)=>fn===OPS.paintImageXObject?[ops.argsArray[i]]:[]);
const forms=ops.fnArray.filter(fn=>fn===OPS.paintFormXObjectBegin).length;
const text=(await sheet.getTextContent()).items.map(x=>x.str).join(" ");
assert.match(text,/Altinbas/i);
console.log("PDF_RESULTS",JSON.stringify({bytes:bytes.length,pages:pdf.numPages,timings,logos,forms}));
await writeFile("/outputs/test.pdf",bytes);
const {createCanvas}=createRequire(import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs"))("@napi-rs/canvas");
for(const dpi of [96,192,300,384]){
 const viewport=sheet.getViewport({scale:dpi/72});
 const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height)),ctx=canvas.getContext("2d");
 await sheet.render({canvasContext:ctx,viewport}).promise;
 await writeFile("/outputs/page"+dpi+".png",canvas.toBuffer("image/png"));
 const colors=[];
 for(const [x,y,w,h] of [[14,10.5,14,14],[26.2,119,13.4,12],[26.2,138,13.4,12],[26.2,157,13.4,12]]){
  const [l,t,a,b]=[x,y,w,h].map(v=>Math.round(v*dpi/25.4));const px=ctx.getImageData(l,t,a,b).data;let red=0,blue=0;
  for(let n=0;n<px.length;n+=4){if(px[n]-px[n+1]>80)red++;if(px[n+2]-px[n]>50)blue++}
  colors.push([red,blue]);
 }
 console.log("PRINT",dpi,colors);
 if(forms){assert.equal(forms,3);assert.equal(logos.length,1);assert.ok(colors.every(([r,b])=>r>0&&b>0));}
}
await loading.destroy();
}finally{await browser.close()}
