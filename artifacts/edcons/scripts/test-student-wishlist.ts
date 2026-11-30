import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterWishlist,
  moveWishlist,
  runWishlistBatch,
  wishlistCsv,
  wishlistFee,
  wishlistOrder,
  type WishlistProgram,
} from "../src/lib/studentWishlistView";
const today = "2026-11-30";
const programs: WishlistProgram[] = [
  {
    id: 1,
    name: "Engineering 10",
    universityName: "TEST University",
    universityCountry: "Canada",
    universityCity: "Toronto",
    language: "English",
    currency: "CAD",
    tuitionFee: "10000",
  },
  {
    id: 2,
    name: "Engineering 2",
    universityName: "TEST College",
    universityCountry: "Türkiye",
    universityCity: "İstanbul",
    language: "Turkish",
    currency: "TRY",
    tuitionFee: 100,
  },
  {
    id: 3,
    name: "Medicine",
    universityCountry: "Canada",
    currency: "CAD",
    tuitionFee: 20000,
    discountedFee: 15000,
  },
];
test("search covers institution, city, language and program while country filter stays exact", () => {
  assert.deepEqual(
    filterWishlist(
      programs,
      "istanbul",
      "all",
      "name",
      [1, 2, 3],
      "tr",
      today,
    ).map((p) => p.id),
    [2],
  );
  assert.deepEqual(
    filterWishlist(
      programs,
      "test",
      "Canada",
      "name",
      [1, 2, 3],
      "en",
      today,
    ).map((p) => p.id),
    [1],
  );
  assert.equal(
    filterWishlist(
      programs,
      "not found",
      "all",
      "manual",
      [1, 2, 3],
      "en",
      today,
    ).length,
    0,
  );
});
test("sorting is stable, numeric and does not mutate server records", () => {
  const before = JSON.stringify(programs);
  assert.deepEqual(
    filterWishlist(programs, "", "all", "name", [1, 2, 3], "en", today).map(
      (p) => p.id,
    ),
    [2, 1, 3],
  );
  assert.deepEqual(
    filterWishlist(programs, "", "all", "manual", [3, 1, 2], "en", today).map(
      (p) => p.id,
    ),
    [3, 1, 2],
  );
  assert.equal(JSON.stringify(programs), before);
});
test("fee sorting groups currencies instead of claiming a cross-currency comparison", () => {
  assert.deepEqual(
    filterWishlist(programs, "", "all", "feeAsc", [1, 2, 3], "en", today).map(
      (p) => p.id,
    ),
    [1, 3, 2],
  );
  assert.deepEqual(
    filterWishlist(programs, "", "all", "feeDesc", [1, 2, 3], "en", today).map(
      (p) => p.id,
    ),
    [3, 1, 2],
  );
});
test("expired/future/unparseable prices stay unspecified, zero is a valid fee", () => {
  assert.equal(
    wishlistFee({ ...programs[0]!, priceValidUntil: "2026-11-29" }, today),
    null,
  );
  assert.equal(
    wishlistFee({ ...programs[0]!, priceValidFrom: "2026-12-01" }, today),
    null,
  );
  assert.equal(
    wishlistFee({ ...programs[0]!, tuitionFee: "invalid" }, today),
    null,
  );
  assert.equal(wishlistFee({ ...programs[0]!, tuitionFee: 0 }, today), 0);
  assert.equal(wishlistFee(programs[2]!, today), 15000);
});
test("malformed, duplicate, removed and forged preference IDs cannot create programs", () => {
  assert.deepEqual(wishlistOrder(programs, '[3,3,999,"1",2]'), [3, 2, 1]);
  assert.deepEqual(wishlistOrder(programs, "{invalid"), [1, 2, 3]);
  assert.deepEqual(wishlistOrder(programs, "{}"), [1, 2, 3]);
});
test("reordering filtered programs preserves hidden positions and handles boundaries", () => {
  const order = [1, 2, 3, 4];
  assert.deepEqual(moveWishlist(order, [1, 3], 3, -1), [3, 2, 1, 4]);
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.equal(moveWishlist(order, [1, 3], 1, -1), order);
  assert.equal(moveWishlist(order, [1, 3], 9, 1), order);
});
test("bulk remove/undo stops after a failure and never silently retries unknown writes", async () => {
  const calls: number[] = [];
  const result = await runWishlistBatch([1, 2, 3], async (id) => {
    calls.push(id);
    if (id === 2) throw Error("network");
  });
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(result, { done: [1], failed: 2, pending: [3] });
});
test("empty, duplicate, nonpositive, noninteger and over-page-limit mutations are rejected", async () => {
  for (const ids of [
    [],
    [1, 1],
    [0],
    [-1],
    [1.5],
    Array.from({ length: 101 }, (_, i) => i + 1),
  ])
    await assert.rejects(
      () => runWishlistBatch(ids, async () => assert.fail("must not call API")),
      /invalid_selection/,
    );
});
test("CSV preserves UTF-8/quoting, neutralizes formulas and keeps currency codes", () => {
  const csv = wishlistCsv(
    [
      {
        ...programs[0]!,
        name: '=HYPERLINK("bad")',
        universityName: "İstanbul, TEST\nUniversity",
      },
    ],
    today,
  );
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.includes('"CAD"'));
  assert.ok(csv.includes("İstanbul, TEST\nUniversity"));
});
