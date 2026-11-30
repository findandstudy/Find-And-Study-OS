import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const source = 'router.use(requireAuth, requireRole("admin"));\nrouter.get("/private", async (req, res) => {});\n';
function fixture(run) {
  const parent = resolve(tmpdir());
  const root = mkdtempSync(join(parent, "fas-role-inventory-"));
  assert.ok(root.startsWith(parent + sep));
  try {
    for (const path of ["scripts", "security", "artifacts/api-server/src/routes"]) mkdirSync(join(root, path), { recursive: true });
    copyFileSync(new URL("./audit-legacy-role-gates.mjs", import.meta.url), join(root, "scripts/audit-legacy-role-gates.mjs"));
    const route = join(root, "artifacts/api-server/src/routes/example.ts");
    const registry = join(root, "security/legacy-role-gate-registry.json");
    writeFileSync(route, source);
    const scan = (...args) => {
      const result = spawnSync(process.execPath, [join(root, "scripts/audit-legacy-role-gates.mjs"), "--json", ...args], { encoding: "utf8" });
      assert.equal(result.error, undefined);
      assert.ok(result.stdout, result.stderr);
      return { status: result.status, ...JSON.parse(result.stdout) };
    };
    assert.equal(scan("--write").status, 0);
    const edit = mutate => {
      const data = JSON.parse(readFileSync(registry, "utf8"));
      mutate(data);
      writeFileSync(registry, JSON.stringify(data));
    };
    run({ route, edit, scan, root });
  } finally {
    assert.ok(resolve(root).startsWith(parent + sep + "fas-role-inventory-"));
    rmSync(root, { recursive: true, force: true });
  }
}

test("router middleware remains a conservative public candidate, never a public-reviewed promotion", () => fixture(({ scan }) => {
  const result = scan();
  assert.equal(result.status, 0);
  assert.equal(result.publicRouteCandidates, 1);
  assert.equal(result.enforcement.legacy_quarantine, 1);
  assert.equal(result.enforcement.public_reviewed, 0);
}));
test("strict scan rejects a complete but quarantined inventory", () => fixture(({ scan }) => {
  const result = scan("--strict");
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes("remain in legacy quarantine")));
}));
test("removing auth and role middleware cannot pass with an old snapshot", () => fixture(({ route, scan }) => {
  writeFileSync(route, source.split("\n").slice(1).join("\n"));
  const result = scan();
  assert.equal(result.status, 1);
  for (const key of ["sha256", "requireAuth", "requireRole"]) assert.ok(result.errors.some(e => e.includes(key)));
}));
test("body-only changes still require hash review", () => fixture(({ route, scan }) => {
  writeFileSync(route, source + "// changed handler implementation\n");
  const result = scan();
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes("sha256")));
}));
test("CRLF and LF share the same canonical source hash", () => fixture(({ route, scan }) => {
  writeFileSync(route, source.replaceAll("\n", "\r\n"));
  assert.equal(scan().status, 0);
}));
test("an additional route registration is rejected", () => fixture(({ route, scan }) => {
  writeFileSync(route, source + 'router.post("/other", requireAuth, async (req, res) => {});\n');
  const result = scan();
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes("routeRegistrations")));
}));
test("new route files cannot silently enter the denominator", () => fixture(({ root, scan }) => {
  writeFileSync(join(root, "artifacts/api-server/src/routes/new.ts"), source);
  const result = scan();
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes("unclassified route file")));
}));
for (const [name, mutate, message] of [
  ["missing classification", data => { data.files = []; }, "unclassified route file"],
  ["stale classification", data => { data.files.push({ ...data.files[0], path: "artifacts/api-server/src/routes/deleted.ts" }); }, "stale route registry entry"],
  ["invalid enforcement", data => { data.files[0].enforcement = "unchecked"; }, "invalid enforcement"],
  ["missing owner", data => { data.files[0].owner = ""; }, "missing owner"],
]) test(`scanner rejects ${name}`, () => fixture(({ edit, scan }) => {
  edit(mutate);
  const result = scan();
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes(message)), JSON.stringify(result.errors));
}));
