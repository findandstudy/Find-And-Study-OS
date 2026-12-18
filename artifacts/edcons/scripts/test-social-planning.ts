import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSelection, type PlanTarget } from "../src/pages/admin/socialPlanning";

const fb: PlanTarget = { accountId: "a", name: "Demo A", channel: "facebook", caption: "One" };
const ig: PlanTarget = { accountId: "b", name: "Demo B", channel: "instagram", caption: null };
const both = Object.freeze({ a: Object.freeze(fb), b: Object.freeze(ig) });
test("rescheduling binds the selected language even after reordering",()=>{
  const tr={...fb,locale:"tr",caption:"Merhaba"};
  const en={...fb,locale:"en",caption:"Hello"};
  const pinned=reconcileSelection({a:{channel:"facebook",locale:"tr"}},[fb,en,tr]);
  assert.deepEqual(pinned,{a:tr});
  assert.deepEqual(reconcileSelection(pinned,[fb,en]),{});
  assert.deepEqual(reconcileSelection(pinned,[en,{...tr,caption:"Edited"}]),{});
  assert.deepEqual(reconcileSelection({a:{channel:"facebook"}},[tr,en,fb]),{a:fb});
});
test("stable after reorder", () => assert.equal(reconcileSelection(both,[ig,fb]),both));
test("empty list clears choices", () => assert.deepEqual(reconcileSelection(both,[]),{}));
test("lost account leaves other choice intact", () => {
  assert.deepEqual(reconcileSelection(both,[ig]),{b:ig});
  assert.deepEqual(Object.keys(both),["a","b"]);
});
for(const change of [{channel:"instagram"},{name:"Other"},{caption:"Two"},{caption:null},{accountId:"c"}]) {
  test("requires fresh selection on "+JSON.stringify(change), () =>
    assert.deepEqual(reconcileSelection(both,[{...fb,...change},ig]),{b:ig}));
}
test("null caption is distinct from empty", () =>
  assert.deepEqual(reconcileSelection(both,[fb,{...ig,caption:""}]),{a:fb}));
test("replacement is scoped to the original account", () =>
  assert.deepEqual(reconcileSelection(both,[fb,ig],"b"),{b:ig}));
test("reschedule captures first preview once", () => {
  const first = reconcileSelection({a:{channel:"facebook"}},[fb],"a");
  assert.deepEqual(first,{a:fb});
  assert.deepEqual(reconcileSelection(first,[{...fb,caption:"Edited"}],"a"),{});
});
