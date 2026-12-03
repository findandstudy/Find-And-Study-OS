const cp = require('node:child_process');
const fs = require('node:fs');
const ts = require('../node_modules/.pnpm/typescript@5.9.3/node_modules/typescript');
const refs = { apply: '2b3d1b4f54c2be6f80a281b2f8331cce965410bb', staging: 'a1b80923dd843f22161dc28b683bbfd656982ebd' };
function git(...args) { return cp.execFileSync('git', args, { maxBuffer: 128 * 1024 * 1024 }).toString('utf8'); }
function tree(ref) {
  return Object.fromEntries(git('ls-tree','-r',ref).trim().split('\n').map(line => {
    const [meta,path] = line.split('\t'); return [path, meta.split(' ')[2]];
  }));
}
const trees = Object.fromEntries(Object.entries(refs).map(([key,ref]) => [key,tree(ref)]));
const selected = path => /^artifacts\/api-server\/src\/routes\/.*\.ts$/.test(path)
  || path === 'artifacts/edcons/src/App.tsx'
  || /^lib\/db\/src\/schema\/.*\.ts$/.test(path);
const ids = [...new Set(Object.values(trees).flatMap(t => Object.entries(t).filter(([p]) => selected(p)).map(([,id]) => id)))];
const batch = cp.execFileSync('git',['cat-file','--batch'],{input:ids.join('\n')+'\n',maxBuffer:128*1024*1024});
const contents = new Map(); let offset=0;
for (const id of ids) {
  const end=batch.indexOf(10,offset); const header=batch.subarray(offset,end).toString().split(' '); const size=Number(header[2]);
  contents.set(id,batch.subarray(end+1,end+1+size).toString('utf8')); offset=end+size+2;
}
function analyze(path,source) {
  const ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  const routes=[], frontend=[], tables=[];
  function visit(node) {
    const line=ast.getLineAndCharacterOfPosition(node.getStart(ast)).line+1;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method=node.expression.name.text, receiver=node.expression.expression.getText(ast);
      if (/router$/i.test(receiver) && ['get','post','put','patch','delete','use'].includes(method) && node.arguments.length) {
        const arg=node.arguments[0];
        const route=ts.isStringLiteralLike(arg)?arg.text:arg.getText(ast);
        if (method !== 'use' || ts.isStringLiteralLike(arg))
          routes.push({method:method.toUpperCase(),path:route,line,file:path,guards:node.arguments.slice(1).filter(a=>!ts.isArrowFunction(a)&&!ts.isFunctionExpression(a)).map(a=>a.getText(ast))});
      }
      if (method==='table' && ts.isStringLiteralLike(node.arguments[0]||{})) tables.push({name:node.arguments[0].text,line,file:path});
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text==='pgTable' && ts.isStringLiteralLike(node.arguments[0]||{}))
      tables.push({name:node.arguments[0].text,line,file:path});
    if ((ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)) && node.tagName.getText(ast)==='Route') {
      const attr=node.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.text==='path');
      if(attr?.initializer) frontend.push({path:attr.initializer.getText(ast),line,file:path});
    }
    ts.forEachChild(node,visit);
  }
  visit(ast); return {routes,frontend,tables};
}
const inventory={};
for (const [env,t] of Object.entries(trees)) {
  const analyzed=Object.entries(t).filter(([p])=>selected(p)).map(([p,id])=>analyze(p,contents.get(id)));
  inventory[env]={ref:refs[env],trackedFiles:Object.keys(t).length,
    runtimeFiles:Object.keys(t).filter(p=>/^(artifacts\/[^/]+\/src\/|lib\/[^/]+\/src\/)/.test(p)),
    pageFiles:Object.keys(t).filter(p=>p.startsWith('artifacts/edcons/src/pages/')&&/\.tsx?$/.test(p)),
    routeFiles:Object.keys(t).filter(p=>/^artifacts\/api-server\/src\/routes\/.*\.ts$/.test(p)),
    routes:analyzed.flatMap(a=>a.routes),frontendRoutes:analyzed.flatMap(a=>a.frontend),tables:analyzed.flatMap(a=>a.tables)};
}
const difference=(a,b,key)=>a.filter(x=>!new Set(b.map(key)).has(key(x)));
const deltas={
  runtimeApplyOnly:inventory.apply.runtimeFiles.filter(p=>!trees.staging[p]),
  pagesApplyOnly:inventory.apply.pageFiles.filter(p=>!trees.staging[p]),
  routesApplyOnly:difference(inventory.apply.routes,inventory.staging.routes,r=>`${r.method} ${r.path}`),
  routesStagingOnly:difference(inventory.staging.routes,inventory.apply.routes,r=>`${r.method} ${r.path}`),
  frontendApplyOnly:difference(inventory.apply.frontendRoutes,inventory.staging.frontendRoutes,r=>r.path),
  tablesApplyOnly:difference(inventory.apply.tables,inventory.staging.tables,r=>r.name),
  modifiedSharedFiles:Object.keys(trees.apply).filter(p=>trees.staging[p]&&trees.staging[p]!==trees.apply[p]),
};
const stageRouteKeys = new Set(inventory.staging.routes.map(r => `${r.method} ${r.path}`));
deltas.verifiedRoutePrefixChanges = [];
deltas.normalizedRoutesApplyOnly = [];
for (const route of deltas.routesApplyOnly.filter(r => r.method !== 'USE')) {
  if (route.file.endsWith('/portalAutomation.ts') && stageRouteKeys.has(`${route.method} /portal-automation${route.path}`))
    deltas.verifiedRoutePrefixChanges.push({method:route.method,applyPath:route.path,stagingPath:'/portal-automation'+route.path,file:route.file,applyLine:route.line});
  else deltas.normalizedRoutesApplyOnly.push(route);
}
const journal = env => JSON.parse(git('show',refs[env]+':lib/db/drizzle/meta/_journal.json')).entries;
const applyJournal = journal('apply'), stagingJournal = journal('staging');
const driftedSql = applyJournal.filter(entry => {
  const path = 'lib/db/drizzle/'+entry.tag+'.sql';
  return trees.apply[path] !== trees.staging[path];
}).map(entry => entry.tag);
const migrations = {applyJournalEntries:applyJournal.length,stagingJournalEntries:stagingJournal.length,
  matchingApplySqlBlobs:applyJournal.length-driftedSql.length,driftedApplySqlBlobs:driftedSql,
  applyPreparedOutsideJournal:'deploy/prepared-migrations/apply/0067_signed_contract_delivery.sql'};
