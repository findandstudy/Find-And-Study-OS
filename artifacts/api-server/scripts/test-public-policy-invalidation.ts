import assert from "node:assert/strict";
import test from "node:test";
import { db, settingsTable, catalogOptionsTable } from "@workspace/db";
import { getPublicCatalogPolicy, clearPublicCatalogPolicyCache } from "../src/lib/publicCatalogQueryPolicy";

test("an invalidated public catalogue read cannot republish the old visibility rules", async t => {
  let stale = true;
  let reads = 0;
  let churn = false;
  let unblock!: () => void;
  const pending = new Promise<void>(resolve => { unblock = resolve; });
  t.mock.method(db, "select", () => ({ from(table: unknown) {
    if (table === catalogOptionsTable) return { where: async () => [{ value: "Private", metadata: {} }] };
    assert.equal(table, settingsTable);
    return { limit: async () => {
      reads++;
      const countries = stale ? ["Turkey", "Canada"] : ["Turkey"];
      if (stale) await pending;
      if (churn) clearPublicCatalogPolicyCache();
      return [{allowedCountries:countries, allowedUniversityTypes:["Private"], countryRules:{}}];
    }};
  }}));
  clearPublicCatalogPolicyCache();
  t.after(clearPublicCatalogPolicyCache);
  const old = getPublicCatalogPolicy();
  stale = false;
  clearPublicCatalogPolicyCache();
  assert.deepEqual((await getPublicCatalogPolicy()).allowedCountries, ["Turkey"]);
  unblock();
  assert.deepEqual((await old).allowedCountries, ["Turkey"]);
  const count = reads;
  assert.deepEqual((await getPublicCatalogPolicy()).allowedCountries, ["Turkey"]);
  assert.equal(reads, count);
  clearPublicCatalogPolicyCache();
  churn = true;
  await assert.rejects(getPublicCatalogPolicy(), /PUBLIC_CATALOG_POLICY_CHANGED/);
  assert.equal(reads - count, 3);
  churn = false;
  assert.deepEqual((await getPublicCatalogPolicy()).allowedCountries, ["Turkey"]);
});
