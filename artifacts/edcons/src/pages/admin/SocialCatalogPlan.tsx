import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
type Option = { id: number; name: string; language?: string; degree?: string };
export type SocialSelection = {
  destination?: Option;
  university?: Option;
  program?: Option;
};
function Selector({
  tr,
  kind,
  parent,
  label,
  scope,
  value,
  set,
}: {
  tr: boolean;
  kind: keyof SocialSelection;
  parent?: number;
  label: string;
  scope: string;
  value?: Option;
  set: (v: Option | undefined) => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const [search, filter] = useState(""),
    [offset, page] = useState(0);
  const params = new URLSearchParams({ kind, search, offset: String(offset) });
  if (parent) params.set("parent", String(parent));
  const query = useQuery<{ data: Option[]; more: boolean }>({
    queryKey: ["social-operations", "catalog", scope, params.toString()],
    queryFn: () => customFetch("/api/social/catalog?" + params),
    enabled: !!scope,
    staleTime: 30000,
    retry: false,
  });
  const rows = query.data?.data ?? [];
  return (
    <div className="min-w-0 space-y-1">
      <label className="text-sm font-medium">
        {label}
        <Input
          type="search"
          maxLength={100}
          value={search}
          placeholder={translateUi(uiLanguage, "Filter", "Filtrele")}
          onChange={(e) => {
            filter(e.target.value);
            page(0);
          }}
        />
      </label>
      <select
        aria-label={label}
        className="h-9 w-full rounded-lg border bg-background text-sm"
        value={value?.id ?? ""}
        onChange={(e) => set(rows.find((r) => r.id === Number(e.target.value)))}
      >
        <option value="">
          {query.isFetching ? "…" : translateUi(uiLanguage, "All", "Tümü")}
        </option>
        {value && !rows.some((r) => r.id === value.id) && (
          <option value={value.id}>{value.name}</option>
        )}
        {rows.map((r) => (
          <option key={r.id} value={r.id}>
            {[r.name, r.degree, r.language].filter(Boolean).join(" · ")}
          </option>
        ))}
      </select>
      {query.isError && (
        <Button onClick={() => void query.refetch()} variant="link">
          {translateUi(uiLanguage, "Retry", "Yeniden dene")}
        </Button>
      )}
      {(!!offset || query.data?.more) && (
        <div>
          <Button
            size="sm"
            variant="ghost"
            disabled={!offset}
            onClick={() => page(offset - 50)}
          >
            ←
          </Button>{" "}
          {offset / 50 + 1}
          <Button
            size="sm"
            variant="ghost"
            disabled={!query.data?.more}
            onClick={() => page(offset + 50)}
          >
            →
          </Button>
        </div>
      )}
    </div>
  );
}
export function SocialCatalogPlan({
  tr,
  scope,
  v,
  set,
  fill,
}: {
  tr: boolean;
  scope: string;
  v: SocialSelection;
  set: (v: SocialSelection) => void;
  fill?: (lang: string, title: string, caption: string) => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const title = v.program?.name ?? v.university?.name ?? v.destination?.name;
  const [lang, language] = useState(tr ? "tr" : "en");
  const topic = [v.program?.name, v.university?.name, v.destination?.name]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="grid min-w-0 gap-2 sm:grid-cols-3">
        <Selector
          kind="destination"
          scope={scope}
          tr={tr}
          label={translateUi(uiLanguage, "Destination", "Destinasyon")}
          value={v.destination}
          set={(destination) => set({ destination })}
        />
        {v.destination && (
          <Selector
            key={"u" + v.destination.id}
            kind="university"
            parent={v.destination.id}
            scope={scope}
            tr={tr}
            label={translateUi(uiLanguage, "University", "Üniversite")}
            value={v.university}
            set={(university) =>
              set({ destination: v.destination, university })
            }
          />
        )}
        {v.university && (
          <Selector
            key={"p" + v.university.id}
            kind="program"
            parent={v.university.id}
            scope={scope}
            tr={tr}
            label={translateUi(uiLanguage, "Program", "Program")}
            value={v.program}
            set={(program) => set({ ...v, program })}
          />
        )}
      </div>
      {fill && title && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="rounded-md border bg-background px-2 py-1"
            aria-label={translateUi(
              uiLanguage,
              "Template language",
              "Şablon dili",
            )}
            value={lang}
            onChange={(e) => language(e.target.value)}
          >
            <option value="tr">Türkçe</option>
            <option value="en">English</option>
            <option value="ar">العربية</option>
          </select>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              fill(
                lang,
                title.slice(0, 240),
                topic +
                  "\n\n" +
                  (lang === "tr"
                    ? v.program
                      ? "Ders içeriğini, eğitim dilini ve başvuru koşullarını öğrenmek için bize yazın."
                      : "Eğitim seçeneklerini ve başvuru takvimini birlikte inceleyelim."
                    : lang === "ar"
                      ? v.program
                        ? "تواصل معنا لمعرفة متطلبات القبول ولغة التدريس."
                        : "اكتشف فرص الدراسة ومواعيد التقديم معنا."
                      : v.program
                        ? "Ask us about the curriculum, language of instruction and entry requirements."
                        : "Explore your study options and application dates with us."),
              )
            }
          >
            {translateUi(uiLanguage, "Use template", "Şablonu kullan")}
          </Button>
        </div>
      )}
    </div>
  );
}
