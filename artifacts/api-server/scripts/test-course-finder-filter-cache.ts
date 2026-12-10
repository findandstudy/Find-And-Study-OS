import test from "node:test";
import assert from "node:assert/strict";
import { courseFinderFilterCacheKey, parseCourseFinderFilters } from "../src/lib/courseFinderFilterCache";

test("filter cache key is stable and follows the server filter order", () => {
  assert.equal(
    courseFinderFilterCacheKey({
      language: "English",
      country: "Turkey",
      level: "Bachelor",
      enrollmentFee: "with",
    }),
    "country=Turkey&level=Bachelor&language=English&enrollmentFee=with",
  );
});

test("filter cache key ignores unknown query parameters", () => {
  assert.equal(
    courseFinderFilterCacheKey({
      country: "Turkey",
      ignored: "must-not-fragment-cache",
    }),
    "country=Turkey",
  );
});

test("filter cache key trims values and escapes separators", () => {
  assert.equal(
    courseFinderFilterCacheKey({
      search: "  Law & Business  ",
      city: "",
    }),
    "search=Law%20%26%20Business",
  );
});

test("cache keys distinguish long filter values while keeping keys bounded", () => {
  const shared = "x".repeat(400);
  assert.match(courseFinderFilterCacheKey({ search: shared + "a" }), /^search=#[0-9a-f]{64}$/);
  assert.notEqual(courseFinderFilterCacheKey({ search: shared + "a" }), courseFinderFilterCacheKey({ search: shared + "b" }));
});

test("normalizes equivalent list filters and literal search", () => {
  const parsed = parseCourseFinderFilters({ country: [" Türkiye ", "Germany,Türkiye"], universityId: ["12", "4"], search: " Law & Business " });
  assert.deepEqual(parsed, { country: "Germany,Türkiye", universityId: "12,4", search: "Law & Business" });
  assert.deepEqual(parsed, parseCourseFinderFilters({ country: "Türkiye,Germany", universityId: "4,12", search: "Law & Business" }));
});

test("invalid filter shapes and out-of-range catalogue IDs fail validation", () => {
  for (const input of [{ search: ["math", "science"] }, { city: { name: "Istanbul" } }, { programId: "2147483648" }, { universityId: "12,NaN" }, { search: "x".repeat(1001) }]) {
    assert.equal(parseCourseFinderFilters(input), null);
  }
});

test("the medicine and dentistry collection is a separate, public filter", () => {
  const query = { scope: "public", publicCollection: "medicine-dentistry", country: "Turkey" };
  assert.deepEqual(parseCourseFinderFilters(query), query);
  assert.notEqual(courseFinderFilterCacheKey(query), courseFinderFilterCacheKey({ country: "Turkey" }));
  assert.equal(parseCourseFinderFilters({ publicCollection: query.publicCollection }), null);
  assert.equal(parseCourseFinderFilters({ ...query, publicCollection: "other" }), null);
  assert.equal(parseCourseFinderFilters({ ...query, publicCollection: [query.publicCollection] }), null);
});
