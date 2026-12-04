import assert from "node:assert/strict";
import { test } from "node:test";
import { filterUniversityCityOptions } from "../src/lib/universityCitySearch";

const choices = ["Bad Munstereifel", "Garching bei Munchen", "Munich", "Potsdam"].map(name => ({ label: name, value: name }));

test("Finds the canonical Munich record by its English, German and Turkish names", () => {
  for (const query of ["munich", "München", "Munchen", " Münih "]) {
    assert.equal(filterUniversityCityOptions(choices, query, "DE")[0]?.value, "Munich");
  }
});

test("Ranks an exact city ahead of substring matches and preserves the selected catalog spelling", () => {
  const choices = ["Neu Potsdam", "Potsdamer Platz", "Potsdam"].map(name => ({ label: name, value: name }));
  assert.deepEqual(filterUniversityCityOptions(choices, " potsdam ", "DE").map(o => o.value), [
    "Potsdam", "Potsdamer Platz", "Neu Potsdam",
  ]);
});

test("Keeps Munich aliases Germany-specific and leaves the full list available without a search", () => {
  assert.deepEqual(filterUniversityCityOptions(choices, "Münih", "US"), []);
  assert.equal(filterUniversityCityOptions(choices, "  ", "DE"), choices);
  assert.deepEqual(filterUniversityCityOptions(choices, "Potsdam", "DE").map(o => o.value), ["Potsdam"]);
});
