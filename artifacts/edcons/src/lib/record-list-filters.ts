export function encodeRecordListFilters(filters: Record<string, string[]>): string | undefined {
  const active = Object.entries(filters).filter(([, values]) => values.length > 0);
  if (active.length === 0) return undefined;
  return JSON.stringify(Object.fromEntries(active.map(([key, values]) => [key, [...values].sort()])));
}

// Retain the existing per-user setting and its single-value defaults.
export function assignmentFilterValues(saved: string): string[] {
  return saved.split(",").filter(value =>
    ["mine", "unassigned", "mine_unassigned"].includes(value) || (/^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2_147_483_647));
}

export function saveAssignmentFilter(values: string[]): string {
  return values.join(",") || "all";
}
