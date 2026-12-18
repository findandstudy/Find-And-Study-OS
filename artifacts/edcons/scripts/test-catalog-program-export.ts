import assert from "node:assert/strict";
import test from "node:test";
import { fetchSelectedPrograms } from "../src/lib/catalogProgramExport";

test("a single selection makes one ID-scoped request", async () => {
  const urls: string[] = [];
  const result = await fetchSelectedPrograms(new Set([42]), async url => {
    urls.push(url);
    return { data: [{ id: 42, name: "Selected" }] };
  });
  assert.deepEqual(urls, ["/api/programs?ids=42&limit=1"]);
  assert.deepEqual(result, [{ id: 42, name: "Selected" }]);
});

test("multi-selection is fetched in batches of at most 100 and retains selection order", async () => {
  const ids = Array.from({ length: 205 }, (_, index) => 6000 - index * 2);
  const requests: number[][] = [];
  const result = await fetchSelectedPrograms(new Set(ids), async url => {
    const request = new URL(url, "https://example.invalid");
    assert.equal(request.pathname, "/api/programs");
    assert.deepEqual([...request.searchParams.keys()], ["ids", "limit"]);
    const batch = request.searchParams.get("ids")!.split(",").map(Number);
    assert.equal(Number(request.searchParams.get("limit")), batch.length);
    requests.push(batch);
    return { data: batch.slice().reverse().map(id => ({ id })) };
  });
  assert.deepEqual(requests.map(batch => batch.length), [100, 100, 5]);
  assert.deepEqual(requests.flat(), ids);
  assert.deepEqual(result.map(program => program.id), ids);
});

test("missing, unrelated or duplicate rows cannot produce a partial export", async () => {
  for (const data of [[{ id: 7 }], [{ id: 7 }, { id: 9 }], [{ id: 7 }, { id: 7 }]]) {
    await assert.rejects(fetchSelectedPrograms(new Set([7, 8]), async () => ({ data })), /no longer available/);
  }
  assert.deepEqual(await fetchSelectedPrograms(new Set(), async () => assert.fail("no request")), []);
});
