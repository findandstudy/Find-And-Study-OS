export const BUSINESS_TIME_ZONE = "Europe/Istanbul";
export type ActivityRange = "daily" | "weekly" | "monthly" | "yearly";

const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", hourCycle: "h23", minute: "2-digit", second: "2-digit",
});

function clock(instant: Date) {
  return Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
}

export function businessDate(instant = new Date()): string {
  const { year, month, day } = clock(instant);
  return `${year}-${month}-${day}`;
}

// Treat the input as a calendar date, not a timestamp in the browser's time zone.
// Resolve each boundary independently so historical offset changes are respected.
export function businessMidnight(date: string, days = 0): Date {
  const target = new Date(date + "T00:00:00Z");
  target.setUTCDate(target.getUTCDate() + days);
  let instant = target;
  for (let i = 0; i < 3; i++) {
    const { year, month, day, hour, minute, second } = clock(instant);
    const local = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
    const correction = target.getTime() - local;
    if (correction === 0) break;
    instant = new Date(instant.getTime() + correction);
  }
  return instant;
}

/** Calendar to date, or the last seven dates including today. The end is exclusive. */
export function activityWindow(range: ActivityRange, today = businessDate()) {
  const start = range === "yearly" ? today.slice(0, 4) + "-01-01"
    : range === "monthly" ? today.slice(0, 7) + "-01" : today;
  return { from: businessMidnight(start, range === "weekly" ? -6 : 0), to: businessMidnight(today, 1) };
}
