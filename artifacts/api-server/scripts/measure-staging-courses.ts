// Run only in the staging test network with an ephemeral catalogue and synthetic user.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { resolve, sep, extname } from "node:path";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
const { db, usersTable, pool } = await import("@workspace/db");
const { default: app } = await import("../src/app");
const { createSession } = await import("../src/lib/replitAuth");
const { invalidatePublicCatalogRenderCache } = await import("../src/lib/publicCatalogRenderReadModel");
const [u] = await db.insert(usersTable).values({email:"catalog-timing@example.invalid",firstName:"Catalog",lastName:"Tester",role:"super_admin",isActive:true,emailVerified:true}).returning();
const session = await createSession({access_token:"synthetic",user:{...u,replitId:"test-"+u.id,language:"en"}},u.id);
const server = app.listen(0,"127.0.0.1");
await once(server,"listening");
const base = "http://127.0.0.1:"+(server.address() as any).port;
const root = resolve("../edcons/dist/public");
const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const stats: Record<string,number[]>={};
const add=(k:string,v:number)=>{(stats[k]??=[]).push(Math.round(v))};
let queries: {sql:string,ms:number}[]=[];
const original=pool.query.bind(pool) as any;
(pool as any).query=(...args:any[])=>{
 const sql=String(args[0]?.text??args[0]), t=performance.now();
 const value=original(...args);
 if(value?.then) value.then(()=>{if (sql.includes('"programs"')) queries.push({sql,ms:performance.now()-t})},()=>{});
 return value;
};
const log=(name:string,data:unknown)=>console.log("CF_"+name,JSON.stringify(data));
const api=async (path:string)=>{
 const start=performance.now();
 const res=await fetch(base+path,{headers:{cookie:"sid="+session}});
 assert.equal(res.status,200,path+" status "+res.status);
 const body=Buffer.from(await res.arrayBuffer());
 return {ms:performance.now()-start,hit:res.headers.get("x-course-finder-list-cache")??res.headers.get("x-course-finder-filter-cache"),body};
};
const list="/api/course-finder?locale=en&page=1&limit=24", filter="/api/course-finder/filters";
async function cycle(i:number){
 const page=await browser.newPage({viewport:{width:1440,height:960},serviceWorkers:"block"});
 page.setDefaultTimeout(15000);
 const errors:string[]=[];
 page.on("pageerror",e=>errors.push(e.name));
 let hit="",calls=0,apiEnd=0;
 await page.addInitScript(()=>{localStorage.setItem("edcons_lang","en");localStorage.setItem("course-finder-view-mode","grid")});
 await page.route("**/*",async route=>{
  const url=new URL(route.request().url()), p=url.pathname;
  if(url.origin!==base) return route.abort();
  if(!p.startsWith("/api/")){
   const file=resolve(root,extname(p)?p.slice(1):"index.html");
   if(!file.startsWith(root+sep)) return route.abort();
   return route.fulfill({path:file}).catch(()=>route.abort());
  }
  if(p==="/api/course-finder"||p===filter||p==="/api/course-finder/applicant-context"){
   if(p==="/api/course-finder"&&url.searchParams.get("page")!=="1")return route.abort();
   const x=await api(p+url.search);
   if(p==="/api/course-finder"){calls++;hit=x.hit||"";add("list",x.ms);apiEnd=performance.now();if(!i)log("page",{count:JSON.parse(x.body.toString()).meta.total,bytes:x.body.length,path:url.search});}
   else add(p===filter?"filters":"context",x.ms);
   return route.fulfill({body:x.body,contentType:"application/json"});
  }
  if(p.endsWith("/events"))return route.fulfill({contentType:"text/event-stream",body:""});
  const json=p==="/api/auth/me"?{id:u.id,role:"super_admin",firstName:"Timing",lastName:"Tester",email:"catalog-timing@example.invalid",language:"en",isActive:true,emailVerified:true,permissions:[]}:p==="/api/settings/client"?{companyName:"Example"}:p.endsWith("available-years")?{years:[2026]}:p.includes("notification-preferences")?{preferences:{popup:false}}:p.includes("dashboard")?{}:[];
  if(p.includes("notification-preferences"))return route.fulfill({json:{preferences:{popup:false}}});
  if(route.request().method()!=="GET")return route.fulfill({json:{id:1,sessionId:1}});
  return route.fulfill({json});
 });
 invalidatePublicCatalogRenderCache();queries=[];
 const start=performance.now();
 await page.goto(base+"/staff/course-finder",{waitUntil:"domcontentloaded"});
 const painted=()=>page.evaluate(async()=>{const st=performance.now();while(!document.querySelector('input[aria-label^="Select row"],[role=checkbox][aria-label^="Select row"]')&&!Array.from(document.querySelectorAll('button')).some(b=>b.textContent?.includes('Apply Now'))){if(performance.now()-st>14000)throw Error('cards not shown');await new Promise(requestAnimationFrame)}await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)});
 await painted();
 const end=performance.now();add("cold",end-start);add("afterAPI",end-apiEnd);add("untilList",apiEnd-start-stats.list.at(-1)!);
 assert.equal(hit,"MISS");
 if(!i)log("queries",queries.map(q=>[q.sql.slice(0,60),Math.round(q.ms)]));
 for(const x of queries){if(/count\(\*\)/i.test(x.sql))add("totalSQL",x.ms);else if(x.sql.includes('"program_translations"'))add("pageSQL",x.ms);else add("otherSQL",x.ms)}
 const w=await api(list);assert.equal(w.hit,"HIT");add("warmAPI",w.ms);
 const go=async(href:string)=>{const a=page.locator('a[href="'+href+'"]').first();if(await a.count())await a.click();else await page.evaluate(h=>{history.pushState({},"",h);dispatchEvent(new PopStateEvent('popstate'))},href)};
 await go("/admin");await page.waitForFunction(()=>!Array.from(document.querySelectorAll("button")).some(b=>b.textContent?.includes("Apply Now")));
 const next=performance.now();await go("/staff/course-finder");await painted();add("return",performance.now()-next);assert.equal(calls,1);if(errors.length)log("errors",errors);
 await page.close(); if(i===0||i%5===4)log("loop",i+1);
}
let ok=false;
try{
 for(let i=0;i<20;i++)await cycle(i);
 const summary=Object.fromEntries(Object.entries(stats).map(([k,n])=>{const v=n.slice().sort((a,b)=>a-b);return [k,{n:n.length,first:n[0],p50:v[Math.ceil(n.length*.5)-1],p95:v[Math.ceil(n.length*.95)-1]}]}));
 log("TIMINGS",summary);
 const results=[];
 for(const q of ["","&sort=price_desc","&sort=price_asc","&search=Business","&universityType=Private","&field=Business&language=English","&country=Turkey","&feeMin=100&feeMax=11000","&level=Master","&page=3","&limit=500","&intake=Sep","&applicationSearch=1&nationalityCode=TR","&locale=tr","&locale=ar"]){
 const params=new URLSearchParams(list.split("?")[1]);for(const [k,v] of new URLSearchParams(q))params.set(k,v);
 const a=await api("/api/course-finder?"+params);
 results.push(createHash("sha256").update(a.body).digest("hex"));
 }
 const f=JSON.parse((await api(filter)).body.toString());f.universities.sort((a:any,b:any)=>a.id-b.id);
 results.push(createHash("sha256").update(JSON.stringify(f)).digest("hex"));
 log("digest",createHash("sha256").update(results.join()).digest("hex"));
 await writeFile("/outputs/metrics.json",JSON.stringify({stats,summary,results}));ok=true;
} catch(e:any){console.error("CF_FAILURE",e.message.slice(0,180),e.stack?.split("\n")[1]?.slice(0,145))}finally{await browser.close();server.close();process.exit(ok?0:1)}
