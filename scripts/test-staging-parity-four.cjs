const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const {test}=require('node:test');
const ts=require('../node_modules/.pnpm/typescript@5.9.3/node_modules/typescript');
const read=p=>fs.readFileSync(p,'utf8');
const compile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const stage={exports:{}};vm.runInNewContext('(function(exports,module){'+compile(read('artifacts/edcons/src/lib/stageReadiness.ts'))+'})')(stage.exports,stage);
const classify=stage.exports.classifyStageReadiness;
const input={missingRequestCount:0,respondedRequestCount:0,studentDocumentCount:0,studentPendingDocumentCount:0};
test('badges distinguish actual requests, uploaded responses and review without claiming approval',()=>{
 assert.equal(classify(input),'documents_required');
 assert.equal(classify({...input,studentDocumentCount:2}),'review_required');
 assert.equal(classify({...input,studentDocumentCount:2,studentPendingDocumentCount:1}),'pending_review');
 assert.equal(classify({...input,studentDocumentCount:2,missingRequestCount:2,respondedRequestCount:1}),'missing');
 assert.equal(classify({...input,studentDocumentCount:2,missingRequestCount:1,respondedRequestCount:1}),'pending_review');
});
test('legacy and corrupt counters preserve the authoritative stage label',()=>{
 for(const x of [{}, {...input,missingRequestCount:undefined},{...input,studentDocumentCount:-1},{...input,studentDocumentCount:NaN},{...input,respondedRequestCount:1},{...input,studentPendingDocumentCount:1}])assert.equal(classify(x),null);
});
function find(source,predicate){const ast=ts.createSourceFile('source.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;function visit(n){if(!found&&predicate(n,ast))found=n.getText(ast);ts.forEachChild(n,visit);}visit(ast);assert.ok(found,'expected production branch');return found;}
for(const mode of ['auto','manual'])for(const kind of ['profile','identity','document','mixed'])test(`${mode} preflight: ${kind} denies enqueue and only file gaps park`,async()=>{
 const file='artifacts/api-server/src/lib/'+(mode==='auto'?'portalAutoTrigger.ts':'portalManualEnqueue.ts');
 const block=find(read(file),(n,a)=>ts.isIfStatement(n)&&n.expression.getText(a).replace(/\s/g,'')==='preflight.supported&&!preflight.ready');
 let parks=0;const skipped=[];const preflight={supported:true,ready:false,missingFields:kind==='profile'||kind==='mixed'?['visaSupport']:[],missingDocuments:kind==='document'||kind==='mixed'?['passport']:[],incompatibleFields:kind==='identity'?[{field:'passportNumber',reason:'invalid'}]:[],autoFilledFields:[]};
 const result=await vm.runInNewContext('(async()=>{'+(mode==='manual'?'for(const appId of [42]){'+block+'}':block)+'})()', {preflight,applicationId:42,portalUni:{adapterKey:'altinbas'},console:{warn(){}},parkApplicationInMissingDocsStage:async()=>{parks++},skipped,getDocLabel:x=>x},{timeout:1000});
 assert.equal(parks,kind==='document'||kind==='mixed'?1:0);
 if(mode==='auto')assert.equal(result.reason,'preflight_not_ready');else assert.equal(skipped[0].reason,'PREFLIGHT_NOT_READY');
});
for(const role of ['super_admin','admin','manager','staff','agent','student',undefined])test(`global settings write handler: ${role}`,async()=>{
 const src=read('artifacts/edcons/src/pages/staff/Settings.tsx');const fn=find(src,n=>ts.isFunctionDeclaration(n)&&n.name?.text==='saveSection');let writes=0;
 await vm.runInNewContext('(async()=>{'+compile(fn)+'; await saveSection("company",{companyName:"fixture"});})()', {user:{role},setSectionSaving(){},customFetch:async()=>{writes++;return{}},setSettings(){},refreshSettings:async()=>{},toast(){},translateUi:(_l,s)=>s,uiLanguage:'en'});
 assert.equal(writes,role==='super_admin'?1:0);
});
test('read-only wrapper covers only global PATCH sections, personal and separately authorized modules remain available',()=>{
 const src=read('artifacts/edcons/src/pages/staff/Settings.tsx');
 for(const fn of ['BrandingTab','CompanyTab','SeoTab','EmailBrandingTab','DocumentsTab','AdvancedTab'])assert.ok(src.includes('globalSettingsView('+fn+'())'));
 assert.match(src,/<fieldset disabled=\{!isSuperAdmin\}/);assert.match(src,/key=\{fmt\}\s+disabled=\{!isSuperAdmin\}/);
 for(const fn of ['IntegrationsTab','ProfileTab','LanguageTab'])assert.ok(!src.includes('globalSettingsView('+fn+'())'));
 const api=read('artifacts/api-server/src/routes/settings.ts');assert.match(api,/router.patch\("\/settings",\s*requireAuth,\s*requireRole\("super_admin"\)/);
});

