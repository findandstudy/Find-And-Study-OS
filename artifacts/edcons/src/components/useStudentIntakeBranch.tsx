import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@/hooks/use-i18n";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

// Manual intake by central administrators requires a deliberate selection.
// Staff and agency scope is resolved by the server, never by a hidden default.
export function useStudentIntakeBranch(user: { id: number; role: string } | null | undefined, open: boolean) {
  const { t } = useI18n();
  const { lang } = useUiLanguage();
  const id = useId();
  const [value, setValue] = useState("");
  const required = user?.role === "super_admin";
  const branches = useQuery({
    queryKey: ["student-intake-branches", user?.id],
    enabled: open && required,
    queryFn: async ({ signal }) => {
      const response = await fetch(`${BASE_URL}/api/branches?archived=0`, { credentials: "include", signal });
      if (!response.ok) throw new Error("Branch list unavailable");
      const body: { data: Array<{ id: number; name: string }> } = await response.json();
      return body.data;
    },
  });
  const options = branches.isError ? [] : (branches.data ?? []);
  const selected = options.find(option => String(option.id) === value);
  const field = required && (
    <div className="min-w-0 space-y-1.5 sm:col-span-2">
      <label className="text-sm font-medium" htmlFor={id}>{t("reporting.branch")} *</label>
      <Select value={selected ? value : ""} onValueChange={setValue} disabled={!options.length}>
        <SelectTrigger id={id} className="rounded-xl h-9" aria-required="true">
          <SelectValue placeholder={branches.isLoading ? translateUi(lang, "Loading...") : t("staffAgents.selectBranches")} />
        </SelectTrigger>
        <SelectContent>
          {options.map(b => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
        </SelectContent>
      </Select>
      {!branches.isLoading && !options.length && (
        <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
          {t("staffAgents.noBranches")}
          <Button type="button" variant="outline" size="sm" onClick={() => void branches.refetch()}>{t("reporting.retry")}</Button>
        </div>
      )}
    </div>
  );
  return {
    field, valid: !required || !!selected, reset: () => setValue(""),
    payload: required && selected ? { branchId: selected.id } : {},
  };
}
