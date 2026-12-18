import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const statuses: Record<string, string> = {
  DRAFT: "Draft",
  PENDING_APPROVAL: "Pending approval",
  APPROVED: "Approved",
  QUEUED: "Queued",
  PUBLISHED: "Published",
  REJECTED: "Rejected",
  CANCELED: "Cancelled",
  FAILED: "Failed",
  DEAD_LETTER: "Review required",
  RUNNING: "In progress",
  PROCESSING: "In progress",
};
import { collisions } from "./socialChannelPlan";
type Row = {
  slot_conflict?: boolean;
  copy_locale?: string | null;
  account_id: string;
  id: string;
  title: string;
  account_name: string;
  destination_name?: string | null;
  university_name?: string | null;
  program_name?: string | null;
  delivery_blocked?: boolean;
  channel: string | null;
  provider: string;
  status: string;
  scheduled_for: string;
  published_at: string | null;
  time_zone: string;
  last_error_code: string | null;
};
export const currentZone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export function Zone({
  zone,
  change,
  tr,
}: {
  zone: string;
  change: (zone: string) => void;
  tr: boolean;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const zones = [
    ...new Set([
      zone,
      currentZone,
      "UTC",
      "Europe/Istanbul",
      ...Intl.supportedValuesOf("timeZone"),
    ]),
  ];
  return (
    <label className="grid gap-1 text-sm">
      {translateUi(uiLanguage, "Time zone", "Saat dilimi")}
      <select
        className="h-9 min-w-0 max-w-full rounded-md border bg-background px-2"
        value={zone}
        onChange={(e) => change(e.target.value)}
      >
        {zones.map((z) => (
          <option key={z}>{z}</option>
        ))}
      </select>
    </label>
  );
}
const pad = (v: number) => String(v).padStart(2, "0");
function localValue(time: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(time);
  const d = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return d.year + "-" + d.month + "-" + d.day + "T" + d.hour + ":" + d.minute;
}
export function resolveSchedule(value: string, zone: string) {
  const anchor = Date.parse(value + "Z");
  if (!Number.isFinite(anchor)) return null;
  // Verify the wall clock using offsets on both sides of any DST transition.
  const matches = new Set<number>();
  for (const delta of [-86400000, 0, 86400000]) {
    const t = anchor + delta,
      offset = Date.parse(localValue(t, zone) + "Z") - t;
    if (localValue(anchor - offset, zone) === value)
      matches.add(anchor - offset);
  }
  return matches.size === 1 ? new Date([...matches][0]).toISOString() : null;
}
export function Pager({
  page,
  set,
  more,
  tr,
}: {
  page: number;
  set: (n: number) => void;
  more?: boolean;
  tr: boolean;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  if (!page && !more) return null;
  return (
    <div className="my-3 flex flex-wrap items-center justify-end gap-3 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={!page}
        onClick={() => set(page - 1)}
      >
        {translateUi(uiLanguage, "Previous", "Önceki")}
      </Button>
      <span>{page + 1}</span>
      <Button
        variant="outline"
        size="sm"
        disabled={!more}
        onClick={() => set(page + 1)}
      >
        {translateUi(uiLanguage, "Next", "Sonraki")}
      </Button>
    </div>
  );
}
function shift(value: string, n: number) {
  return new Date(Date.parse(value + "T00:00:00Z") + n * 86400000)
    .toISOString()
    .slice(0, 10);
}
function range(value: string, mode: string) {
  const day = new Date(value + "T00:00:00Z");
  if (mode === "week") {
    const from = shift(value, -((day.getUTCDay() + 6) % 7));
    return { from, to: shift(from, 6) };
  }
  const from = value.slice(0, 8) + "01";
  return {
    from,
    to:
      value.slice(0, 8) +
      pad(
        new Date(
          Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0),
        ).getUTCDate(),
      ),
  };
}
export function SocialCalendar({
  scope,
  tr,
  onPlan,
}: {
  scope: string;
  tr: boolean;
  onPlan?: () => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const [zone, setZone] = useState(currentZone),
    [period, setPeriod] = useState("month"),
    [page, setPage] = useState(0);
  const [window, setWindow] = useState(() =>
    range(localValue(Date.now(), zone).slice(0, 10), "month"),
  );
  const params = new URLSearchParams({
    ...window,
    zone,
    limit: "50",
    offset: String(page * 50),
  });
  const events = useQuery<{ data: Row[]; more: boolean }>({
    queryKey: [
      "social-operations",
      "publications",
      scope,
      "calendar",
      params.toString(),
    ],
    queryFn: () => customFetch("/api/social/publications?" + params),
    enabled:
      !!scope && !!window.from && !!window.to && window.to >= window.from,
    retry: false,
  });
  const overlaps = collisions(events.data?.data ?? []);
  const days = new Map<string, Row[]>();
  for (const r of events.data?.data ?? []) {
    const day = localValue(Date.parse(r.scheduled_for), zone).slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  const select = (v: string, mode: string) => {
    setPage(0);
    setPeriod(mode);
    setWindow(range(v || localValue(Date.now(), zone).slice(0, 10), mode));
  };
  const valid = !!window.from && !!window.to && window.to >= window.from;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">
          {translateUi(uiLanguage, "Publishing calendar", "Yayın takvimi")}
        </h2>
        {onPlan && (
          <Button onClick={onPlan}>
            {translateUi(uiLanguage, "Plan publication", "Yayın planla")}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Button
          variant="outline"
          disabled={!valid}
          aria-label={translateUi(uiLanguage,"Previous period","Önceki dönem")}
          onClick={() =>
            select(shift(window.from, -1), period === "week" ? "week" : "month")
          }
        >
          ←
        </Button>
        {["week", "month"].map((mode) => (
          <Button
            variant={period === mode ? "default" : "outline"}
            key={mode}
            onClick={() => select(window.from, mode)}
          >
            {mode === "month"
              ? translateUi(uiLanguage, "Month", "Ay")
              : translateUi(uiLanguage, "Week", "Hafta")}
          </Button>
        ))}
        <Button
          variant="outline"
          disabled={!valid}
          aria-label={translateUi(uiLanguage,"Next period","Sonraki dönem")}
          onClick={() =>
            select(shift(window.to, 1), period === "week" ? "week" : "month")
          }
        >
          →
        </Button>
        {(["from", "to"] as const).map((k) => (
          <label key={k} className="grid gap-1 text-sm">
            {k === "from"
              ? translateUi(uiLanguage, "From", "Başlangıç")
              : translateUi(uiLanguage, "To", "Bitiş")}
            <Input
              type="date"
              value={window[k]}
              onChange={(e) => {
                setWindow({ ...window, [k]: e.target.value });
                setPeriod("range");
                setPage(0);
              }}
            />
          </label>
        ))}
        <Zone
          zone={zone}
          tr={tr}
          change={(z) => {
            setZone(z);
            setPage(0);
          }}
        />
      </div>
      {!valid ? (
        <p role="alert">
          {translateUi(
            uiLanguage,
            "Check dates.",
            "Tarih aralığını kontrol edin.",
          )}
        </p>
      ) : events.isError ? (
        <Button onClick={() => void events.refetch()}>
          {translateUi(uiLanguage, "Retry", "Tekrar dene")}
        </Button>
      ) : events.isPending ? (
        <p role="status">…</p>
      ) : days.size === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {translateUi(
            uiLanguage,
            "No publications in this period.",
            "Bu aralıkta yayın yok.",
          )}
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[...days].map(([date, items]) => (
            <section
              key={date}
              className="min-w-0 rounded-xl border bg-muted/30 p-3"
            >
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {new Date(date + "T12:00:00Z").toLocaleDateString(uiLanguage, {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  timeZone: "UTC",
                })}
              </h3>
              {items.map((r) => (
                <article
                  key={r.id}
                  className="mb-2 space-y-1 rounded-lg border bg-background p-3 text-xs [overflow-wrap:anywhere]"
                >
                  <div className="flex justify-between gap-2 font-medium text-primary">
                    <span>
                      {localValue(Date.parse(r.scheduled_for), zone).slice(-5)}{" "}
                      · {r.channel ?? r.provider} {r.copy_locale}
                    </span>
                    <span>
                      {statuses[r.status]
                        ? translateUi(uiLanguage, statuses[r.status])
                        : r.status}
                    </span>
                  </div>
                  <h4 className="text-sm font-medium">{r.title}</h4>
                  <p>{r.account_name}</p>
                  {(r.slot_conflict ?? overlaps.has(r.id)) && <p className="font-medium text-amber-700">
                    {translateUi(uiLanguage,"Another plan uses this account and time","Aynı hesap ve saatte başka plan var")}
                  </p>}
                  <p className="text-muted-foreground">
                    {[r.destination_name, r.university_name, r.program_name].filter(Boolean).join(" · ")}
                  </p>
                  {r.delivery_blocked && <p className="text-amber-700">
                    {translateUi(uiLanguage, "On hold until prior non-delivery is confirmed.", "Önceki yayının teslim edilmediği doğrulanana kadar beklemede.")}
                  </p>}
                  {r.time_zone !== zone && (
                    <p>
                      {localValue(Date.parse(r.scheduled_for), r.time_zone)} ·{" "}
                      {r.time_zone}
                    </p>
                  )}
                  {r.published_at && (
                    <p>
                      {translateUi(uiLanguage, "Published", "Yayımlandı")} ·{" "}
                      {localValue(Date.parse(r.published_at), zone)}
                    </p>
                  )}
                  {r.last_error_code && (
                    <p className="text-amber-700">{r.last_error_code}</p>
                  )}
                </article>
              ))}
            </section>
          ))}
        </div>
      )}
      <Pager page={page} set={setPage} more={events.data?.more} tr={tr} />
    </section>
  );
}
