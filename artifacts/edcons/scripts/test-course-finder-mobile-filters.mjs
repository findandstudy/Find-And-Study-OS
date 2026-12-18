// Built UI acceptance; synthetic responses only, no external traffic or writes.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const {chromium}=createRequire(new URL('../../api-server/package.json',import.meta.url))('playwright-core');
const {build}=createRequire(new URL('../../api-server/package.json',import.meta.url))('esbuild');
const root=fileURLToPath(new URL('../dist/public/',import.meta.url));
const longLabels = process.argv.includes('--long-labels');
if (!longLabels) await build({stdin:{contents:`import {useState} from 'react';import {createRoot} from 'react-dom/client';import * as Dialog from '@radix-ui/react-dialog';import {MultiSelectFilter} from './src/components/ui/multi-select-filter';function Fixture(){const [values,setValues]=useState([]),[small,setSmall]=useState([]);return <Dialog.Root defaultOpen><Dialog.Portal><Dialog.Overlay style={{position:'fixed',inset:0}}/><Dialog.Content style={{position:'fixed',top:'50%',left:'50%',transform:'translate(-50%,-50%)',width:'85%',maxWidth:400,padding:16,background:'white'}}><Dialog.Title>Filter dialog regression</Dialog.Title><Dialog.Description>TEST only</Dialog.Description><MultiSelectFilter values={values} onChange={setValues} options={Array.from({length:16},(_,n)=>({value:String(n),label:'Mark '+n}))} placeholder="Large catalog"/><MultiSelectFilter values={small} onChange={setSmall} options={[{value:'one',label:'One'},{value:'two',label:'Two'}]} placeholder="Small catalog"/></Dialog.Content></Dialog.Portal></Dialog.Root>}createRoot(document.getElementById('fixture')).render(<Fixture/>);`,resolveDir:fileURLToPath(new URL('../',import.meta.url)),loader:'tsx'},bundle:true,jsx:'automatic',outfile:'/tmp/mobile-filter-fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
const fixtureStyles=[...(await readFile(path.join(root,'index.html'),'utf8')).matchAll(/<link[^>]*href="([^"]+\.css)"/g)].map(m=>`<link rel="stylesheet" href="${m[1]}">`).join('');
const server=createServer(async(req,res)=>{try{const url=new URL(req.url,'http://local'),pathname=url.pathname;
 if(pathname==='/filter-fixture'){res.setHeader('Content-Type','text/html');res.end(`<html dir="${url.searchParams.has('rtl')?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1">${fixtureStyles}</head><body><div id="fixture"></div><script src="/filter-fixture.js"></script></body></html>`);return;}
 if(pathname==='/filter-fixture.js'){res.setHeader('Content-Type','text/javascript');res.end(await readFile('/tmp/mobile-filter-fixture.js'));return;}
 const target=path.resolve(root,path.extname(pathname)?pathname.slice(1):'index.html');assert.ok(target.startsWith(root));res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'})[path.extname(target)]||'text/html');res.end(await readFile(target));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || '/usr/bin/chromium'});
if (!longLabels) await mkdir('/tmp/mobile-filters',{recursive:true});
const keys=['country','city','universityType','universityId','level','language','field'];
const facetKeys=['countries','cities','universityTypes','universities','degrees','languages','fields'];
const labels=['Türkiye','İstanbul','Type','University','Level','Français','Field'];
const searchLabels=['Turkiye','Istanbul','Type','University','Level','Francais','Field'];
const longSuffix = 'InternationalSchoolOfAppliedSciencesAndAdvancedProfessionalStudiesOfTheFictionalFederation'.repeat(2);
const fixtures = labels.map(label => Array.from({ length: 12 }, (_, n) => `${label} ${n} ${longLabels ? longSuffix : 'long catalog label'}`));
const facets=Object.fromEntries(facetKeys.map((key,i)=>[key,fixtures[i].map((label,n)=>key==='universities'?{id:201+n,name:label}:label)]));
facets.feeRange={min:0,max:50000};
const program={id:101,name:'TEST Mobile Engineering',universityId:201,universityName:facets.universities[0].name,country:facets.countries[0],city:facets.cities[0],degree:facets.degrees[0],language:facets.languages[0],field:facets.fields[0],duration:'4 Years',tuitionFee:10000,currency:'USD',feeType:'Per Year',universityType:facets.universityTypes[0],universityStatus:'open',tuition:{status:'unverified',amount:null,currency:null}};
const countries=[{code:'PK',name:longLabels ? `Pakistan ${longSuffix}` : 'Pakistan'},{code:'TR',name:'Türkiye'}];
const generalProgram = { ...program, id: 102, name: 'TEST General Catalogue' };
let phase='start';
async function inViewport(locator,width,height,detail){await locator.evaluate(e=>new Promise(resolve=>{let frames=0;const check=()=>{const r=e.getBoundingClientRect();if((r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1)||++frames>=60)resolve();else requestAnimationFrame(check);};check();}));const box=await locator.boundingBox();assert.ok(box&&box.x>=-1&&box.y>=-1&&box.x+box.width<=width+1&&box.y+box.height<=height+1,`${detail}: ${JSON.stringify(box)} vs ${width}x${height}`);}
async function assertReadable(locator, expected) {
 const layout = await locator.evaluate(element => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return {text: element.textContent.trim(), width: element.clientWidth, contentWidth: element.scrollWidth, lines: range.getClientRects().length};
 });
 assert.equal(layout.text, expected);
 assert.ok(layout.contentWidth <= layout.width + 1 && layout.lines > 1, `Label must wrap without clipping: ${JSON.stringify(layout)}`);
}
async function responseAfter(page,action,key,value){
 // Clearing can reuse the already validated TanStack Query cache in panel views.
 if(value===null){await action();await page.waitForTimeout(600);return;}
 const response=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/course-finder'&&u.searchParams.get(key)===value;});await action();await response;
}
try{
 const viewports = longLabels ? [null, 'staff'].flatMap(role => [[role,'en',1440,900],[role,'en',375,812]])
  : [[null,'en',320,740],[null,'tr',390,844],[null,'ar',667,375],['student','tr',320,740],['agent','ar',390,844],['staff','en',320,740],['super_admin','en',667,375]];
 for(const [role,locale,width,height] of (process.env.MOBILE_FILTERS_DIALOG_ONLY?[]:viewports).filter(([role])=>(!process.argv.includes('--public-only')||!role)&&(!process.argv.includes('--panel-only')||!!role))){
  phase=`${role||'public'}-${locale}-${width}`;
  const mobile = !longLabels || width < 480;
  const page=await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile});page.setDefaultTimeout(12000);
  const errors=[],writes=[];page.on('pageerror',e=>errors.push(e.message));
  const checkSearchRetry = !role && locale === 'en';
  let failNextProgramSearch = checkSearchRetry;
  await page.addInitScript(lang=>localStorage.setItem('edcons_lang',lang),locale);
  await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==base)return route.abort();if(!u.pathname.startsWith('/api/'))return route.continue();let body=[],status=200;
   if(u.pathname==='/api/auth/me'){body=role?{id:987654,role,firstName:'TEST',lastName:'MOBILE',email:'mobile-filter@findandstudy.com',language:locale,isActive:true,emailVerified:true,permissions:[]}: {error:'Unauthorized'};if(!role)status=401;}
   else if(u.pathname==='/api/course-finder/applicant-context')body={schemaVersion:1,authorizationEffect:'NONE',countries,nationalityCode:role==='student'?'PK':null,source:role==='student'?'student':'missing'};
   else if (u.pathname === '/api/course-finder' && failNextProgramSearch) {
    failNextProgramSearch = false;
    status = 503;
    body = { error: 'Synthetic catalogue error' };
   }
   else if (u.pathname === '/api/course-finder' || u.pathname === '/api/course-finder/filters') {
    assert.equal(req.method(), 'GET');
    assert.equal(u.searchParams.has('enrollmentFee'), false);
    if (!role) assert.equal(u.searchParams.get('scope'), 'public');
    const applicant = u.searchParams.get('applicationSearch') === '1';
    if (applicant) {
     assert.equal(u.searchParams.get('nationalityCode'), 'PK');
    } else {
     assert.notEqual(role, 'student');
     for (const key of ['applicationSearch', 'nationalityCode', 'studentId', 'leadId']) {
      assert.equal(u.searchParams.has(key), false);
     }
    }
    const data = applicant ? [program] : [generalProgram];
    body = u.pathname.endsWith('/filters') ? facets : { data, meta: { total: data.length, page: 1, limit: 24, totalPages: 1 } };
   }
   else if(u.pathname==='/api/students/me')body={id:999,userId:987654,nationality:'Pakistan'};
   else if(u.pathname==='/api/settings/available-years')body={years:[2026]};
   else if(u.pathname==='/api/notification-preferences')body={preferences:{popup:false}};
   else if(u.pathname.endsWith('/events'))return route.fulfill({contentType:'text/event-stream',body:': fixture\n\n'});
   else if(req.method()!=='GET'){if(['/api/activity/session/start','/api/activity/event','/api/activity/page-visit','/api/activity/heartbeat'].includes(u.pathname))body={id:1,sessionId:1};else{writes.push(u.pathname);status=405;}}
   await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.goto(base+(role?`/${role==='super_admin'?'staff':role}/course-finder`:`/${locale}/programs`));
  const nationality=page.locator('[data-applicant-nationality] button[role=combobox]');await nationality.waitFor();
  const resultSummary = page.locator('.programs-results-summary');

  if(role&&width<480)assert.ok(await nationality.locator('span').first().evaluate(e=>e.scrollWidth<=e.clientWidth+1),'phone nationality label must be readable without truncation');

  if (checkSearchRetry) {
   const results = page.locator('.programs-directory-results');
   await results.getByRole('alert').waitFor();
   assert.equal(await resultSummary.count(), 0, 'a failed search has no result count');
   await results.getByRole('button', { name: 'Retry', exact: true }).click();
  }
  if (role !== 'student') {
   await page.getByText(generalProgram.name, { exact: true }).first().waitFor();
   if (!role) await resultSummary.waitFor();
   const frames = await nationality.locator('..').locator('..').locator('button.select-frame').evaluateAll(controls =>
    controls.map(control => {
     const css = getComputedStyle(control);
     return [css.borderColor, css.borderWidth, css.borderRadius, css.boxShadow, css.height];
    })
   );
   assert.equal(frames.length, 8, 'nationality and the seven catalogue filters');
   for (const frame of frames) assert.deepEqual(frame, frames[3], 'matches the university type frame');
   await nationality.click();
   const search = page.locator('[data-nationality-menu] input');
   await search.fill('Paki');
   if (longLabels) await assertReadable(page.locator('[data-nationality-menu] [data-value="PK"] span').last(), countries[0].name);
   await search.press('Enter');
  }
  await page.getByText(program.name,{exact:true}).first().waitFor();
  await page.getByText(generalProgram.name, { exact: true }).first().waitFor({ state: 'hidden' });
  if (!role) await resultSummary.waitFor();
  const grid=page.locator('[data-applicant-nationality]').locator('..');
  if (longLabels) {
   await assertReadable(nationality.locator('span').first(), countries[0].name);
   for (const [i, key] of keys.entries()) {
    phase = `long-labels-${width}:${key}`;
    const trigger = grid.locator(':scope > div').nth(i+1).locator('button').first();
    await trigger.click();
    const menu = page.locator('[data-multi-select-menu]');
    const search = menu.locator('input');
    await inViewport(menu,width,height,phase);
    for (const n of [0, 1]) {
     await search.fill(`${searchLabels[i]} ${n}`);
     const option = menu.getByRole('button', { name: fixtures[i][n], exact: true });
     await assertReadable(option.locator('span').last(), fixtures[i][n]);
     const currentValues = key === 'universityId' ? ['201','202'] : fixtures[i].slice(0,2);
     await responseAfter(page, () => option.click(), key, currentValues.slice(0,n+1).join(','));
     await assertReadable(trigger.locator('span > span').first(), fixtures[i].slice(0,n+1).join(', '));
    }
    await menu.getByRole('button').last().click();
    assert.equal(await menu.count(),0);
   }
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   assert.deepEqual(errors,[]);
   assert.deepEqual(writes,[]);
   console.log(JSON.stringify({surface:role||'public',width,height,longLabels:8,multipleSelections:7,errors:0,writes:0}));
   await page.close();
   continue;
  }
  // Seven ordinary filters follow the nationality field.
  for(let i=0;i<keys.length;i++){
   phase=`${role||'public'}-${width}:${keys[i]}`;
   const trigger=grid.locator(':scope > div').nth(i+1).locator('button').first();
   if(role&&width<480)assert.ok(await trigger.locator('span').first().evaluate(e=>e.scrollWidth<=e.clientWidth+1),'phone filter placeholder must be readable: '+keys[i]);
   await page.mouse.move(0,0);const closedBackground=await trigger.evaluate(e=>getComputedStyle(e).backgroundColor);
   await trigger.click();const menu=page.locator('div[style*="position: fixed"][style*="z-index: 9999"]');await menu.waitFor();
   await page.mouse.move(0,0);await trigger.evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
   assert.equal(await trigger.evaluate(e=>getComputedStyle(e).backgroundColor),closedBackground,'opening a filter does not create solid selected color');
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('div[style*="z-index: 9999"]')).every(e=>e.getAnimations().every(a=>a.playState==='finished')));
   await inViewport(menu,width,height,phase+' open');
   const search=menu.locator('input');assert.equal(await search.count(),1,'large catalog has search');
   assert.equal(await search.evaluate(e=>getComputedStyle(e).outlineStyle),'none','search has one thin focus ring');
   await search.fill('zzzz-none');assert.equal(await menu.locator('button').count(),0,'empty search has no choices');
   await search.fill(`${searchLabels[i]} 0`);assert.equal(await menu.locator('button').count(),1,'diacritic-insensitive catalog search');
   const value=i===3?'201':facets[facetKeys[i]][0];
   await responseAfter(page,()=>menu.locator('button').first().click(),keys[i],value);
   assert.ok(await trigger.innerText());
   await search.press('Escape');assert.equal(await menu.count(),0,'Escape closes ordinary filter');
   await trigger.click();await menu.waitFor();await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-multi-select-menu]')).every(e=>e.getAnimations().every(a=>a.playState==='finished')));await inViewport(menu,width,height,phase+' selected');
   if(i===0){await page.setViewportSize({width,height:300});await inViewport(menu,width,300,phase+' keyboard-sized viewport');await page.setViewportSize({width,height});await inViewport(menu,width,height,phase+' restored viewport');}
   assert.equal(await menu.locator('button').filter({has:page.locator('svg')}).count()>=1,true,'selected item has a check');
   // Last menu button clears its selections; fresh search is blank on reopen.
   await responseAfter(page,()=>menu.locator('button').last().click(),keys[i],null);
   assert.equal(await menu.count(),0);await inViewport(trigger,width,height,phase+' closed');
  }
  const numbers=grid.locator('input[type=number]');assert.equal(await numbers.count(),2);
  if(role&&width<480)for(const number of await numbers.all())assert.ok((await number.boundingBox()).width>=80,'phone tuition bounds retain readable input width');
  await responseAfter(page,()=>numbers.nth(0).fill('100'), 'feeMin','100');await responseAfter(page,()=>numbers.nth(1).fill('20000'),'feeMax','20000');
  if (!role) {
   phase = `public-${locale}:tuition-summary`;
   const clear = grid.locator(':scope > div:last-child > button');
   const count = grid.locator(':scope > div:last-child p');
   await count.waitFor();
   await resultSummary.waitFor();
   assert.equal(await count.innerText(), await resultSummary.locator('p').innerText());
   for (const w of [width, 768, 1356]) {
    await page.setViewportSize({width: w, height});
    const [fee, label, action] = await Promise.all([numbers.first(), count, clear].map(item => item.boundingBox()));
    assert.ok(fee && label && action);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (w >= 1024 || (w === 768 && locale === 'en')) {
     const middle = box => box.y + box.height / 2;
     assert.ok([label, action].every(box => Math.abs(middle(box) - middle(fee)) <= 2), 'summary aligns with the fee inputs');
    }
   }
   await page.setViewportSize({width, height});
   await clear.click();
   await clear.waitFor({state:'hidden'});
   assert.deepEqual(await numbers.evaluateAll(inputs => inputs.map(input => input.value)), ['', '']);
   await resultSummary.waitFor();
  } else {
   await responseAfter(page,()=>numbers.nth(0).fill(''),'feeMin',null);await responseAfter(page,()=>numbers.nth(1).fill(''),'feeMax',null);
  }
  const mainSearch=role?page.locator('input').first():page.locator('.public-program-filters > div').first().locator('input');
  await responseAfter(page,()=>mainSearch.fill('Engineering'),'search','Engineering');await responseAfter(page,()=>mainSearch.fill(''),'search',null);
  if(role!=='student'){
   await nationality.click();await page.locator('[data-nationality-menu] [data-value="__clear_nationality__"]').click();
   await page.waitForFunction(()=>!document.body.textContent.includes('TEST Mobile Engineering'));
   await page.locator('[data-nationality-menu]').waitFor({state:'hidden'});
   await page.getByText(generalProgram.name, { exact: true }).first().waitFor();
   if (!role) await resultSummary.waitFor();
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  await page.screenshot({path:`/tmp/mobile-filters/${role||'public'}-${locale}-${width}.png`,fullPage:true});
  if (!role && ['ar', 'tr'].includes(locale)) {
   await page.goto(base + `/${locale}/countries`);
   const searchLabel = locale === 'ar' ? 'البحث عن الدول' : 'Ülke ara';
   const studyLabel = locale === 'ar' ? 'خيارات الدراسة' : 'Eğitim seçenekleri';
   const directory = page.locator('.country-directory-filters');
   await directory.getByRole('searchbox', { name: searchLabel }).waitFor();
   await directory.getByRole('combobox', { name: studyLabel }).selectOption('programs');
   assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
   assert.deepEqual(errors, []);
  }
  console.log(JSON.stringify({surface:role||'public',locale,width,height,filters:7,feeBounds:true,programSearch:true,errors:0,writes:0}));await page.close();
 }
 for(const [mode,locale,width,height,scoped] of (longLabels||process.env.MOBILE_FILTERS_DIALOG_ONLY||process.argv.includes('--public-only')||process.argv.includes('--panel-only')?[]:[['course_finder','en',320,740,false],['course_finder','en',667,375,false],['combined','ar',390,844,false],['course_finder','en',320,740,true]])){
  phase=`embed-${mode}-${locale}-${width}-${scoped}`;
  let pkRequested=false;
const html=await readFile(`/tmp/nationality-search-widget-${mode}${locale==='ar'?'-ar':''}.html`,'utf8');
  const page=await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:true});page.setDefaultTimeout(12000);const errors=[],writes=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.origin===base&&u.pathname==='/widget-fixture')return route.fulfill({contentType:'text/html',body:html});if(req.method()!=='GET'){writes.push(req.method());return route.abort();}let body;
   if(u.pathname.endsWith('/config'))body={mode,presetFilters:scoped?{country:facets.countries[0]}:{},lockedFilters:scoped?['language']:[],hiddenFilters:scoped?['field']:[]};
   else if(u.pathname.endsWith('/applicant-context'))body={schemaVersion:1,countries,nationalityCode:null,source:'missing'};
   else if(u.pathname.endsWith('/programs')||u.pathname.endsWith('/filters')){if(pkRequested||u.searchParams.has('nationalityCode'))assert.equal(u.searchParams.get('nationalityCode'),'PK');
if(u.pathname.endsWith('/programs')&&u.searchParams.get('nationalityCode')==='PK')pkRequested=true;
assert.equal(u.searchParams.get('t'),'TEST_ONLY');assert.equal(u.searchParams.has('enrollmentFee'),false);body=u.pathname.endsWith('/filters')?facets:{data:[program],meta:{total:1,page:1,totalPages:1}};}
   else return route.abort();await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.goto(base+'/widget-fixture?t=TEST_ONLY');await page.locator('#ew-f-nationality').click();await page.locator('#ew-nationality-search').fill('PK');const selectedList=page.waitForResponse(r=>{const url=new URL(r.url());return url.pathname.endsWith('/programs')&&url.searchParams.get('nationalityCode')==='PK'&&r.ok()});
