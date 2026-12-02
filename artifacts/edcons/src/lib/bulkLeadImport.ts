export const LEAD_BULK_IMPORT_BATCH_SIZE = 200;

/** Sequential requests preserve ordering and stop immediately on transport failure. */
export async function importLeadBatches<T>(
  records: T[],
  send: (batch: T[]) => Promise<{ success: number; errors?: unknown[] }>,
  accepted: (count: number, totals: { success: number; errors: number }) => void = () => {},
): Promise<{ success: number; errors: number }> {
  let success = 0, errors = 0;
  for (let offset = 0; offset < records.length; offset += LEAD_BULK_IMPORT_BATCH_SIZE) {
    const batch = records.slice(offset, offset + LEAD_BULK_IMPORT_BATCH_SIZE);
    const result = await send(batch);
    success += result.success;
    errors += result.errors?.length || 0;
    accepted(offset + batch.length, { success, errors });
  }
  return { success, errors };
}
