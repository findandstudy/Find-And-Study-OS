import { readFileSync } from "node:fs";
import { loadWishlistCatalog, wishlistCatalogRow } from "../src/lib/wishlistCatalog";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterWishlist,
  moveWishlist,
  runWishlistBatch,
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

test("catalogue hydration is page bounded, preserves selection order and caps concurrency at four", async () => {
  let active=0,max=0;
  const rows=await loadWishlistCatalog([8,2,3,4,5,6], async id => {
    active++; max=Math.max(max,active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    return {id,name:`Program ${id}`,universityId:1,universityName:"TEST"};
  });
  assert.equal(max,4);
  assert.deepEqual(rows.map(row=>row.id),[8,2,3,4,5,6]);
});
test("catalogue rejects forged IDs, mismatched responses and over-page batches before producing output", async () => {
  for(const ids of [[0],[1,1],Array.from({length:101},(_,i)=>i+1)])
    await assert.rejects(loadWishlistCatalog(ids,async()=>assert.fail("must not fetch")),/invalid_selection/);
  await assert.rejects(loadWishlistCatalog([1],async()=>({id:2,name:"wrong",universityId:1,universityName:"TEST"})),/program_mismatch/);
  assert.deepEqual(await loadWishlistCatalog([1],async()=>undefined),[]);
});
test("rich course finder rows retain school/fee details but cannot revive an expired saved fee", () => {
  const catalog={id:1,name:"Current name",universityId:12,universityName:"TEST",tuitionFee:10000,discountedFee:9000,intakes:"Sep",universityType:"public",enrollmentFee:150};
  const result=wishlistCatalogRow({...programs[0]!,priceValidUntil:"2026-11-29"},catalog,today);
  assert.equal(result.tuitionFee,null);assert.equal(result.discountedFee,null);
  assert.equal(result.enrollmentFee,150);assert.equal(result.intakes,"Sep");assert.equal(result.universityType,"public");
  assert.equal(wishlistCatalogRow({...programs[0]!,tuitionFee:null,discountedFee:500},undefined,today).tuitionFee,500);
});
test("Wishlist shares Course Finder cards, dialogs and PDF generator without student commercial disclosure or spreadsheet export", () => {
  const source=readFileSync(new URL("../src/pages/student/Wishlist.tsx",import.meta.url),"utf8");
  assert.match(source,/<ProgramCard /);assert.match(source,/<ProgramInfoDialog /);assert.match(source,/<ApplyDialog /);
  assert.match(source,/import\("@\/lib\/generateProposalPdf"\)/);
  assert.match(source,/showCommission: false, hideServiceFee: true/);
  assert.doesNotMatch(source,/wishlistCsv|text\/csv|XLSX|writeFile\(/);
});