await page.locator('#ew-nationality-search').press('Enter');await selectedList;assert.equal(pkRequested,true);await page.locator('.ew-card').first().waitFor();
  const available=['country','universityType','universityId','level','language','field'];
  for(const key of available){phase=`embed-${width}:${key}`;const select=page.locator('#ew-f-'+key);
   if(scoped&&['country','field'].includes(key)){assert.equal(await select.count(),0);continue;}
   if(scoped&&key==='language'){assert.equal(await select.isDisabled(),true);continue;}
   await select.scrollIntoViewIfNeeded();await inViewport(select,width,height,phase);assert.equal(await select.locator('option').count(),13);
   const selected=await select.locator('option').nth(1).getAttribute('value');
   const wait=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname.endsWith('/programs')&&u.searchParams.get(key)===selected;});await select.selectOption(selected);await wait;await page.locator('.ew-card').first().waitFor();assert.equal(await select.inputValue(),selected);
   const clear=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname.endsWith('/programs')&&!u.searchParams.has(key);});await select.selectOption('');await clear;await page.locator('.ew-card').first().waitFor();assert.equal(await select.inputValue(),'');
  }
  const search=page.locator('#ew-search');const response=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname.endsWith('/programs')&&u.searchParams.get('search')==='Engineering';});await search.fill('Engineering');await response;await page.locator('.ew-card').first().waitFor();assert.equal(await search.inputValue(),'Engineering');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  await page.screenshot({path:`/tmp/mobile-filters/embed-${mode}-${locale}-${width}-${scoped}.png`,fullPage:true});console.log(JSON.stringify({surface:'embed',mode,locale,width,height,scoped,filters:6,programSearch:true,errors:0,writes:0}));await page.close();
 }
 for(const [width,height,rtl] of (longLabels||process.argv.includes('--public-only')||process.argv.includes('--panel-only')?[]:[[320,740,false],[667,375,true]])){
  phase=`dialog-${width}-${rtl}`;const page=await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:true});page.setDefaultTimeout(12000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.goto(base+'/filter-fixture'+(rtl?'?rtl':''));const dialog=page.getByRole('dialog'),large=dialog.getByRole('button',{name:'Large catalog',exact:true});await large.click();const menu=page.locator('[data-multi-select-menu]');await menu.waitFor();await inViewport(menu,width,height,phase);
  await menu.locator('input').fill('Mark 0');await menu.getByRole('button',{name:'Mark 0',exact:true}).click();await menu.locator('input').press('Escape');assert.equal(await menu.count(),0);assert.equal(await dialog.isVisible(),true,'Escape closes the filter without closing its modal');
  const selected=dialog.getByRole('button',{name:'Mark 0'});await selected.click();await menu.waitFor();await page.setViewportSize({width,height:260});await inViewport(menu,width,260,phase+' keyboard');await page.setViewportSize({width,height});await menu.getByRole('button',{name:'Clear all',exact:true}).click();assert.equal(await menu.count(),0);
  await dialog.getByRole('button',{name:'Small catalog',exact:true}).click();await menu.waitFor();assert.equal(await menu.locator('input').count(),0);await menu.getByRole('button',{name:'One',exact:true}).click();assert.equal(await dialog.locator('button[aria-expanded]').filter({hasText:'One'}).count(),1);await menu.getByRole('button',{name:'Clear all',exact:true}).click();assert.deepEqual(errors,[]);
  await page.screenshot({path:`/tmp/mobile-filters/dialog-${width}-${rtl}.png`});console.log(JSON.stringify({surface:'dialog-regression',width,height,rtl,smallCatalog:true,transformedHost:true,keyboardResize:true,errors:0,writes:0}));await page.close();
 }
}catch(error){console.error(JSON.stringify({phase,error:error.message}));process.exitCode=1;}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
