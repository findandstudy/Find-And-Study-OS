import { db, settingsTable } from "@workspace/db";
import { businessDate } from "@workspace/i18n";

export type YearDetail = { year: number; startDate: string; endDate: string };

export function normalizeYears(raw: unknown): YearDetail[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(item => {
      if (typeof item === "number" && Number.isFinite(item)) {
        const y = Math.trunc(item);
        return { year: y, startDate: `${y}-01-01`, endDate: `${y}-12-31` };
      }
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const y = typeof obj.year === "number" ? obj.year : parseInt(String(obj.year), 10);
        if (!Number.isFinite(y)) return null;
        const startDate = typeof obj.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj.startDate)
          ? obj.startDate
          : `${y}-01-01`;
        const endDate = typeof obj.endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj.endDate)
          ? obj.endDate
          : `${y}-12-31`;
        return { year: Math.trunc(y), startDate, endDate };
      }
      return null;
    })
    .filter((x): x is YearDetail => x !== null)
    .sort((a, b) => a.year - b.year);
}

let cache: { ts: number; details: YearDetail[] } | null = null;
let generation = 0;
const TTL_MS = 30_000;

type SeasonReader = Pick<typeof db, "select">;

export async function getYearDetails(reader: SeasonReader = db): Promise<YearDetail[]> {
  const now = Date.now();
  if (reader === db && cache && now - cache.ts < TTL_MS) return structuredClone(cache.details);
  const started = generation;
  const [row] = await reader.select({ availableYears: settingsTable.availableYears }).from(settingsTable);
  const details = normalizeYears(row?.availableYears ?? null);
  // Never cache settings from an uncommitted write transaction.
  if (reader === db && started === generation) cache = { ts: now, details: structuredClone(details) };
  return details;
}

export function invalidateSeasonCache() {
  generation++;
  cache = null;
}

export function activeSeason(details: YearDetail[], today = businessDate()): string {
  const match = details.find(d => d.startDate <= today && today <= d.endDate);
  return match ? String(match.year) : today.slice(0, 4);
}

export async function getCurrentSeason(reader: SeasonReader = db): Promise<string> {
  return activeSeason(await getYearDetails(reader));
}

export function isSeason(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}$/.test(value);
}

// Preserve intentionally selected historical years, even after the settings list changes.
export async function resolveRecordSeason(selected: unknown, source?: string | null, reader: SeasonReader = db) {
  if (selected != null && selected !== "") {
    if (!isSeason(selected)) throw Object.assign(new Error("Invalid season"), { status: 400 });
    return selected;
  }
  return isSeason(source) ? source : getCurrentSeason(reader);
}
