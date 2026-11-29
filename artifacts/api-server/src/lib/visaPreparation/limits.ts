import { visaEditableData, type VisaCatalog } from "@workspace/api-zod";
// Shared import/export/catalog budgets. Finite bounds remain for untrusted input.
export const VISA_MAX_ROWS = 20_000;
export const VISA_MAX_RECORDS = 2_000;
export const VISA_MAX_CATALOG_BYTES = 4 * 1024 * 1024;
export const VISA_MAX_WORKBOOK_BYTES = 8 * 1024 * 1024;
export const VISA_MAX_EXPANDED_BYTES = 48 * 1024 * 1024;
export function visaCatalogRows(catalog: VisaCatalog): number {
  return (
    Object.keys(catalog.destinations ?? {}).length +
    Object.values(catalog.sources).reduce(
      (n, record) =>
        n + 1 + (visaEditableData(record).additionalRouteCodes?.length ?? 0),
      0,
    ) +
    Object.values(catalog.routes).reduce((n, record) => {
      const route = visaEditableData(record);
      return n + 1 + route.requirements.length + route.steps.length;
    }, 0)
  );
}
