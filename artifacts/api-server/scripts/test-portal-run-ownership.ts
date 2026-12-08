import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../src/routes/portalAutomation.ts", import.meta.url),
  "utf8",
);

test("the portal API does not claim or execute browser submissions", () => {
  assert.doesNotMatch(
    source,
    /\b(?:claimById|claimNext|claimNextWithLaneLease|runSubmission|writebackResult|requeueStuck|drainQueue)\s*\(/,
  );
});

test("the legacy reset endpoint refuses to recover a worker-owned submission", () => {
  const reset = source.match(/router\.post\(\s*"\/portal-submissions\/reset-stuck"[\s\S]*?\n\);/)?.[0];
  assert.ok(reset, "reset endpoint must explicitly recognize legacy callers");
  assert.match(reset, /res\.status\(409\)\.json\(\{\s*error: "WORKER_OWNED_RECOVERY"/);
  assert.doesNotMatch(reset, /\b(?:update|delete|releaseStale)\s*\(/);
});

test("automatic enqueue leaves browser ownership to the dedicated worker", () => {
  const trigger = source.match(
    /export function triggerBackgroundDrain[\s\S]*?\n\}/,
  )?.[0];
  assert.ok(trigger, "triggerBackgroundDrain implementation must exist");
  assert.match(trigger, /queued for dedicated portal worker/);
  assert.doesNotMatch(trigger, /drainQueue\(/);
});
