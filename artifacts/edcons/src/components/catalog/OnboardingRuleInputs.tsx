import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export type RuleKind = "academicAdmission" | "sat" | "nationalityExclusions" | "commission";
type Choice = { value: string; label: string };
type ScoreChoice = Choice & { min: number; max: number; step: number };
export type OnboardingChoices = { countries?: Choice[]; grades?: ScoreChoice[]; exams?: ScoreChoice[]; contracts?: Choice[] };
type Translate = (key: string) => string;
type Values = {
  education?: string; grade?: number; scale?: string; languages?: { test: string; overall: number | null }[]; validUntil?: string; conditional?: boolean;
  minimum?: number; codes?: string[]; contractId?: number; rate?: number; deduction?: number;
};
const selectStyle = "h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm";
const educationLabels: Record<string, string> = { high_school: "universityOnboarding.highSchool", bachelor: "universityOnboarding.bachelor", master: "universityOnboarding.master" };
const amount = (value: string) => value === "" ? undefined : Number(value);

function fromAnswer(value: string | null | undefined): Values {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

export function ruleSummary(kind: RuleKind, value: string, choices: OnboardingChoices, t: Translate) {
  const row = fromAnswer(value);
  if (kind === "sat") return row.minimum == null ? "—" : `SAT ≥ ${row.minimum} · ${row.validUntil ?? "—"}`;
  if (kind === "nationalityExclusions") return row.codes?.length ? row.codes.map(code => choices.countries?.find(country => country.value === code)?.label ?? code).join(", ") : t("universityOnboarding.noneExcluded");
  if (kind === "commission") return row.rate == null || row.deduction == null ? `${value}%` : `${row.rate}% × (1 − ${row.deduction}%) = ${Math.round(row.rate * (100 - row.deduction)) / 100}%`;
  return [
    row.education ? t(educationLabels[row.education] ?? "universityOnboarding.academicAdmission") : "",
    row.grade == null ? "" : `${row.grade} / ${row.scale ?? "—"}`,
    ...(row.languages ?? []).map(language => `${choices.exams?.find(exam => exam.value === language.test)?.label ?? language.test} ≥ ${language.overall}`),
    row.validUntil,
  ].filter(Boolean).join(" · ") || "—";
}

export function OnboardingRuleInputs({ kind, value, choices, update, t }: {
  kind: RuleKind; value: string; choices: OnboardingChoices; update: (value: string) => void; t: Translate;
}) {
  const [query, setQuery] = useState("");
  const row = fromAnswer(value);
  const change = (values: Partial<Values>) => update(JSON.stringify({ ...row, ...values }));
  const grade = choices.grades?.find(option => option.value === row.scale);
  const date = <label className="space-y-1 text-sm"><span>{t("universityOnboarding.validUntil")}</span>
    <Input type="date" value={row.validUntil ?? ""} onChange={event => change({ validUntil: event.target.value })} /></label>;
  if (kind === "sat") return <div className="grid gap-3 sm:grid-cols-2"><label className="space-y-1 text-sm"><span>{t("universityOnboarding.sat")}</span>
    <Input type="number" min={400} max={1600} step={10} value={row.minimum ?? ""} onChange={event => change({ minimum: amount(event.target.value) })} /></label>{date}</div>;
  if (kind === "nationalityExclusions") {
    const selected = row.codes ?? [];
    return <div className="space-y-3">
      <Input aria-label={t("common.search")} placeholder={t("common.searchPlaceholder")} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="grid max-h-40 gap-1 overflow-auto rounded-md border p-2 sm:grid-cols-2">
        {choices.countries?.filter(country => `${country.label} ${country.value}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(country =>
          <label key={country.value} className="flex items-start gap-2 px-1 py-1 text-sm"><input type="checkbox" checked={selected.includes(country.value)} onChange={event => change({ codes: event.target.checked ? [...selected, country.value] : selected.filter(code => code !== country.value) })} />{country.label}</label>)}
      </div>
      <div className="flex flex-wrap items-end gap-3">{date}<Button type="button" variant="outline" size="sm" onClick={() => change({ codes: [] })}>{t("universityOnboarding.noneExcluded")}</Button></div>
    </div>;
  }
  if (kind === "commission") return <div className="grid gap-3 sm:grid-cols-2">
    <label className="space-y-1 text-sm sm:col-span-2"><span>{t("universityOnboarding.contract")}</span><select className={selectStyle} value={row.contractId ?? ""} onChange={event => change({ contractId: amount(event.target.value) })}><option value="">—</option>{choices.contracts?.map(contract => <option key={contract.value} value={contract.value}>{contract.label}</option>)}</select></label>
    <label className="space-y-1 text-sm"><span>{t("universityOnboarding.contractRate")} (%)</span><Input type="number" min={0} max={100} step={.01} value={row.rate ?? ""} onChange={event => change({ rate: amount(event.target.value) })} /></label>
    <label className="space-y-1 text-sm"><span>{t("universityOnboarding.deduction")} (%)</span><Input type="number" min={0} max={100} step={.01} value={row.deduction ?? ""} onChange={event => change({ deduction: amount(event.target.value) })} /></label>
    {row.rate != null && row.deduction != null && <p className="text-sm font-medium sm:col-span-2">{t("universityOnboarding.effectiveRate")} · {ruleSummary(kind, value, choices, t)}</p>}
  </div>;
  const languages = row.languages ?? [];
  function updateLanguage(index: number, next: (typeof languages)[number]) {
    change({ languages: languages.map((language, rowIndex) => rowIndex === index ? next : language) });
  }
  return <div className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="space-y-1 text-sm"><span>{t("universityOnboarding.diploma")}</span><select className={selectStyle} value={row.education ?? ""} onChange={event => change({ education: event.target.value, languages, conditional: row.conditional ?? false })}><option value="">—</option>{Object.entries(educationLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label>
      <label className="space-y-1 text-sm"><span>{t("universityOnboarding.gradeScale")}</span><select className={selectStyle} value={row.scale ?? ""} onChange={event => change({ scale: event.target.value, grade: undefined })}><option value="">—</option>{choices.grades?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <label className="space-y-1 text-sm"><span>{t("universityOnboarding.minimumGrade")}</span><Input type="number" min={grade?.min} max={grade?.max} step={grade?.step} disabled={!grade} value={row.grade ?? ""} onChange={event => change({ grade: amount(event.target.value) })} /></label>
      {date}
    </div>
    <div className="space-y-2">
      {languages.map((language, index) => {
        const exam = choices.exams?.find(option => option.value === language.test);
        return <div key={index} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <label className="space-y-1 text-sm"><span>{t("universityOnboarding.languageExam")}</span><select className={selectStyle} value={language.test} onChange={event => updateLanguage(index, { test: event.target.value, overall: null })}><option value="">—</option>{choices.exams?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <label className="space-y-1 text-sm"><span>{t("universityOnboarding.languageMinimum")}</span><Input type="number" min={exam?.min} max={exam?.max} step={exam?.step} disabled={!exam} value={language.overall ?? ""} onChange={event => updateLanguage(index, { ...language, overall: amount(event.target.value) ?? null })} /></label>
          <Button type="button" size="sm" variant="outline" onClick={() => change({ languages: languages.filter((_, rowIndex) => rowIndex !== index) })}>{t("common.remove")}</Button>
        </div>;
      })}
      <Button type="button" size="sm" variant="outline" disabled={languages.length >= 20} onClick={() => change({ languages: [...languages, { test: "", overall: null }] })}>{t("universityOnboarding.addLanguage")}</Button>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={row.conditional ?? false} onChange={event => change({ conditional: event.target.checked })} />{t("universityOnboarding.conditional")}</label>
    </div>
  </div>;
}
