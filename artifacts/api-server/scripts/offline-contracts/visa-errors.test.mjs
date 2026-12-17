// Extract only the pending/error branches. No router, session, service or network.
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
const dir = process.argv[2] || "artifacts/edcons/src";
const requireUi = createRequire(join(process.argv[3] || join(process.cwd(),"artifacts/edcons"),"package.json"));
const React = requireUi("react");
const {renderToStaticMarkup} = requireUi("react-dom/server");
const ts = createRequire(import.meta.url)(process.argv[4] || "typescript");
const dictionaries = process.argv[5] || join(dir,"lib/i18n/translations");
const locales = readdirSync(dictionaries).filter(x=>x.endsWith(".json"));
const copy=locales.map(x=>JSON.parse(readFileSync(join(dictionaries,x),"utf8")));
const t = k=>k;
function component(path,condition) {
  const src=readFileSync(join(dir,path),"utf8");
  const start=src.indexOf("if (query.isPending)");
  const end=src.indexOf("\n    );",src.indexOf(condition,start));
  assert.ok(start>0 && end>start);
  const result=ts.transpileModule("function draw(query){const current=query.data;"+
    src.slice(start,end+7)+"\nreturn null;}",{fileName:"branch.tsx",reportDiagnostics:true,
      compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}});
  assert.equal(result.diagnostics.length,0);
  return new Function("React","Button","t",result.outputText+";return draw")(React,"button",t);
}
for(const [path,condition] of [["pages/admin/VisaPreparation.tsx","if (!current)"],
  ["components/visa-preparation/VisaAdminStudents.tsx","if (!query.data)"]]) {
  const draw=component(path,condition);
  test(path+" known unavailability, safe text and retry",()=>{
    let n=0;
    const tree=draw({error:{status:404,data:{error:"not_available",detail:"demo-internal"}},refetch:()=>n++});
    const html=renderToStaticMarkup(tree);
    assert.match(html,/visaWorkflow.unavailable/);
    assert.doesNotMatch(html,/demo-internal/);
    assert.match(html,/role="alert"/);
    tree.props.children.find(x=>x?.type==="button").props.onClick();
    assert.equal(n,1);
  });
  test(path+" other errors stay generic",()=>{
    for(const error of [null,{status:403,data:{error:"not_available"}},{status:404,data:{error:"not_found"}},
      {status:503,data:{error:"not_available"}},{status:404}]){
      assert.match(renderToStaticMarkup(draw({error})),/common.error/);
    }
  });
  test(path+" pending and populated views",()=>{
    assert.match(renderToStaticMarkup(draw({isPending:true})),/common.loading/);
    assert.equal(draw({data:{},error:{status:404,data:{error:"not_available"}}}),null);
  });
}
test("all shipped languages include the status and retry labels",()=>{
  assert.ok(copy.length>=23);
  for(const x of copy) for(const text of [x.visaWorkflow.unavailable,x.common.retry,x.common.error])
    assert.ok(typeof text==="string" && text.trim().length);
});
