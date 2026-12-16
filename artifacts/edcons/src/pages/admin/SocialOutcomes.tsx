import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { Input } from "@/components/ui/input";
import { Pager } from "./SocialCalendar";

export type OutcomeRow = {
  id: string | null;
  label: string | null;
  leads: number;
  students: number;
  applications: number;
  currency_code: string | null;
  spend_minor: string | null;
  reported_campaign_days: number;
};
export const initialRange = () => ({
  from: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10),
  to: new Date().toISOString().slice(0, 10),
});
export function ReportPeriod({
  range,
  set,
  tr,
}: {
  range: ReturnType<typeof initialRange>;
  set: (range: ReturnType<typeof initialRange>) => void;
  tr: boolean;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 text-sm">
      {(["from", "to"] as const).map((key) => (
        <label key={key} className="grid gap-1">
          {key === "from"
            ? translateUi(uiLanguage, "From", "Başlangıç")
            : translateUi(uiLanguage, "Through", "Bitiş")}{" "}
          · UTC
          <Input
            type="date"
            value={range[key]}
            onChange={(e) => set({ ...range, [key]: e.target.value })}
          />
        </label>
      ))}
      <p className="py-2 text-xs text-muted-foreground">
        {translateUi(
          uiLanguage,
          "Up to 366 days. A dash means data is missing.",
          "En çok 366 gün. Eksik veriler — ile gösterilir.",
        )}
      </p>
    </div>
  );
}
export function spendAmount(code: string, minor: string, language?: string) {
  try {
    const f = new Intl.NumberFormat(language, {
      style: "currency",
      currency: code,
      currencyDisplay: "code",
    });
    return f.format(
      Number(minor) / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2),
    );
  } catch {
    return "—";
  }
}
export function Outcomes({
  tr,
  rows,
  group,
  select,
  page,
  set,
  more,
}: {
  tr: boolean;
  rows: OutcomeRow[];
  group: string;
  select: (key: string) => void;
  page: number;
  set: (n: number) => void;
  more?: boolean;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const labels = [
    ["destination", "Destinasyon", "Destination"],
    ["university", "Üniversite", "University"],
    ["program", "Program", "Program"],
    ["platform", "Platform", "Platform"],
    ["account", "Hesap", "Account"],
    ["publication", "Yayın", "Publication"],
    ["content", "İçerik", "Content"],
    ["campaign", "Kampanya", "Campaign"],
  ];
  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <label className="flex flex-wrap items-center gap-3 font-semibold">
        {translateUi(uiLanguage, "Conversion and cost", "Dönüşüm ve maliyet")}
        <select
          className="rounded-lg border bg-background p-2 text-sm font-normal"
          value={group}
          onChange={(e) => select(e.target.value)}
        >
          {labels.map(([id, t, en]) => (
            <option key={id} value={id}>
              {translateUi(uiLanguage, en, t)}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {translateUi(
          uiLanguage,
          "Current outcomes for first touches in the period. Spend covers only campaign days checked by two people, grouped separately by currency.",
          "Bu aralıkta ilk kez gelen adayların bugünkü durumu. Tutarlar yalnızca iki kişi tarafından kontrol edilen kampanya günlerini kapsar. Para birimleri ayrı gösterilir.",
        )}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-start text-sm">
          <thead>
            <tr>
              {[
                "Group",
                "Leads",
                "Students",
                "Applications",
                "Conversion",
                "Spend",
                "Campaign days",
              ]
                .map((label) => translateUi(uiLanguage, label))
                .map((x) => (
                  <th
                    scope="col"
                    key={x}
                    className="px-3 py-2 text-start font-medium"
                  >
                    {x}
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t">
                <td className="px-3 py-2">
                  {r.label ||
                    translateUi(uiLanguage, "Unassigned", "Eşleşmemiş")}{" "}
                  {r.id && (
                    <small className="text-muted-foreground">
                      {" "}
                      · {r.id.slice(-8)}
                    </small>
                  )}
                </td>
                {[
                  r.leads,
                  r.students,
                  r.applications,
                  r.leads
                    ? (r.students / r.leads).toLocaleString(uiLanguage, {
                        style: "percent",
                        maximumFractionDigits: 1,
                      })
                    : "—",
                  r.currency_code && r.spend_minor != null
                    ? spendAmount(r.currency_code, r.spend_minor, uiLanguage)
                    : "—",
                  r.reported_campaign_days || "—",
                ].map((n, k) => (
                  <td
                    key={k}
                    className="whitespace-nowrap px-3 py-2 tabular-nums"
                  >
                    {n}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="py-4 text-center text-sm">
          {translateUi(
            uiLanguage,
            "No records in this period.",
            "Bu dönemde kayıt yok.",
          )}
        </p>
      )}
      <Pager tr={tr} page={page} set={set} more={more} />
    </section>
  );
}
