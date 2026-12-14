import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { publishedVisaVersion, type VisaCatalog } from "@workspace/api-zod";
import {
  emptyVisaCatalog,
  previewVisaPreparation,
  publishVisaRecord,
  saveVisaDraft,
  saveVisaDestination,
} from "../src/lib/visaPreparation/catalog";
import {
  createVisaWorkbook,
  prepareVisaWorkbook,
  visaTestWorkbook,
} from "../src/lib/visaPreparation/workbook";

const now = new Date("2026-11-28T09:00:00Z");
const today = now.toISOString().slice(0, 10);
const routeCode = "TEST-EDUCATION";
const sourceCode = "TEST-SOURCE";
const instructions = {
  code: "TEST-INSTRUCTIONS" as const,
  language: "en",
  tone: "Plain",
  format: "checklist" as const,
  directions: "",
};
const fixture = visaTestWorkbook(now);
function imported(catalog: VisaCatalog = emptyVisaCatalog()) {
  const result = prepareVisaWorkbook(fixture, catalog, 0);
  assert.equal(result.preview.canImport, true);
  for (const route of result.routes)
    saveVisaDraft(catalog.routes, route, 101, now.toISOString());
  for (const source of result.sources)
    saveVisaDraft(catalog.sources, source, 101, now.toISOString());
  return catalog;
}
test("publishing requires intact editor history and an independent positive account", () => {
  const state = imported();
  const draft = state.sources[sourceCode]!.draft!;
  const when = now.toISOString();
  for (const invalid of [0, -1, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => saveVisaDraft(state.sources, draft.data, invalid, when), /invalid_editor/);
    assert.throws(() => publishVisaRecord(state, "sources", sourceCode, invalid, when), /invalid_editor/);
  }
  for (const invalid of [[], [101, 0], [102, 101]]) {
    draft.editors = invalid;
    assert.throws(() => publishVisaRecord(state, "sources", sourceCode, 102, when), /independent_reviewer/);
    assert.equal(state.sources[sourceCode]!.versions.length, 0);
  }
  draft.editors = [101];
  publishVisaRecord(state, "sources", sourceCode, 102, when);
  assert.equal(state.sources[sourceCode]!.versions.length, 1);
});
function approval(catalog: VisaCatalog) {
  saveVisaDraft(catalog.instructions, instructions, 101, now.toISOString());
  publishVisaRecord(
    catalog,
    "instructions",
    instructions.code,
    102,
    now.toISOString(),
  );
  publishVisaRecord(catalog, "sources", sourceCode, 102, now.toISOString());
  publishVisaRecord(catalog, "routes", routeCode, 102, now.toISOString());
}
function editWorkbook(edit: (workbook: XLSX.WorkBook) => void) {
  const workbook = XLSX.read(fixture, { type: "buffer" });
  edit(workbook);
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
}

