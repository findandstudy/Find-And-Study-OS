import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
export type LibraryRow = {
  id: number;
  name: string;
  category: string;
  language?: string;
  isActive: boolean;
  content?: string;
  approvalStatus?: string | null;
  versions?: {
    status: string;
    subject: string;
    content: string;
    language: string;
  }[];
};
export function useTemplateLibraryTools<T extends LibraryRow>(rows: T[]) {
  const [query, setQuery] = useState(""),
    [category, setCategory] = useState("all"),
    [status, setStatus] = useState("all"),
    [language, setLanguage] = useState("all"),
    [page, setPage] = useState(0),
    [selected, setSelected] = useState<Set<number>>(new Set());
  const identity = [query, category, status, language].join("\0");
  useEffect(() => {
    setPage(0);
    setSelected(new Set());
  }, [identity]);
  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        const versions = r.versions ?? [];
        const needle = query.trim().toLocaleLowerCase();
        return (
          (category === "all" || r.category === category) &&
          (language === "all" ||
            r.language === language ||
            versions.some((v) => v.language === language)) &&
          (status === "all" ||
            (status === "active"
              ? r.isActive
              : status === "inactive"
                ? !r.isActive
                : versions.some((v) => v.status === status) ||
                  r.approvalStatus?.toLowerCase() === status)) &&
          (!needle ||
            [
              r.name,
              r.content ?? "",
              ...versions.flatMap((v) => [v.subject, v.content]),
            ].some((s) => s.toLocaleLowerCase().includes(needle)))
        );
      }),
    [rows, identity],
  );
  const pages = Math.max(1, Math.ceil(filtered.length / 12));
  const safePage = Math.min(page, pages - 1);
  const visible = filtered.slice(safePage * 12, safePage * 12 + 12);
  const selectedRows = filtered.filter((r) => selected.has(r.id));
  const toggle = (id: number) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else if (next.size < 200) next.add(id);
      return next;
    });
  const clear = () => setSelected(new Set<number>());
  const exportSelected = () => {
    const blob = new Blob([JSON.stringify(selectedRows, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "templates.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return {
    query,
    setQuery,
    category,
    setCategory,
    status,
    setStatus,
    language,
    setLanguage,
    page: safePage,
    setPage,
    pages,
    visible,
    filtered,
    selectedRows,
    toggle,
    clear,
    exportSelected,
    selected,
    selectPage: () => setSelected(new Set(visible.map((r) => r.id))),
    categories: [...new Set(rows.map((r) => r.category))].sort(),
    languages: [
      ...new Set(
        rows.flatMap((r) => [
          r.language ?? "",
          ...(r.versions ?? []).map((v) => v.language),
        ]),
      ),
    ]
      .filter(Boolean)
      .sort(),
  };
}
export function TemplateLibraryTools({
  tools,
  children,
  versioned = false,
  official = false,
}: {
  tools: ReturnType<typeof useTemplateLibraryTools>;
  children?: React.ReactNode;
  versioned?: boolean;
  official?: boolean;
}) {
  const { lang } = useUiLanguage();
  const copy = (en: string, tr: string) => translateUi(lang, en, tr);
  return (
    <div className="space-y-3" data-testid="template-library-tools">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            aria-label={copy("Search templates", "Şablon ara")}
            placeholder={copy("Search templates", "Şablon ara")}
            value={tools.query}
            onChange={(e) => tools.setQuery(e.target.value)}
            className="ps-9"
          />
        </div>
        <select
          aria-label={copy("Category", "Kategori")}
          className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
          value={tools.category}
          onChange={(e) => tools.setCategory(e.target.value)}
        >
          <option value="all">
            {copy("All categories", "Tüm kategoriler")}
          </option>
          {tools.categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label={copy("Status", "Durum")}
          className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
          value={tools.status}
          onChange={(e) => tools.setStatus(e.target.value)}
        >
          <option value="all">{copy("All statuses", "Tüm durumlar")}</option>
          {[
            "active",
            "inactive",
            ...(versioned
              ? ["draft", "review", "approved", "retired"]
              : official
                ? ["approved", "pending", "rejected"]
                : []),
          ].map((s) => (
            <option key={s} value={s}>
              {copy(
                (
                  {
                    active: "Active",
                    inactive: "Inactive",
                    draft: "Draft",
                    review: "In review",
                    approved: "Approved",
                    retired: "Retired",
                    pending: "Pending",
                    rejected: "Rejected",
                  } as Record<string, string>
                )[s],
                (
                  {
                    active: "Aktif",
                    inactive: "Pasif",
                    draft: "Taslak",
                    review: "İncelemede",
                    approved: "Onaylı",
                    retired: "Kullanımdan kaldırıldı",
                    pending: "Bekliyor",
                    rejected: "Reddedildi",
                  } as Record<string, string>
                )[s],
              )}
            </option>
          ))}
        </select>
        <select
          aria-label={copy("Language", "Dil")}
          className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
          value={tools.language}
          onChange={(e) => tools.setLanguage(e.target.value)}
        >
          <option value="all">{copy("All languages", "Tüm diller")}</option>
          {tools.languages.map((l) => (
            <option key={l} value={l}>
              {l.toUpperCase()}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button
          variant="outline"
          size="sm"
          onClick={tools.selectPage}
          disabled={!tools.visible.length}
        >
          {copy("Select page", "Sayfayı seç")}
        </Button>
        <span role="status">
          {tools.selectedRows.length} {copy("selected", "seçili")} ·{" "}
          {tools.filtered.length} {copy("results", "sonuç")}
        </span>
        {tools.selectedRows.length > 0 && (
          <>
            <Button variant="ghost" size="sm" onClick={tools.clear}>
              {copy("Clear selection", "Seçimi temizle")}
            </Button>
            <Button variant="outline" size="sm" onClick={tools.exportSelected}>
              {copy("Export selected", "Seçilenleri dışa aktar")}
            </Button>
            {children}
          </>
        )}
        <div className="ms-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={tools.page === 0}
            onClick={() => tools.setPage(tools.page - 1)}
          >
            {copy("Previous", "Önceki")}
          </Button>
          <span>
            {tools.page + 1} / {tools.pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={tools.page + 1 >= tools.pages}
            onClick={() => tools.setPage(tools.page + 1)}
          >
            {copy("Next", "Sonraki")}
          </Button>
        </div>
      </div>
    </div>
  );
}
export function TemplateRowSelection({
  tools,
  id,
  name,
}: {
  tools: ReturnType<typeof useTemplateLibraryTools>;
  id: number;
  name: string;
}) {
  return (
    <Checkbox
      aria-label={name}
      disabled={!tools.selected.has(id) && tools.selected.size >= 200}
      checked={tools.selected.has(id)}
      onCheckedChange={() => tools.toggle(id)}
    />
  );
}
