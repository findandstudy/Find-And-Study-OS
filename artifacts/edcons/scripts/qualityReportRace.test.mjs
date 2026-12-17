// Run with node --permission --no-addons and the path to typescript.js as argument.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(import.meta.url)(process.argv[2] || "typescript");
const source = readFileSync(new URL("../src/pages/admin/QualityReport.tsx", import.meta.url), "utf8");
const { outputText, diagnostics } = ts.transpileModule(source, {
  fileName: "QualityReport.tsx", reportDiagnostics: true,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
assert.equal(diagnostics.length, 0);
const flush = () => new Promise(resolve => setImmediate(resolve));

function page(role = "super_admin") {
  const state = [], notices = [], requests = [], controls = new Map();
  let index, effect, cleanup, settings, batch;
  const jsx = (type, props) => {
    if (props.onValueChange && !controls.has("days")) controls.set("days", props);
    if (props["data-testid"]) controls.set(props["data-testid"], props);
    return props.children;
  };
  const mocks = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useCallback: fn => fn,
      useEffect: fn => { effect = fn; },
      useRef: value => state[index++] ??= { current: value },
      useState(value) {
        const i = index++;
        if (!(i in state)) state[i] = value;
        return [state[i], next => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
      },
    },
    "@/hooks/use-auth": { useAuth: () => ({ user: { role } }) },
    "@/hooks/use-toast": { useToast: () => ({ toast: item => notices.push(item.title) }) },
    "@/hooks/use-i18n": { useI18n: () => ({ t: key => key }) },
    "@/lib/ui-localization": { useUiLanguage: () => ({lang:"en"}), translateUi: (_, text) => text },
    "@workspace/api-client-react": {
      async customFetch(path, options) {
        requests.push(path);
        if (path.endsWith("/settings")) return options?.method === "PATCH" ? JSON.parse(options.body) : settings;
        if (path.endsWith("/run-batch")) return batch;
        return {};
      },
    },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require(name) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.startsWith("@/components/") || ["lucide-react","wouter","recharts"].includes(name)) return {};
    throw new Error("Unexpected module " + name);
  } }, {timeout:2000});
  function render() {
    index = 0;
    controls.clear();
    const text = [exports.default()].flat(Infinity);
    return { toggle: controls.get("switch-quality-enabled"), loading: text.includes("common.loading") };
  }
  return { render, notices, requests, unmount: () => cleanup?.(),
    load(value, days = 30) {
      settings = value;
      render();
      controls.get("days").onValueChange(String(days));
      render();
      cleanup?.();
      cleanup = effect();
      return flush();
    },
    run(value) {
      batch = value;
      render();
      return controls.get("button-quality-run-batch").onClick();
    },
  };
}

test("latest filter response wins when the older read finishes last", async () => {
  const p = page(), old = Promise.withResolvers();
  await p.load(old.promise);
  await p.load({enabled:true}, 7);
  old.resolve({enabled:false});
  await flush();
  assert.equal(p.render().toggle.checked, true);
  assert.equal(p.requests.filter(x => x.endsWith("/settings")).length, 2);
});
test("obsolete failure cannot clear loading or toast", async () => {
  const p = page(), old = Promise.withResolvers(), current = Promise.withResolvers();
  await p.load(old.promise);
  await p.load(current.promise, 90);
  old.reject(new Error("obsolete"));
  await flush();
  assert.equal(p.render().loading, true);
  assert.deepEqual(p.notices, []);
  current.resolve({enabled:true});
  await flush();
  assert.equal(p.render().loading, false);
});
test("current error is visible and next read recovers", async () => {
  const p = page();
  await p.load(Promise.reject(new Error("current")));
  assert.deepEqual(p.notices, ["quality.loadFailed"]);
  assert.equal(p.render().loading, false);
  await p.load({enabled:false}, 7);
  assert.equal(p.render().toggle.checked, false);
});
test("unmount invalidates outstanding reads", async () => {
  const p = page(), old = Promise.withResolvers();
  await p.load(old.promise);
  p.unmount();
  old.reject(new Error("late"));
  await flush();
  assert.deepEqual(p.notices, []);
});
test("a successful settings save survives an older report snapshot", async () => {
  const p = page(), refresh = Promise.withResolvers();
  await p.load({enabled:false});
  await p.load(refresh.promise, 7);
  await p.render().toggle.onCheckedChange(true);
  refresh.resolve({enabled:false});
  await flush();
  assert.equal(p.render().toggle.checked, true);
  assert.equal(p.render().loading, false);
});
test("delayed simulated batch refreshes current filters", async () => {
  const p = page(), batch = Promise.withResolvers();
  await p.load({enabled:true});
  const task = p.run(batch.promise);
  await p.load({enabled:true}, 90);
  batch.resolve({});
  await task;
  assert.match(p.requests.filter(x => x.includes("staff-summary")).at(-1), /days=90$/);
});
test("staff has no admin toggle", async () => {
  const p = page("staff");
  await p.load({selfVisible:false});
  assert.equal(p.render().toggle, undefined);
});
