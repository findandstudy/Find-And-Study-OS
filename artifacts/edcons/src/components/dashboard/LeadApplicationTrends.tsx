import React, { useId, useState } from "react";

export type GrowthPoint = { start: string; leads: number; applications: number };
export type GrowthRange = "daily" | "weekly" | "monthly" | "yearly";
export type GrowthTrend = { date: string; from: string; through: string; buckets: GrowthPoint[] };
export const TREND_COLORS = { leads: "#e5233b", applications: "#2563eb" };

export function summarizeGrowth(data: GrowthPoint[]) {
  return data.reduce((sum, row) => ({ leads: sum.leads + row.leads, applications: sum.applications + row.applications }), { leads: 0, applications: 0 });
}

type Labels = { leads: string; applications: string; records: string; share: string; counts: string; viewData: string; date: string; empty: string };
export function LeadApplicationTrends({ data, lang, range, labels }: { data: GrowthPoint[]; lang: string; range: GrowthRange; labels: Labels }) {
  const [selected, setSelected] = useState<number | null>(null);
  const id = useId();
  const totals = summarizeGrowth(data);
  const total = totals.leads + totals.applications;
  const number = new Intl.NumberFormat(lang);
  const percent = new Intl.NumberFormat(lang, { style: "percent", maximumFractionDigits: 1 });
  const series = ["leads", "applications"] as const;
  const spansYears = range === "yearly" && data.some(row => row.start.slice(0, 4) !== data[0]?.start.slice(0, 4));
  const dateFormat = new Intl.DateTimeFormat(lang, {
    timeZone: "UTC",
    ...(range === "daily" ? { hour: "numeric" } : range === "yearly"
      ? { month: "short", ...(spansYears ? { year: "numeric" } : {}) }
      : { month: "short", day: "numeric" }),
  });
  // Bucket labels are reporting-calendar times, without a browser timezone conversion.
  const bucketLabel = (start: string) => dateFormat.format(new Date(`${start}Z`));
  const maximum = Math.max(1, ...data.flatMap(row => [row.leads, row.applications]));
  const active = selected === null ? null : data[selected];
  const tickInterval = Math.max(1, Math.ceil(data.length / 6));

  return <div className="min-w-0 space-y-5" data-testid="lead-application-trends">
    <div className="flex flex-col items-center gap-3">
      <svg viewBox="0 0 220 220" className="h-[184px] w-[184px] shrink-0" role="img" aria-labelledby={`${id}-title ${id}-description`}>
        <title id={`${id}-title`}>{labels.share}</title>
        <desc id={`${id}-description`}>{series.map(key => `${labels[key]}: ${number.format(totals[key])}`).join("; ")}</desc>
        {series.map((key, index) => {
          const radius = index === 0 ? 94 : 72;
          const circumference = 2 * Math.PI * radius;
          return <g key={key} fill="none" strokeWidth="13">
            <circle cx="110" cy="110" r={radius} stroke="currentColor" className="text-muted/70" />
            {totals[key] > 0 && <circle cx="110" cy="110" r={radius} stroke={TREND_COLORS[key]} strokeDasharray={`${circumference * totals[key] / total} ${circumference}`} transform="rotate(-90 110 110)" />}
          </g>;
        })}
        <text x="110" y="107" textAnchor="middle" fill="currentColor" className="fill-foreground" fontSize={number.format(total).length > 7 ? 20 : 30} fontWeight="700">{number.format(total)}</text>
        <text x="110" y="130" textAnchor="middle" className="fill-muted-foreground" fontSize="11">{labels.records}</text>
      </svg>
    </div>
    <div className="grid grid-cols-2 gap-2">
      {series.map(key => <div key={key} className="min-w-0 rounded-xl border border-border/60 bg-secondary/20 p-3">
        <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground"><span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: TREND_COLORS[key] }} /><span className="break-words">{labels[key]}</span></div>
        <div className="text-xl font-bold tabular-nums [overflow-wrap:anywhere]">{number.format(totals[key])}</div>
        <div className="text-xs tabular-nums text-muted-foreground">{percent.format(total ? totals[key] / total : 0)}</div>
      </div>)}
    </div>
    {total === 0 && <p role="status" className="text-sm text-muted-foreground">{labels.empty}</p>}
    <details className="border-t border-border/60 pt-4">
      <summary className="w-fit cursor-pointer rounded-sm text-xs font-semibold text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{labels.counts}</summary>
      <div dir="ltr" className="mt-3 grid h-[108px] gap-1" style={{ gridTemplateColumns: `repeat(${Math.max(1, data.length)}, minmax(0, 1fr))` }}>
        {data.map((row, index) => <button key={row.start} type="button" className="group flex min-w-0 flex-col justify-end rounded-md px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onMouseEnter={() => setSelected(index)} onMouseLeave={() => setSelected(null)} onFocus={() => setSelected(index)} onBlur={() => setSelected(null)} onClick={() => setSelected(index)} aria-label={`${bucketLabel(row.start)}: ${labels.leads} ${number.format(row.leads)}, ${labels.applications} ${number.format(row.applications)}`}>
          <span className="flex h-[84px] w-full items-end justify-center gap-0.5 border-b border-border" aria-hidden="true">
            {series.map(key => <span key={key} className="w-1/2 max-w-3 rounded-t-sm" style={{ backgroundColor: TREND_COLORS[key], height: row[key] ? `${Math.max(2, row[key] / maximum * 100)}%` : 0 }} />)}
          </span>
          <span className="mt-1 w-full truncate text-center text-[9px] text-muted-foreground" aria-hidden="true">{index % tickInterval === 0 || index === data.length - 1 ? bucketLabel(row.start) : "\u00a0"}</span>
        </button>)}
      </div>
      <p className="mt-2 min-h-8 text-xs leading-4 text-muted-foreground" aria-live="polite">{active ? `${bucketLabel(active.start)} · ${labels.leads}: ${number.format(active.leads)} · ${labels.applications}: ${number.format(active.applications)}` : "\u00a0"}</p>
    </details>
    <details className="text-xs">
      <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{labels.viewData}</summary>
      <div className="mt-3 overflow-x-auto"><table className="w-full text-start tabular-nums"><caption className="sr-only">{labels.counts}</caption><thead><tr>{[labels.date, labels.leads, labels.applications].map(label => <th key={label} scope="col" className="px-1 py-2 text-start font-medium">{label}</th>)}</tr></thead><tbody>{data.map(row => <tr key={row.start} className="border-t border-border/50"><th scope="row" className="px-1 py-2 text-start font-normal">{bucketLabel(row.start)}</th><td className="px-1 py-2">{number.format(row.leads)}</td><td className="px-1 py-2">{number.format(row.applications)}</td></tr>)}</tbody></table></div>
    </details>
  </div>;
}
