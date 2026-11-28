import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { publishedVisaVersion, type VisaCatalog } from "@workspace/api-zod";
import {
  emptyVisaCatalog, previewVisaPreparation, publishVisaRecord, saveVisaDraft,
} from "../src/lib/visaPreparation/catalog";
import { createVisaWorkbook, prepareVisaWorkbook, visaTestWorkbook } from "../src/lib/visaPreparation/workbook";

const now = new Date("2026-11-28T09:00:00Z");
const today = now.toISOString().slice(0, 10);
const routeCode = "TEST-EDUCATION";
const sourceCode = "TEST-SOURCE";
const instructions = {
  code: "TEST-INSTRUCTIONS" as const, language: "en", tone: "Plain", format: "checklist" as const, directions: "",
};
const fixture = visaTestWorkbook(now);
function imported(catalog: VisaCatalog = emptyVisaCatalog()) {
  const result = prepareVisaWorkbook(fixture, catalog, 0);
  assert.equal(result.preview.canImport, true);
  for (const route of result.routes) saveVisaDraft(catalog.routes, route, 101, now.toISOString());
  for (const source of result.sources) saveVisaDraft(catalog.sources, source, 101, now.toISOString());
  return catalog;
}
function approval(catalog: VisaCatalog) {
  saveVisaDraft(catalog.instructions, instructions, 101, now.toISOString());
  publishVisaRecord(catalog, "instructions", instructions.code, 102, now.toISOString());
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
  assert.deepEqual(first.preview.rows.map(({ sheet, row, action }) => [sheet, row, action]),
    [["Rotalar", 2, "new"], ["Kaynaklar", 2, "new"], ["Belgeler", 2, "new"], ["Süreç Adımları", 2, "new"]]);
  const state = imported();
  const exported = createVisaWorkbook(JSON.parse(JSON.stringify(state)));
  const repeat = prepareVisaWorkbook(exported, state, 1);
  assert.equal(repeat.preview.canImport, true);
  assert.ok(repeat.preview.rows.every((row) => row.action === "unchanged"));
  assert.notEqual(prepareVisaWorkbook(exported, state, 2).preview.hash, repeat.preview.hash);
  const blank = prepareVisaWorkbook(createVisaWorkbook(empty), empty, 0);
  assert.deepEqual(blank.preview.rows, []);
  const excelDates = editWorkbook((workbook) => {
    workbook.Sheets.Kaynaklar!.F2 = { t: "n", v: Math.round((now.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000), z: "dd/mm/yyyy" };
  });
  assert.equal(prepareVisaWorkbook(excelDates, empty, 0).sources[0]?.checkedOn, today);
});

test("workbook shows separate conflict, invalid data, and broken reference rows", () => {
  const invalid = editWorkbook((workbook) => {
    const source = workbook.Sheets.Kaynaklar!;
    XLSX.utils.sheet_add_aoa(source, [["TEST-SOURCE", routeCode, "TEST duplicate", "https://example.invalid/test",
      "Synthetic text only", today, "2026-12-10", "false"]], { origin: "A3" });
    workbook.Sheets.Belgeler!.F2 = { t: "s", v: "TEST-OTHER" };
    workbook.Sheets.Rotalar!.C2 = { t: "s", v: "?" };
  });
  const result = prepareVisaWorkbook(invalid, imported(), 1).preview;
  assert.equal(result.canImport, false);
  assert.ok(result.rows.some((row) => row.sheet === "Rotalar" && row.row === 2 && row.action === "error"));
  assert.ok(result.rows.some((row) => row.sheet === "Kaynaklar" && row.row === 3 && row.action === "conflict"));
  assert.ok(result.rows.some((row) => row.sheet === "Belgeler" && row.row === 2 && row.action === "error"));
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
  assert.equal(publishedVisaVersion(state.routes[routeCode])?.data.name, "TEST education");
  const duplicate = editWorkbook((workbook) => {
    workbook.Sheets.Rotalar!.A2 = { t: "s", v: "TEST-SAME-SCOPE" };
  });
  assert.ok(prepareVisaWorkbook(duplicate, state, 2).preview.rows.some((row) => row.issue === "route_conflict"));
});

test("only an independent reviewer can publish, and all required rules must have an approved current source", () => {
  const state = imported();
  assert.throws(() => previewVisaPreparation(state, routeCode, "complete", today), /unapproved/);
  assert.throws(() => publishVisaRecord(state, "sources", sourceCode, 101, now.toISOString()), /independent_reviewer/);
  assert.throws(() => publishVisaRecord(state, "routes", routeCode, 102, now.toISOString()), /invalid_source/);
  approval(state);
  assert.equal(previewVisaPreparation(state, routeCode, "complete", today).complete, true);
  assert.equal(previewVisaPreparation(state, routeCode, "missing", today).complete, false);
  assert.equal(previewVisaPreparation(state, routeCode, "unresolved", today).complete, false);
});

test("expired, superseded, wrong-scope and conflicting sources block the test preview", () => {
  const state = imported();
  approval(state);
  const active = publishedVisaVersion(state.sources[sourceCode])!;
  assert.throws(() => previewVisaPreparation(state, routeCode, "complete", "2026-12-29"), /review_due/);
  const snapshot = structuredClone(state);
  publishedVisaVersion(snapshot.sources[sourceCode])!.data.validThrough = "2026-11-27";
  assert.throws(() => previewVisaPreparation(snapshot, routeCode, "complete", today), /invalid_source/);
  publishedVisaVersion(snapshot.sources[sourceCode])!.data = { ...active.data, conflict: true };
  assert.throws(() => previewVisaPreparation(snapshot, routeCode, "complete", today), /invalid_source/);
  saveVisaDraft(state.sources, { ...active.data, conflict: true }, 103, now.toISOString());
  assert.throws(() => previewVisaPreparation(state, routeCode, "complete", today), /invalid_source/);
  assert.equal(publishedVisaVersion(state.sources[sourceCode])?.version, 1);
  const draft = { ...active.data, text: "Second synthetic source revision" };
  saveVisaDraft(state.sources, draft, 103, now.toISOString());
  assert.equal(previewVisaPreparation(state, routeCode, "complete", today).routeVersion, 1);
  publishVisaRecord(state, "sources", sourceCode, 102, now.toISOString());
  assert.throws(() => previewVisaPreparation(state, routeCode, "complete", today), /source_changed/);
  const original = publishedVisaVersion(state.routes[routeCode])!.data;
  saveVisaDraft(state.routes, { ...original, consularRegion: "TEST-OTHER" }, 101, now.toISOString());
  assert.throws(() => publishVisaRecord(state, "routes", routeCode, 102, now.toISOString()), /invalid_source/);
});

test("unsupported file and formula cells are rejected before commit", () => {
  assert.throws(() => prepareVisaWorkbook(Buffer.from("not an xlsx"), emptyVisaCatalog(), 0), /invalid_workbook/);
  const formula = editWorkbook((workbook) => {
    workbook.Sheets.Rotalar!.B2 = { t: "n", f: "1+1", v: 2 };
  });
  const preview = prepareVisaWorkbook(formula, emptyVisaCatalog(), 0).preview;
  assert.equal(preview.canImport, false);
  assert.equal(preview.rows[0]?.issue, "formula");
});
