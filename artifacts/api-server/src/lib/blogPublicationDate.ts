/** Convert the JSON publication timestamp to Drizzle's Date value at the write boundary. */
export function blogPublicationDate(value: unknown): Date | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error("Invalid publication date");
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid publication date");
  return date;
}