const spec = env => {
  const text = git('show',refs[env]+':lib/api-spec/openapi.yaml');
  return {paths:[...text.matchAll(/^  (\/[^:\n]+):\s*$/gm)].map(m=>m[1]),operationIds:[...text.matchAll(/^\s+operationId:\s*(\S+)/gm)].map(m=>m[1])};
};
const aSpec=spec('apply'),sSpec=spec('staging');
const openapi={apply:{paths:aSpec.paths.length,operationIds:aSpec.operationIds.length},staging:{paths:sSpec.paths.length,operationIds:sSpec.operationIds.length},
  applyPathsAbsentInStage:aSpec.paths.filter(p=>!sSpec.paths.includes(p)),applyOperationIdsAbsentInStage:aSpec.operationIds.filter(p=>!sSpec.operationIds.includes(p))};
fs.writeFileSync('output/APPLY_STAGING_CODE_INVENTORY_2026-12-03.json',JSON.stringify({refs,inventory,deltas,migrations,openapi},null,2));
console.log(JSON.stringify({counts:Object.fromEntries(Object.entries(inventory).map(([env,i])=>[env,{tracked:i.trackedFiles,runtime:i.runtimeFiles.length,pages:i.pageFiles.length,routeFiles:i.routeFiles.length,apiRegistrations:i.routes.filter(r=>r.method!=='USE').length,frontendRoutes:i.frontendRoutes.length,tables:i.tables.length}])),deltas:{runtimeApplyOnly:deltas.runtimeApplyOnly,pagesApplyOnly:deltas.pagesApplyOnly,routesApplyOnly:deltas.routesApplyOnly,frontendApplyOnly:deltas.frontendApplyOnly,tablesApplyOnly:deltas.tablesApplyOnly}},null,2));
