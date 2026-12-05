import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { applicantSearchCopy } from "../src/lib/applicantSearchCopy";

test("server-rendered widget and SPA share the same 23 nationality messages", async () => {
  const directory = new URL("../../edcons/src/lib/i18n/translations/", import.meta.url);
  const files = (await readdir(directory)).filter(file => file.endsWith(".json"));
  assert.equal(files.length, 23);
  for (const file of files) {
    const copy = JSON.parse(await readFile(new URL(file, directory), "utf8"));
    assert.deepEqual(applicantSearchCopy(file.slice(0, -5)), copy.applicantSearch, file);
  }
  for (const invalid of ["constructor", "__proto__", "not-a-locale"])
    assert.deepEqual(applicantSearchCopy(invalid), applicantSearchCopy("en"));
});
