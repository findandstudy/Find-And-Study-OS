import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

function fixture(t, name) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, "fas-registry-"));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent);
    assert.equal(realpathSync(root), root);
    rmSync(root, { recursive: true });
  });
  const routes = "artifacts/api-server/src/routes";
  for (const dir of [routes, "artifacts/portal-automation-worker/src", "lib/portal-runner/src/admission", "security", "scripts"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  const implementation = (file, code) => writeFileSync(join(root, "lib/portal-runner/src", file), code);
  for (const file of ["profile.ts", "runner.ts", "stageWriteback.ts", "queue.ts", "queueReconcilePolicy.ts", "workerJobs.ts"]) implementation(file, "");
  const script = join(root, "scripts", "audit-" + name + ".mjs");
  copyFileSync(new URL("./audit-" + name + ".mjs", import.meta.url), script);
  const registry = join(root, "security", name.slice(0, -1) + "-registry.json");
  const path = routes + "/sample.ts";
  return {
    path,
    implementation,
    source: code => writeFileSync(join(root, path), code),
    load: () => JSON.parse(readFileSync(registry, "utf8")),
    save: data => writeFileSync(registry, JSON.stringify(data)),
    run(expected, ...args) {
      const result = spawnSync(process.execPath, [script, "--json", ...args], { encoding: "utf8", timeout: 15000 });
      assert.equal(result.status, expected, result.stderr || result.stdout);
      return JSON.parse(result.stdout);
    },
  };
}

test("verb coverage and strict quarantine include catch-all and chained registrations", t => {
  const f = fixture(t, "legacy-role-gates");
  f.source('router.all("/first", handler);\nrouter.route("/next").get(handler);\nrouter.head("/", handler);\nrouter.options("/", handler);\n');
  assert.equal(f.run(0, "--write").routeRegistrations, 4);
  const strict = f.run(1, "--strict");
  assert.match(strict.errors.join(), /1 route files remain/);
  assert.deepEqual(strict.pendingRoutes.map(file => file.path), [f.path]);
  const r = f.load();
  r.files.push(r.files[0]);
  f.save(r);
  assert.match(f.run(1).errors.join(), /duplicate route/);
  r.files.pop();
  r.totals.routeRegistrations = 0;
  f.save(r);
  assert.match(f.run(1).errors.join(), /drift route totals/);
});

test("inventory regeneration cannot carry a review over changed code", t => {
  const f = fixture(t, "legacy-role-gates");
  f.source('router.get("/sample", publicRead);\n');
  f.run(0, "--write");
  const r = f.load();
  for (const kind of ["public_reviewed", "corridor_migrated"]) {
    r.files[0].enforcement = kind;
    f.save(r);
    f.source('router.get("/sample", publicRead);\r\n');
    f.run(0, "--strict");
    f.source('router.get("/sample", newHandler);\n');
    assert.match(f.run(1, "--write").errors.join(), /review required/);
    assert.deepEqual(f.load(), r);
  }
});

test("all monitored portal implementations must be classified even with an empty worker directory", t => {
  const f = fixture(t, "tenant-writers");
  f.save({ schemaVersion: 1, files: [] });
  f.implementation("profile.ts", "await fs.writeFile(dest, bytes);");
  f.implementation("runner.ts", "await fs.rm(dir);");
  f.implementation("stageWriteback.ts", "await tx.update(applicationsTable).set(values);");
  f.implementation("queueReconcilePolicy.ts", "const text = `UPDATE portal_submissions ps SET status = $1`;");
  f.implementation("workerJobs.ts", "await client.query(`UPDATE portal_worker_jobs SET status = $1`, [next]);");
  f.implementation("queue.ts", "await client.query(`UPDATE portal_submissions SET status = $1`, [next]);");
  const { errors } = f.run(1);
  for (const file of ["profile.ts", "runner.ts", "stageWriteback.ts", "queue.ts", "queueReconcilePolicy.ts", "workerJobs.ts"]) {
    assert.ok(errors.includes("unclassified writer file: lib/portal-runner/src/" + file));
  }
});

test("scoped writer coverage requires an exact source digest and keeps pilot access closed", t => {
  const f = fixture(t, "tenant-writers");
  const source = "db.update(table).where(scope);\n";
  f.source(source);
  const file = { path: f.path, owner: "Test", ownership: "tenant_owned", risk: "critical",
    enforcement: "quarantine_required", externalPilot: "quarantine" };
  const save = () => f.save({ schemaVersion: 1, files: [file] });
  save();
  f.run(0);
  assert.match(f.run(1, "--strict").errors.join(), /still quarantined/);
  file.enforcement = "runtime_scoped";
  save();
  assert.match(f.run(1).errors.join(), /review missing/);
  file.reviewSha256 = createHash("sha256").update(source).digest("hex");
  save();
  f.source(source.replaceAll("\n", "\r\n"));
  assert.equal(f.run(0, "--strict").summary.externalPilotAllowlistedFileCount, 0);
  f.source("db.update(table).where(otherScope);\n");
  assert.match(f.run(1).errors.join(), /review missing or changed/);
});