test("XLSX template has real data sheets and row numbers; export and reimport are idempotent", () => {
  const empty = emptyVisaCatalog();
  const first = prepareVisaWorkbook(fixture, empty, 0);
  assert.deepEqual(
    first.preview.rows.map(({ sheet, row, action }) => [sheet, row, action]),
    [
      ["Rotalar", 2, "new"],
      ["Kaynaklar", 2, "new"],
      ["Belgeler", 2, "new"],
      ["Süreç Adımları", 2, "new"],
    ],
  );
  const state = imported();
  const exported = createVisaWorkbook(JSON.parse(JSON.stringify(state)));
  const repeat = prepareVisaWorkbook(exported, state, 1);
  assert.equal(repeat.preview.canImport, true);
  assert.ok(repeat.preview.rows.every((row) => row.action === "unchanged"));
  const grouped = structuredClone(state);
  const groupedRoute = Object.values(grouped.routes)[0]!;
  const content = groupedRoute.draft?.data ?? groupedRoute.versions.at(-1)!.data;
  content.requirements[0]!.topic = "financeSponsorship";
  const groupedRoundTrip = prepareVisaWorkbook(createVisaWorkbook(grouped), grouped, 1);
  assert.ok(groupedRoundTrip.preview.rows.every(row => row.action === "unchanged"));
  assert.notEqual(
    prepareVisaWorkbook(exported, state, 2).preview.hash,
    repeat.preview.hash,
  );
  const blank = prepareVisaWorkbook(createVisaWorkbook(empty), empty, 0);
  assert.deepEqual(blank.preview.rows, []);
  const excelDates = editWorkbook((workbook) => {
    workbook.Sheets.Kaynaklar!.F2 = {
      t: "n",
      v: Math.round((now.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000),
      z: "dd/mm/yyyy",
    };
  });
  assert.equal(
    prepareVisaWorkbook(excelDates, empty, 0).sources[0]?.checkedOn,
    today,
  );
});

test("workbook shows separate conflict, invalid data, and broken reference rows", () => {
  const invalid = editWorkbook((workbook) => {
    const source = workbook.Sheets.Kaynaklar!;
    XLSX.utils.sheet_add_aoa(
      source,
      [
        [
          "TEST-SOURCE",
          routeCode,
          "TEST duplicate",
          "https://example.invalid/test",
          "Synthetic text only",
          today,
          "2026-12-10",
          "false",
        ],
      ],
      { origin: "A3" },
    );
    workbook.Sheets.Belgeler!.F2 = { t: "s", v: "TEST-OTHER" };
    workbook.Sheets.Rotalar!.C2 = { t: "s", v: "?" };
  });
  const result = prepareVisaWorkbook(invalid, imported(), 1).preview;
  assert.equal(result.canImport, false);
  assert.ok(
    result.rows.some(
      (row) =>
        row.sheet === "Rotalar" && row.row === 2 && row.action === "error",
    ),
  );
  assert.ok(
    result.rows.some(
      (row) =>
        row.sheet === "Kaynaklar" && row.row === 3 && row.action === "conflict",
    ),
  );
  assert.ok(
    result.rows.some(
      (row) =>
        row.sheet === "Belgeler" && row.row === 2 && row.action === "error",
    ),
  );
});

test("workbook changes remain drafts, including a scope conflict with a different route code", () => {
  const state = imported();
  approval(state);
  const change = editWorkbook((workbook) => {
    workbook.Sheets.Rotalar!.B2 = { t: "s", v: "TEST updated title" };
  });
  const result = prepareVisaWorkbook(change, state, 1);
  assert.equal(result.preview.rows[0]?.action, "updated");
  saveVisaDraft(state.routes, result.routes[0]!, 101, now.toISOString());
  assert.equal(state.routes[routeCode]?.draft?.data.name, "TEST updated title");
  assert.equal(
    publishedVisaVersion(state.routes[routeCode])?.data.name,
    "TEST education",
  );
  const duplicate = editWorkbook((workbook) => {
    workbook.Sheets.Rotalar!.A2 = { t: "s", v: "TEST-SAME-SCOPE" };
  });
  assert.ok(
    prepareVisaWorkbook(duplicate, state, 2).preview.rows.some(
      (row) => row.issue === "route_conflict",
    ),
  );
});

test("only an independent reviewer can publish, and all required rules must have an approved current source", () => {
  const state = imported();
  assert.throws(
    () => previewVisaPreparation(state, routeCode, "complete", today),
    /unapproved/,
  );
  assert.throws(
    () =>
      publishVisaRecord(state, "sources", sourceCode, 101, now.toISOString()),
    /independent_reviewer/,
  );
  assert.throws(
    () => publishVisaRecord(state, "routes", routeCode, 102, now.toISOString()),
    /invalid_source/,
  );
  approval(state);
  assert.equal(
    previewVisaPreparation(state, routeCode, "complete", today).complete,
    true,
  );
  assert.equal(
    previewVisaPreparation(state, routeCode, "missing", today).complete,
    false,
  );
  assert.equal(
    previewVisaPreparation(state, routeCode, "unresolved", today).complete,
    false,
  );
});

test("expired, superseded, wrong-scope and conflicting sources block the test preview", () => {
  const state = imported();
  approval(state);
  const active = publishedVisaVersion(state.sources[sourceCode])!;
  assert.throws(
    () => previewVisaPreparation(state, routeCode, "complete", "2026-12-29"),
    /review_due/,
  );
  const snapshot = structuredClone(state);
  publishedVisaVersion(snapshot.sources[sourceCode])!.data.validThrough =
    "2026-11-27";
  assert.throws(
    () => previewVisaPreparation(snapshot, routeCode, "complete", today),
    /invalid_source/,
  );
  publishedVisaVersion(snapshot.sources[sourceCode])!.data = {
    ...active.data,
    conflict: true,
  };
  assert.throws(
    () => previewVisaPreparation(snapshot, routeCode, "complete", today),
    /invalid_source/,
  );
  saveVisaDraft(
    state.sources,
    { ...active.data, conflict: true },
    103,
    now.toISOString(),
  );
  assert.throws(
    () => previewVisaPreparation(state, routeCode, "complete", today),
    /invalid_source/,
  );
  assert.equal(publishedVisaVersion(state.sources[sourceCode])?.version, 1);
  const draft = { ...active.data, text: "Second synthetic source revision" };
  saveVisaDraft(state.sources, draft, 103, now.toISOString());
  assert.equal(
    previewVisaPreparation(state, routeCode, "complete", today).routeVersion,
    1,
  );
  publishVisaRecord(state, "sources", sourceCode, 102, now.toISOString());
  assert.throws(
    () => previewVisaPreparation(state, routeCode, "complete", today),
    /source_changed/,
  );
  const original = publishedVisaVersion(state.routes[routeCode])!.data;
  saveVisaDraft(
    state.routes,
    { ...original, consularRegion: "TEST-OTHER" },
    101,
    now.toISOString(),
  );
  assert.throws(
    () => publishVisaRecord(state, "routes", routeCode, 102, now.toISOString()),
    /invalid_source/,
  );
});

test("unsupported file and formula cells are rejected before commit", () => {
  assert.throws(
    () =>
      prepareVisaWorkbook(Buffer.from("not an xlsx"), emptyVisaCatalog(), 0),
    /invalid_workbook/,
  );
  const formula = editWorkbook((workbook) => {
    workbook.Sheets.Rotalar!.B2 = { t: "n", f: "1+1", v: 2 };
  });
  const preview = prepareVisaWorkbook(formula, emptyVisaCatalog(), 0).preview;
  assert.equal(preview.canImport, false);
  assert.equal(preview.rows[0]?.issue, "formula");
});

test("destination registry is idempotent, keeps metadata history and cannot approve routes", () => {
  const state = imported();
  const entry = {
    country: "TR",
    name: "Türkiye",
    notes: "TEST metadata",
    paused: false,
  };
  assert.equal(saveVisaDestination(state, entry, 101, now.toISOString()), true);
  assert.equal(
    saveVisaDestination(state, entry, 102, now.toISOString()),
    false,
  );
  assert.equal(state.destinations?.TR?.history.length, 0);
  assert.throws(
    () => previewVisaPreparation(state, routeCode, "complete", today),
    /unapproved/,
  );
  approval(state);
  assert.equal(
    previewVisaPreparation(state, routeCode, "complete", today).complete,
    true,
  );
  saveVisaDestination(
    state,
    { ...entry, paused: true },
    102,
    now.toISOString(),
  );
  assert.equal(state.destinations?.TR?.history.length, 1);
  assert.deepEqual(state.destinations?.TR?.history[0]?.data, entry);
  assert.throws(
    () => previewVisaPreparation(state, routeCode, "complete", today),
    /destination_paused/,
  );
  assert.equal(publishedVisaVersion(state.routes[routeCode])?.version, 1);
  saveVisaDestination(state, entry, 102, now.toISOString());
  assert.equal(
    previewVisaPreparation(state, routeCode, "complete", today).complete,
    true,
  );
});

test("authorized providers require official authorization before publication; old sources retain compatibility", () => {
  const state = imported();
  const source = state.sources[sourceCode]!.draft!.data;
  saveVisaDraft(
    state.sources,
    { ...source, authorityType: "authorized_provider" },
    101,
    now.toISOString(),
  );
  assert.throws(
    () =>
      publishVisaRecord(state, "sources", sourceCode, 102, now.toISOString()),
    /invalid_source/,
  );
  saveVisaDraft(
    state.sources,
    {
      ...source,
      authorityType: "authorized_provider",
      authorizationUrl: "https://example.invalid/official-authorization",
    },
    101,
    now.toISOString(),
  );
  approval(state);
  assert.equal(
    previewVisaPreparation(state, routeCode, "complete", today).complete,
    true,
  );
});

test("destination sheet and authority metadata roundtrip without duplicates; legacy workbooks preserve metadata", () => {
  const state = imported();
  saveVisaDestination(
    state,
    { country: "TR", name: "Türkiye", notes: "TEST", paused: false },
    101,
    now.toISOString(),
  );
  const src = state.sources[sourceCode]!.draft!.data;
  saveVisaDraft(
    state.sources,
    {
      ...src,
      authorityType: "authorized_provider",
      authorizationUrl: "https://example.invalid/authorization",
    },
    101,
    now.toISOString(),
  );
  const exported = createVisaWorkbook(state),
    repeat = prepareVisaWorkbook(exported, state, 1);
  assert.ok(repeat.preview.rows.every((row) => row.action === "unchanged"));
  assert.equal(repeat.destinations[0]?.country, "TR");
  const legacy = XLSX.read(fixture, { type: "buffer" });
  delete legacy.Sheets.Destinasyonlar;
  legacy.SheetNames = legacy.SheetNames.filter(
    (name) => name !== "Destinasyonlar",
  );
  legacy.Sheets.Kaynaklar = XLSX.utils.aoa_to_sheet(
    XLSX.utils
      .sheet_to_json<
        string[]
      >(legacy.Sheets.Kaynaklar!, { header: 1, defval: "" })
      .map((row) => row.slice(0, 8)),
  );
  const plan = prepareVisaWorkbook(
    XLSX.write(legacy, { type: "buffer", bookType: "xlsx" }),
    state,
    2,
  );
  assert.equal(plan.preview.canImport, true);
  assert.equal(plan.destinations.length, 0);
  assert.equal(plan.sources[0]?.authorityType, "authorized_provider");
  assert.equal(
    plan.sources[0]?.authorizationUrl,
    "https://example.invalid/authorization",
  );
  const invalid = XLSX.read(exported, { type: "buffer" });
  XLSX.utils.sheet_add_aoa(
    invalid.Sheets.Destinasyonlar!,
    [
      ["TR", "Duplicate", "", "false"],
      ["ZZZ", "Invalid", "", "false"],
    ],
    { origin: "A3" },
  );
  const preview = prepareVisaWorkbook(
    XLSX.write(invalid, { type: "buffer", bookType: "xlsx" }),
    state,
    3,
  ).preview;
  assert.equal(preview.canImport, false);
  assert.ok(
    preview.rows.some(
      (row) =>
        row.sheet === "Destinasyonlar" &&
        row.row === 3 &&
        row.action === "conflict",
    ),
  );
  assert.ok(
    preview.rows.some(
      (row) =>
        row.sheet === "Destinasyonlar" &&
        row.row === 4 &&
        row.action === "error",
    ),
  );
});

test("shared source requires explicit reviewed scope for each route and pins every consumer", () => {
  const state = imported();
  const original = structuredClone(state.routes[routeCode]!.draft!.data);
  const second = { ...original, code: "TEST-SECOND", nationality: "MN" };
  saveVisaDraft(state.routes, second, 101, now.toISOString());
  const source = structuredClone(state.sources[sourceCode]!.draft!.data);
  saveVisaDraft(
    state.sources,
    { ...source, additionalRouteCodes: [second.code] },
    101,
    now.toISOString(),
  );
  approval(state);
  publishVisaRecord(state, "routes", second.code, 102, now.toISOString());
  assert(
    previewVisaPreparation(state, second.code, "complete", today).complete,
  );
  assert.equal(
    publishedVisaVersion(state.sources[sourceCode])!.routeScopes?.[
      second.code
    ] !== undefined,
    true,
  );
  const wrong = structuredClone(state);
  wrong.routes[second.code]!.versions[0]!.data.residence = "US";
  assert.throws(
    () => previewVisaPreparation(wrong, second.code, "complete", today),
    /invalid_source/,
  );
  const unbound = structuredClone(state);
  unbound.sources[sourceCode]!.versions[0]!.data.additionalRouteCodes = [];
  assert.throws(
    () => previewVisaPreparation(unbound, second.code, "complete", today),
    /invalid_source/,
  );
  const frozen = JSON.stringify(state.sources[sourceCode]!.versions);
  saveVisaDraft(
    state.sources,
    {
      ...source,
      additionalRouteCodes: [second.code],
      text: "Updated official source",
    },
    101,
    now.toISOString(),
  );
  assert.equal(JSON.stringify(state.sources[sourceCode]!.versions), frozen);
  publishVisaRecord(state, "sources", sourceCode, 102, now.toISOString());
  for (const code of [routeCode, second.code])
    assert.throws(
      () => previewVisaPreparation(state, code, "complete", today),
      /source_changed/,
    );
});

test("shared source workbook roundtrip and old ten-column import preserve links and PDFs", () => {
  const state = imported();
  const route = {
    ...structuredClone(state.routes[routeCode]!.draft!.data),
    code: "TEST-SECOND",
    nationality: "MN",
  };
  saveVisaDraft(state.routes, route, 101, now.toISOString());
  const source = {
    ...state.sources[sourceCode]!.draft!.data,
    additionalRouteCodes: [route.code],
    pdf: { id: "test-id", hash: "test-hash", name: "TEST.pdf" },
  };
  saveVisaDraft(state.sources, source, 101, now.toISOString());
  const bytes = createVisaWorkbook(state);
  const roundtrip = prepareVisaWorkbook(bytes, state, 1);
  assert(roundtrip.preview.canImport);
  assert(roundtrip.preview.rows.every((row) => row.action === "unchanged"));
  const workbook = XLSX.read(bytes, { type: "buffer" });
  const sheet = workbook.Sheets.Kaynaklar!;
  delete sheet.K1;
  delete sheet.K2;
  sheet["!ref"] = "A1:J2";
  const legacy = prepareVisaWorkbook(
    XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
    state,
    1,
  );
  assert(legacy.preview.canImport);
  assert.deepEqual(legacy.sources[0]!.additionalRouteCodes, [route.code]);
  assert.deepEqual(legacy.sources[0]!.pdf, source.pdf);
  sheet.K1 = { t: "s", v: "AdditionalRouteCodes" };
  sheet.K2 = { t: "s", v: "TEST-UNKNOWN" };
  sheet["!ref"] = "A1:K2";
  const invalid = prepareVisaWorkbook(
    XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
    state,
    1,
  );
  assert(!invalid.preview.canImport);
  assert(invalid.preview.rows.some((row) => row.issue === "unknown_route"));
});

test("more than 1000 data rows export and reimport without truncation or copies", () => {
  const state = imported();
  const original = state.routes[routeCode]!.draft!.data;
  for (let i = 0; i < 600; i++)
    saveVisaDraft(
      state.routes,
      {
        ...structuredClone(original),
        code: "TEST-BULK-" + i,
        consularRegion: "TEST region " + i,
      },
      101,
      now.toISOString(),
    );
  saveVisaDraft(
    state.sources,
    {
      ...state.sources[sourceCode]!.draft!.data,
      additionalRouteCodes: Object.keys(state.routes)
        .filter((code) => code !== routeCode)
        .sort(),
    },
    101,
    now.toISOString(),
  );
  const repeat = prepareVisaWorkbook(createVisaWorkbook(state), state, 2);
  assert.equal(repeat.preview.rows.length, 2404);
  assert(repeat.preview.canImport);
  assert(repeat.preview.rows.every((row) => row.action === "unchanged"));
});

test("workbook row budget remains bounded and aggregate overflow is rejected", () => {
  const workbook = XLSX.read(fixture, { type: "buffer" });
  workbook.Sheets.Belgeler!["!ref"] = "A1:F20002";
  assert.throws(() =>
    prepareVisaWorkbook(
      XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
      emptyVisaCatalog(),
      0,
    ),
  );
  const state = imported();
  const original = state.routes[routeCode]!.draft!.data;
  for (let i = 0; i < 101; i++)
    saveVisaDraft(
      state.routes,
      {
        ...structuredClone(original),
        code: "TEST-LIMIT-" + i,
        consularRegion: "TEST " + i,
        requirements: Array.from({ length: 100 }, (_, j) => ({
          ...original.requirements[0]!,
          code: "TEST-DOC-" + j,
        })),
        steps: Array.from({ length: 100 }, (_, j) => ({
          ...original.steps[0]!,
          position: j + 1,
        })),
      },
      101,
      now.toISOString(),
    );
  assert.throws(() => createVisaWorkbook(state), /catalog_limit/);
});

test("normalized source bindings avoid Excel cell length limits and reject duplicate links", () => {
  const state = imported();
  const original = state.routes[routeCode]!.draft!.data;
  const codes = Array.from(
    { length: 1200 },
    (_, i) => "TEST-SCOPE-" + String(i).padStart(25, "0"),
  ).sort();
  for (const code of codes)
    saveVisaDraft(
      state.routes,
      { ...structuredClone(original), code, consularRegion: code },
      101,
      now.toISOString(),
    );
  saveVisaDraft(
    state.sources,
    { ...state.sources[sourceCode]!.draft!.data, additionalRouteCodes: codes },
    101,
    now.toISOString(),
  );
  assert(codes.join(",").length > 32767);
  const bytes = createVisaWorkbook(state);
  const workbook = XLSX.read(bytes, { type: "buffer" });
  assert.equal(workbook.Sheets.Kaynaklar!.K2?.v, "");
  assert.equal(
    XLSX.utils.sheet_to_json(workbook.Sheets["Kaynak Bağlantıları"]!).length,
    1200,
  );
  const repeat = prepareVisaWorkbook(bytes, state, 1);
  assert(repeat.preview.canImport);
  assert(repeat.preview.rows.every((row) => row.action === "unchanged"));
  XLSX.utils.sheet_add_aoa(
    workbook.Sheets["Kaynak Bağlantıları"]!,
    [[sourceCode, codes[0]]],
    { origin: "A1202" },
  );
  const invalid = prepareVisaWorkbook(
    XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
    state,
    1,
  );
  assert(!invalid.preview.canImport);
  assert.equal(
    invalid.preview.rows.filter(
      (row) => row.sheet === "Kaynak Bağlantıları" && row.action === "conflict",
    ).length,
    2,
  );
});
