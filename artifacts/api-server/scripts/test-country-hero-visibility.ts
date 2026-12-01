import test from "node:test";
import assert from "node:assert/strict";
import { readCountryHeroVisibility } from "../src/lib/countryHeroVisibility";
test("country hero preference accepts only booleans and preserves omitted updates", () => {
  assert.equal(readCountryHeroVisibility(true), true);
  assert.equal(readCountryHeroVisibility(false), false);
  assert.equal(readCountryHeroVisibility(undefined), undefined);
  for (const value of ["false", "true", 0, 1, null, [], {}, ""]) assert.throws(() => readCountryHeroVisibility(value));
});
