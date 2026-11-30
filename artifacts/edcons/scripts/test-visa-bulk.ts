import assert from "node:assert/strict";
import { test } from "node:test";
import {
  runVisaBulk,
  visibleSelection,
  visaCsv,
} from "../src/components/visa-preparation/visaBulk";

test("hidden and removed records cannot enter a filtered operation", () => {
  assert.deepEqual(
    visibleSelection(["visible"], new Set(["hidden", "removed", "visible"])),
    ["visible"],
  );
  assert.deepEqual(visibleSelection([], new Set(["hidden"])), []);
});
test("revision chain is exact and sequential, including no-op revisions", async () => {
  const calls: unknown[] = [];
  const result = await runVisaBulk(["a", "b", "c"], 4, async (id, revision) => {
    calls.push([id, revision]);
    return id === "b" ? revision : revision + 1;
  });
  assert.deepEqual(calls, [
    ["a", 4],
    ["b", 5],
    ["c", 5],
  ]);
  assert.deepEqual(result, { done: ["a", "b", "c"], pending: [] });
});
test("stale, forbidden, independent-review and source failures stop without retrying or processing the tail", async () => {
  for (const error of [
    "stale_revision",
    "forbidden",
    "independent_reviewer",
    "invalid_source",
  ]) {
    const calls: string[] = [];
    const result = await runVisaBulk(["a", "b", "c"], 1, async (id, r) => {
      calls.push(id);
      if (id === "b") throw { data: { error } };
      return r + 1;
    });
    assert.deepEqual(calls, ["a", "b"]);
    assert.deepEqual(result.done, ["a"]);
    assert.equal(result.failed?.id, "b");
    assert.deepEqual(result.pending, ["c"]);
  }
});
test("invalid/ambiguous write responses never allow the next record", async () => {
  for (const revision of [0, NaN, 1.5, undefined]) {
    let calls = 0;
    const result = await runVisaBulk(["a", "b"], 1, async () => {
      calls++;
      return revision as number;
    });
    assert.equal(calls, 1);
    assert.equal(result.failed?.id, "a");
    assert.deepEqual(result.pending, ["b"]);
  }
});
test("empty, duplicate and oversized batches are rejected before a request", async () => {
  for (const ids of [
    [],
    ["a", "a"],
    Array.from({ length: 501 }, (_, i) => String(i)),
  ]) {
    await assert.rejects(
      () =>
        runVisaBulk(ids, 1, async () => {
          throw Error("must not execute");
        }),
      /invalid_selection/,
    );
  }
});
test("CSV preserves multilingual text, quoting and neutralizes formulas/leading control characters", () => {
  const csv = visaCsv([
    ["Türkiye", 'a,"b\nc', null],
    ["=1+1", "  @SUM(A1)", "\tvalue", "-2", "+1"],
  ]);
  assert.ok(csv.startsWith('\uFEFF"Türkiye","a,""b\nc",""'));
  for (const value of [
    '"\'=1+1"',
    '"\'  @SUM(A1)"',
    '"\'\tvalue"',
    '"\'-2"',
    '"\'+1"',
  ])
    assert.ok(csv.includes(value));
});
