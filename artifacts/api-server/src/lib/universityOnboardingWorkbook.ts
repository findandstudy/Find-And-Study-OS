import XLSX from "xlsx";
import { onboardingFieldKey, type Field } from "./universityOnboarding";

const headers = ["Key", "Field", "Scope", "Current", "Proposed", "Source"];
export const reviewSheet = "Onboarding review";
export const identitySheet = "Onboarding identity";
const identity = ["University", "Academic year", "Revision"];

export function appendOnboardingWorkbook(
  book: XLSX.WorkBook,
  scope: { universityId: number; academicYear: number; revision: number },
  fields: Field[],
  proposals: Record<string, { value: string; source: string }>,
) {
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([identity, [scope.universityId, scope.academicYear, scope.revision]]), identitySheet);
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...fields.map(field => [
    field.key, field.type, field.scope, field.current ?? "", proposals[field.key]?.value ?? "", proposals[field.key]?.source ?? "",
  ])]), reviewSheet);
}

export function readOnboardingWorkbook(buffer: Buffer, maxEntries: number) {
  const book = XLSX.read(buffer, { type: "buffer", sheetRows: maxEntries + 2, sheets: [identitySheet, reviewSheet], cellFormula: true });
  const schema = book.Sheets[identitySheet];
  const draft = book.Sheets[reviewSheet];
  if (!schema || !draft) throw new Error("ONBOARDING_WORKBOOK_INVALID");
  function rows(sheet: XLSX.WorkSheet, expected: string[], maximum: number) {
    const range = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"] || "");
    if (range.s.r !== 0 || range.s.c !== 0 || range.e.c !== expected.length - 1 || range.e.r > maximum) throw new Error("ONBOARDING_WORKBOOK_INVALID");
    if (Object.entries(sheet).some(([name, cell]) => !name.startsWith("!") && (cell.f || cell.F || cell.t === "e"))) throw new Error("ONBOARDING_WORKBOOK_INVALID");
    const values = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: true, blankrows: false });
    if (expected.some((value, col) => values[0]?.[col] !== value)) throw new Error("ONBOARDING_WORKBOOK_INVALID");
    return values.slice(1);
  }
  const metadata = rows(schema, identity, 1);
  if (metadata.length !== 1 || metadata[0].some(value => typeof value !== "number" || !Number.isSafeInteger(value))) throw new Error("ONBOARDING_WORKBOOK_INVALID");
  const [universityId, academicYear, revision] = metadata[0] as number[];
  const seen = new Set<string>();
  const answers = rows(draft, headers, maxEntries).flatMap(([rawKey, _field, _scope, _current, proposed, source]) => {
    const key = onboardingFieldKey.parse(rawKey);
    if (seen.has(key) || typeof proposed !== "string" && typeof proposed !== "number" || typeof source !== "string") throw new Error("ONBOARDING_WORKBOOK_INVALID");
    seen.add(key);
    const value = String(proposed).trim();
    return value ? [{ key, value, source: source.trim() }] : [];
  });
  return { universityId, academicYear, revision, answers };
}
