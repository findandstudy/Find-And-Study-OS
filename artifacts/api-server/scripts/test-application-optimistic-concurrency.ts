import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { exactApplicationVersion } from "../src/lib/applicationVersion";

const source = readFileSync(new URL("../src/routes/applications.ts", import.meta.url), "utf8");
const financeSource = readFileSync(new URL("../../../lib/portal-runner/src/applicationFinanceSync.ts", import.meta.url), "utf8");
const start = source.indexOf('router.patch("/applications/:id"');
const end = source.indexOf('router.patch("/applications/:id/origin"', start);
assert.ok(start >= 0 && end > start, "application PATCH corridor found");
const patch = source.slice(start, end);
const bulkStart = source.indexOf('router.post("/applications/bulk-action"');
const bulkEnd = source.indexOf('router.delete("/applications/:id"', bulkStart);
assert.ok(bulkStart >= 0 && bulkEnd > bulkStart, "application bulk corridor found");
const bulk = source.slice(bulkStart, bulkEnd);

assert.match(patch, /APPLICATION_VERSION_REQUIRED/, "stage and assignment writes require a version");
assert.match(patch, /exactApplicationVersion\(expectedUpdatedAt,\s*preUpdateApp\?\.updatedAt,\s*preUpdateApp\?\.exactUpdatedAt\)/, "CAS resolves the client version against the observed exact database version");
assert.match(patch, /conditions\.push\(sql`\$\{applicationsTable\.updatedAt\} = \$\{exactVersion\}::timestamptz`\)/, "write predicate retains exact timestamp equality");
const expectedVersion = new Date("2026-12-03T10:00:00.123Z");
const exactVersion = "2026-12-03 10:00:00.123456+00";
assert.equal(exactApplicationVersion(expectedVersion, expectedVersion, exactVersion), exactVersion, "matching visible version preserves PostgreSQL microseconds");
const staleVersion = new Date("2026-12-03T10:00:00.122Z");
assert.equal(exactApplicationVersion(staleVersion, expectedVersion, exactVersion), staleVersion.toISOString(), "a stale command never adopts a newer database version");
assert.equal(exactApplicationVersion(expectedVersion, undefined, undefined), expectedVersion.toISOString(), "missing observed evidence cannot invent a newer version");
assert.match(patch, /APPLICATION_VERSION_CONFLICT/, "lost update returns an explicit conflict");
const parsed = ts.createSourceFile("applications.ts",source,ts.ScriptTarget.Latest,true);
let mutationTransaction = "";
function visit(node: ts.Node): void {
  if (ts.isCallExpression(node) && node.expression.getText(parsed) === "db.transaction") {
    const callback=node.arguments[0];
    if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && callback.body.getText(parsed).includes("const [updatedApp]")) mutationTransaction=callback.body.getText(parsed);
  }
  ts.forEachChild(node,visit);
}
visit(parsed);
assert.ok(mutationTransaction,"application mutation transaction located structurally");
assert.ok(mutationTransaction.indexOf("if (!updatedApp) return null;") < mutationTransaction.indexOf("await enqueueLegacyNotification(tx,"),"conflict exits before durable notification enqueue");
assert.match(mutationTransaction,/await enqueueLegacyNotification\(tx,/);
assert.match(mutationTransaction,/await enqueueLegacyApplicationReconcile\(tx,updatedApp\.id/);
assert.match(
  patch,
  /await tx\.insert\(auditLogsTable\)\.values\(\{[\s\S]{0,180}action: "update_application"/,
  "application update and its audit receipt share the same transaction",
);
assert.match(
  mutationTransaction,
  /await syncApplicationFinance\(updatedApp\.id, tx\);/,
  "stage and canonical finance projection share the same transaction",
);
assert.match(mutationTransaction,/return updatedApp;/,"same transaction returns the updated row");
assert.doesNotMatch(
  patch,
  /await syncApplicationFinance\(id\);/,
  "single application stage command does not repeat canonical finance reconciliation after commit",
);
assert.match(
  bulk,
  /action: "bulk_move_application"[\s\S]{0,520}await syncApplicationFinance\(app\.id, tx\);[\s\S]{0,80}\}\);/,
  "bulk stage, audit receipt and canonical finance projection share one transaction",
);
for (const command of [patch, bulk]) {
  assert.equal(command.match(/await syncApplicationFinance\(/g)?.length, 1,
    "exactly one canonical finance reconciliation per stage transition");
  assert.doesNotMatch(command, /\.(?:insert|update|delete)\((?:commissionsTable|serviceFeesTable)\)/,
    "no parallel or post-commit direct writes to either finance table");
}
assert.match(source, /if \(changed\) await syncApplicationFinance\(changed\.id, tx\)/,
  "sibling cancellation only reconciles a successful conditional update in its transaction");
assert.match(
  financeSource,
  /return executor \? reconcile\(executor\) : db\.transaction\(reconcile\)/,
  "canonical finance sync reuses a supplied application transaction instead of nesting one",
);
assert.doesNotMatch(
  patch,
  /logAudit\(req\.user!\.id, "update_application"/,
  "application update does not use the non-transactional legacy audit helper",
);
assert.match(
  source,
  /async function writeLostCascadeAudit[\s\S]*await executor\.insert\(auditLogsTable\)\.values/,
  "lost-cascade result audit uses the supplied transaction executor",
);
assert.equal(
  (source.match(/await writeLostCascadeAudit\(/g) ?? []).length,
  7,
  "every lost-cascade outcome awaits its transaction-bound audit",
);
assert.match(
  patch,
  /executor: tx,[\s\S]{0,160}cascadeApplicationLostStage\(lifecycleOpts\)/,
  "lost-cascade status and audit remain inside the application transaction",
);

console.log("[application-optimistic-concurrency] PASS: exact CAS, stale-version denial and transaction guards");
