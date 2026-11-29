import assert from "node:assert/strict";
import test from "node:test";
import { pickLatestRegistrationTemplates } from "./agentApplicationPolicy";

test("newer Campus and Dorm templates cannot displace ordinary onboarding", () => {
  const languages = ["en", "tr", "ar", "ru", "fr"];
  const rows = languages.flatMap((language, i) => [
    { id: 10+i, name: "Agency Agreement", entityType: "company", language, version: 10 },
    { id: 20+i, name: "Individual - Turkey", entityType: "individual", language, version: 10 },
    { id: 30+i, name: "Campus Ambassador - Turkey", entityType: "individual", language, version: 10, publishedAt: "2026-11-29" },
    { id: 40+i, name: "Dorm Booking", entityType: "company", language, version: 11 },
    { id: 50+i, name: "Legacy standard agreement", entityType: "company", language, version: 7 },
  ]);
  const chosen = pickLatestRegistrationTemplates(rows);
  assert.equal(chosen.length, 10);
  for (const [i, language] of languages.entries()) {
    assert.equal(chosen.find(row => row.entityType === "individual" && row.language === language)?.id, 20+i);
    assert.equal(chosen.find(row => row.entityType === "company" && row.language === language)?.id, 10+i);
  }
});
