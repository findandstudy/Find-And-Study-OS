import { MultiSelectFilter, type MultiSelectOption } from "@/components/admin/MultiSelectFilter";
import { useI18n } from "@/hooks/use-i18n";

export function RecordMultiSelect(props: {
  options: MultiSelectOption[];
  value: string[];
  onChange: (values: string[]) => void;
  placeholder: string;
}) {
  const { t } = useI18n();
  return <MultiSelectFilter
    {...props}
    searchPlaceholder={t("common.search")}
    emptyText={t("common.noResults")}
    selectedText={n => t("common.selectedCount", { n })}
  />;
}
