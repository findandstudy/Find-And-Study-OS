import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Exercise the unchanged production scanner against disposable source/registry fixtures.
function scan(change = () => {}, strict = false) {
  const parent = resolve(tmpdir());
  const root = mkdtempSync(join(parent, "fas-writer-inventory-"));
  assert.ok(resolve(root).startsWith(parent + sep));
  try {
    for (const path of ["scripts", "security", "artifacts/api-server/src", "artifacts/portal-automation-worker/src"]) mkdirSync(join(root, path), { recursive: true });
    copyFileSync(new URL("./audit-tenant-writers.mjs", import.meta.url), join(root, "scripts/audit-tenant-writers.mjs"));
    writeFileSync(join(root, "artifacts/api-server/src/example.ts"), "db.insert(records);\n");
    const registry = JSON.parse(readFileSync(new URL("../security/tenant-writer-registry.json", import.meta.url), "utf8"));
    registry.files = [{ path: "artifacts/api-server/src/example.ts", ownership: "tenant_owned", enforcement: "quarantine_required", risk: "high", owner: "Security fixture", externalPilot: "quarantine" }];
    change(registry);
    writeFileSync(join(root, "security/tenant-writer-registry.json"), JSON.stringify(registry));
    const result = spawnSync(process.execPath, [join(root, "scripts/audit-tenant-writers.mjs"), "--json", ...(strict ? ["--strict"] : [])], { encoding: "utf8" });
    assert.equal(result.error, undefined);
    assert.ok(result.stdout, result.stderr);
    return { status: result.status, ...JSON.parse(result.stdout) };
  } finally {
    assert.ok(resolve(root).startsWith(parent + sep + "fas-writer-inventory-"));
    rmSync(root, { recursive: true, force: true });
  }
}

test("complete classification keeps the writer quarantined and outside the pilot", () => {
  const result = scan();
  assert.equal(result.status, 0);
  assert.equal(result.summary.surfaceCount, 1);
  assert.equal(result.summary.externalPilotAllowlistedFileCount, 0);
  assert.equal(result.summary.externalPilotQuarantinedFileCount, 1);
});
test("strict mode still rejects a classified high-risk quarantined writer", () => {
  const result = scan(undefined, true);
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes("high writer is still quarantined")));
});
for (const [name, change, expected] of [
  ["missing classification", r => { r.files = []; }, "unclassified writer file"],
  ["duplicate classification", r => r.files.push({ ...r.files[0] }), "duplicate"],
  ["invalid ownership", r => { r.files[0].ownership = "unchecked"; }, "ownership"],
  ["missing owner", r => { r.files[0].owner = ""; }, "owner"],
  ["quarantined pilot allow", r => { r.files[0].externalPilot = "allow"; }, "quarantine"],
]) test(`scanner rejects ${name}`, () => {
  const result = scan(change);
  assert.equal(result.status, 1);
  assert.ok(result.errors.some(e => e.includes(expected)), JSON.stringify(result.errors));
});
