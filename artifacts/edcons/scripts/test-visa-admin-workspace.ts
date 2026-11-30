import assert from "node:assert/strict";
import { visaSourceMaintenance } from "../src/components/visa-preparation/visaAdminSummary";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import type { VisaCatalogResponse, VisaRoute } from "@workspace/api-zod";
import { visaDestinationSummary } from "../src/components/visa-preparation/visaAdminSummary";
const route: VisaRoute = {
  code: "TEST-ROUTE",
  name: "TEST route",
  nationality: "PK",
  residence: "PK",
  applicationCountry: "PK",
  destination: "TR",
  visaType: "TEST education",
  consularRegion: "",
  reviewOn: "2026-12-01",
  requirements: [],
  steps: [],
};
function fixture(): VisaCatalogResponse {
  return {
    availableDestinations: [
      { country: "CA", name: "Canada", institutions: 1, programs: 2 },
      { country: "TR", name: "Türkiye", institutions: 2, programs: 3 },
    ],
    revision: 0,
    actorId: 1,
    canPublish: false,
    catalog: {
      routes: {},
      sources: {},
      instructions: {},
      destinations: {
        CA: {
          data: { country: "CA", name: "Canada", notes: "TEST", paused: false },
          history: [],
          updatedAt: "2026-11-29",
          updatedBy: 1,
        },
      },
    },
    sourceChecks: {},
    activeSourceChecks: {},
  };
}

test("source maintenance preserves active and draft impacts without changing approval or dates",()=>{
  const current=fixture(),today='2026-11-30';
  const data={code:'TEST-SOURCE',routeCode:'TEST-ROUTE',institution:'TEST authority',url:'https://authority.example.invalid',text:'TEST source evidence',checkedOn:today,validThrough:'2026-12-20',conflict:false};
  current.catalog.sources[data.code]={activeVersion:2,versions:[{version:2,data,publishedBy:2,publishedAt:today}],draft:{data:{...data,routeCode:'TEST-SECOND'},editors:[1],savedAt:today}};
  current.catalog.routes[route.code]={activeVersion:1,versions:[{version:1,data:route,sourceVersions:{'TEST-SOURCE':1},publishedBy:2,publishedAt:today}]};
  current.catalog.routes['TEST-SECOND']={versions:[],draft:{data:{...route,code:'TEST-SECOND'},editors:[1],savedAt:today}};
  const before=JSON.stringify(current),rows=visaSourceMaintenance(current,today);
  assert.equal(rows.length,1);assert.deepEqual(rows[0]?.routes,['TEST-ROUTE','TEST-SECOND']);
  assert.deepEqual(rows[0]?.changedPins,['TEST-ROUTE']);assert.equal(rows[0]?.urgent,true);
  assert.equal(JSON.stringify(current),before);
});
test("current sources outside review horizon stay out; same-day and upcoming checks remain visible",()=>{
  const current=fixture(),data={code:'TEST-SOURCE',routeCode:'TEST-ROUTE',institution:'TEST authority',url:'https://authority.example.invalid',text:'TEST source evidence',checkedOn:'2026-11-30',validThrough:'2026-12-20',conflict:false};
  current.catalog.sources[data.code]={activeVersion:1,versions:[{version:1,data,publishedBy:2,publishedAt:'2026-11-30'}]};
  assert.equal(visaSourceMaintenance(current,'2026-11-30').length,0);
  data.validThrough='2026-12-06';assert.equal(visaSourceMaintenance(current,'2026-11-30')[0]?.urgent,false);
  assert.equal(visaSourceMaintenance(current,'2026-12-01')[0]?.urgent,true);
});
test("registry country with no approved routes is never presented as ready", () => {
  const current = fixture();
  assert.equal(visaDestinationSummary(current, "2026-11-29")[0]?.approved, 0);
});
test("draft scope changes do not move approved coverage; pausing removes eligibility only", () => {
  const current = fixture();
  current.catalog.routes[route.code] = {
    activeVersion: 1,
    versions: [
      { version: 1, data: route, publishedBy: 2, publishedAt: "2026-11-29" },
    ],
    draft: {
      data: { ...route, destination: "CA" },
      editors: [1],
      savedAt: "2026-11-29",
    },
  };
  current.activeSourceChecks![route.code] = [];
  current.sourceChecks[route.code] = ["invalid_source"];
  let rows = visaDestinationSummary(current, "2026-11-29");
  assert.equal(rows.find((r) => r.country === "TR")?.approved, 1);
  assert.equal(rows.find((r) => r.country === "CA")?.approved, 0);
  current.catalog.destinations!.TR = {
    data: { country: "TR", name: "Türkiye", notes: "TEST", paused: true },
    history: [],
    updatedAt: "2026-11-29",
    updatedBy: 1,
  };
  rows = visaDestinationSummary(current, "2026-11-29");
  assert.equal(rows.find((r) => r.country === "TR")?.approved, 0);
  assert.equal(current.catalog.routes[route.code]?.activeVersion, 1);
});
test("all visa admin messages exist in every locale with no English fallback", () => {
  const dir = new URL("../src/lib/i18n/translations/", import.meta.url);
  const en = JSON.parse(
    readFileSync(new URL("en.json", dir), "utf8"),
  ).visaAdmin;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const pack = JSON.parse(readFileSync(new URL(file, dir), "utf8")).visaAdmin;
    assert.deepEqual(Object.keys(pack).sort(), Object.keys(en).sort(), file);
    for (const [key, value] of Object.entries(pack)) {
      assert.equal(typeof value, "string");
      assert.ok(String(value).trim(), file + key);
      if (file !== "en.json" && !(file === "fr.json" && key === "destinations"))
        assert.notEqual(value, en[key], file + key);
    }
  }
});

test("catalog availability is independent of visa readiness and preserves inactive history", () => {
  const current = fixture();
  current.availableDestinations = [];
  const rows = visaDestinationSummary(current, "2026-11-29");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.availability, undefined);
  assert.equal(current.catalog.destinations?.CA?.data.name, "Canada");
  current.availableDestinations = [
    { country: "TR", name: "Türkiye", institutions: 2, programs: 8 },
  ];
  const active = visaDestinationSummary(current, "2026-11-29").filter(
    (row) => row.availability,
  );
  assert.equal(active.length, 1);
  assert.equal(active[0]?.country, "TR");
  assert.equal(active[0]?.availability?.programs, 8);
  assert.equal(active[0]?.approved, 0);
});

test("portal lifecycle copy has complete translated keys in all supported locales", () => {
  const dir = new URL("../src/lib/i18n/translations/", import.meta.url);
  const english = JSON.parse(
    readFileSync(new URL("en.json", dir), "utf8"),
  ).visaWorkflow;
  const required = [
    "awaitingAssessment",
    "explainRequirement",
    "criticalIncomplete",
    "evidenceChanged",
    "uploadTestHint",
    "withdrawConsent",
  ];
  for (const file of readdirSync(dir).filter((file) =>
    file.endsWith(".json"),
  )) {
    const pack = JSON.parse(
      readFileSync(new URL(file, dir), "utf8"),
    ).visaWorkflow;
    assert.deepEqual(
      Object.keys(pack).sort(),
      Object.keys(english).sort(),
      file,
    );
    for (const key of required) {
      assert.ok(pack[key]?.trim(), file + key);
      if (file !== "en.json")
        assert.notEqual(pack[key], english[key], file + key);
    }
  }
});
