import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

type Country = { code: string; name: string };
type Translate = (key: string, params?: Record<string, string | number>) => string;

// MENA and CIS are navigation groups. Continental placement follows UN M49.
const regions = {
  mena: "AE BH DZ EG IL IQ IR JO KW LB LY MA OM PS QA SA SY TN YE",
  cis: "AM AZ BY KG KZ MD RU TJ TM UZ",
  "142": "AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE",
  "002": "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW IO KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TF TG TN TZ UG YT ZA ZM ZW",
  "150": "AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK",
  "019": "AG AI AR AW BB BL BM BO BQ BR BS BV BZ CA CL CO CR CU CW DM DO EC FK GD GF GL GP GS GT GY HN HT JM KN KY LC MF MQ MS MX NI PA PE PM PR PY SR SV SX TC TT US UY VC VE VG VI",
  "009": "AS AU CC CK CX FJ FM GU HM KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS",
};
const regionOrder = ["mena", "cis", "142", "002", "150", "019", "009"] as const;
const groupByCode = new Map(regionOrder.slice().reverse().flatMap(region => regions[region].split(" ").map(code => [code, region] as const)));
const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

export function PartnerNationalityPicker({ countries, selected, onChange, locale, t, disabled }: {
  countries: Country[]; selected: string[]; onChange: (codes: string[]) => void; locale: string; t: Translate; disabled: boolean;
}) {
  const [group, setGroup] = useState<string>("mena");
  const [search, setSearch] = useState("");
  const { items, groups } = useMemo(() => {
    const names = new Intl.DisplayNames(locale, { type: "region" });
    const items = countries.map(country => ({ ...country, label: names.of(country.code) || country.name,
      group: groupByCode.get(country.code) ?? "other" })).sort((a, b) => a.label.localeCompare(b.label, locale));
    const groups = [...regionOrder, "other"].flatMap(id => {
      const options = items.filter(item => item.group === id);
      if (!options.length) return [];
      const label = id === "mena" ? "MENA" : id === "cis" ? t("partnerIntake.cis") : id === "other" ? t("docTypes.other") : names.of(id) || id;
      return [{ id, label, options }];
    });
    return { items, groups };
  }, [countries, locale, t]);
  const active = groups.find(item => item.id === group) ?? groups[0];
  const picked = new Set(selected);
  const query = normalize(search.trim());
  const displayed = query ? items.filter(item => normalize(`${item.label} ${item.name} ${item.code}`).includes(query)) : active?.options ?? [];
  const allInRegion = Boolean(active?.options.length && active.options.every(item => picked.has(item.code)));
  function toggleRegion() {
    for (const { code } of active?.options ?? []) {
      if (allInRegion) picked.delete(code);
      else picked.add(code);
    }
    onChange([...picked]);
  }
  return <div className="space-y-3 overflow-hidden rounded-xl border bg-muted/30 p-3">
    <label className="relative block"><Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
      <Input className="bg-background ps-9" aria-label={t("partnerIntake.findCountry")} placeholder={t("partnerIntake.findCountry")} value={search}
        disabled={disabled} onChange={event => setSearch(event.target.value)} /></label>
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("partnerIntake.regions")}>
      {groups.map(item => <Button key={item.id} type="button" size="sm" variant={item.id === active?.id && !query ? "default" : "outline"}
        aria-pressed={item.id === active?.id && !query} disabled={disabled} onClick={() => { setGroup(item.id); setSearch(""); }}>
        {item.label} <span className="tabular-nums opacity-75">{item.options.filter(option => picked.has(option.code)).length}/{item.options.length}</span>
      </Button>)}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-sm">
      <span role="status">{t("partnerIntake.selectedCount", { count: picked.size })}</span>
      {!query && active && <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={toggleRegion}>
        {allInRegion ? t("partnerIntake.clearRegion") : t("partnerIntake.selectRegion")}
      </Button>}
    </div>
    <div className="grid max-h-56 grid-cols-1 gap-px overflow-y-auto rounded-lg border bg-background p-1 sm:grid-cols-2">
      {displayed.map(item => <label key={item.code} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
        <Checkbox checked={picked.has(item.code)} disabled={disabled} onCheckedChange={checked => {
          if (checked === true) picked.add(item.code); else picked.delete(item.code);
          onChange([...picked]);
        }} />
        <span className="break-words">{item.label}</span><span className="ms-auto text-xs text-muted-foreground">{item.code}</span>
      </label>)}
      {!displayed.length && <p className="p-2 text-sm text-muted-foreground">{t("partnerIntake.noCountries")}</p>}
    </div>
  </div>;
}
