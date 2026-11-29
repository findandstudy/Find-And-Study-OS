import { useId, useMemo } from "react";
import { getCountries } from "react-phone-number-input";
import { useI18n } from "@/hooks/use-i18n";
import { Label } from "@/components/ui/label";
export function useVisaCountryNames() {
  const { lang } = useI18n();
  const names = useMemo(
    () => new Intl.DisplayNames([lang], { type: "region" }),
    [lang],
  );
  return (code: string) => {
    try {
      return names.of(code) || code;
    } catch {
      return code;
    }
  };
}
export function VisaCountrySelect({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId(),
    { t } = useI18n(),
    name = useVisaCountryNames();
  const options = getCountries()
    .map((value) => ({ value, label: name(value) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        disabled={disabled}
        className="h-9 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-ring disabled:opacity-60"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{t("common.select")}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
