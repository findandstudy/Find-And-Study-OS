import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown, ArrowRight, BookOpen, Check, CircleAlert, CircleCheck, ClipboardList, FileText, GitCompareArrows, Link2,
  ListChecks, Pencil, Plus, Search,
} from "lucide-react";
import { catalogueText } from "@workspace/api-zod/university-partner-intake";
import type {
  PartnerCatalogChange, PartnerCatalogField, PartnerCatalogPreviewResponse as Preview, PartnerCatalogueSelection,
  PartnerCatalogReviewReason, PartnerCatalogTarget, PartnerDocumentLevel, PartnerIntakeView, PartnerProgramRow,
} from "@workspace/api-zod/university-partner-intake";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TableRowActions } from "@/components/TableRowActions";
import { apiFetch } from "@/lib/apiFetch";
import { useI18n } from "@/hooks/use-i18n";
import { cn } from "@/lib/utils";
import { partnerIntakeFieldTitle } from "./PartnerDocumentIntake";
import { PartnerCatalogEditor, type PartnerCatalogEdit } from "./PartnerCatalogEditor";
import { PartnerProgrammeList } from "./PartnerProgrammeReview";

const destinations: Record<PartnerCatalogTarget, [string, string]> = {
  programDocuments: ["Program · Gerekli evraklar", "Programme · Required documents"],
  programAdmission: ["Program · Kabul koşulları", "Programme · Admission requirements"],
  programNotes: ["Program · Kabul notları", "Programme · Admission notes"],
  universityLanguage: ["Üniversite · Varsayılan dil koşulları", "University · Default language requirements"],
  universityNationality: ["Üniversite · Kabul edilmeyen uyruklar", "University · Excluded nationalities"],
  universityCalendar: ["Üniversite · Ortak başvuru takvimi", "University · Shared application calendar"],
  programFees: ["Program · Ücret ve iade", "Programme · Fees and refunds"],
  programLanguage: ["Program · Dil koşulları", "Programme · Language requirements"],
  programCalendar: ["Program · Başvuru takvimi", "Programme · Application calendar"],
  programPolicy: ["Program · Paketteki özel koşul", "Programme · Policy in the package"],
  universityProcess: ["Üniversite · Başvuru süreci açıklaması", "University · Admission process description"],
  universityDeposit: ["Üniversite · İlk depozito seçenekleri", "University · Initial deposit options"],
  onboardingAge: ["Onboarding · Yaş ve eğitim arası koşulları", "Onboarding · Age and study gap requirements"],
};
const levels: Record<PartnerDocumentLevel, [string, string]> = {
  associate: ["Ön lisans", "Associate"], bachelor: ["Lisans", "Bachelor’s"], master: ["Yüksek lisans", "Master’s"],
  doctorate: ["Doktora", "Doctorate"], language_course: ["Dil kursu", "Language course"],
};
const reviewReasons: Record<PartnerCatalogReviewReason, [string, string]> = {
  missingEvidence: ["Kayıt için doğrulanabilir bir değer bulunamadı.", "No verifiable value was found for this field."],
  noProgram: ["Katalogda bu kapsamda aktif bir program kaydı bulunamadı.", "No active catalogue programme matches this scope."],
  officialSource: ["Resmî kaynak ve kuralın geçerliliği teyit edilmeli.", "Confirm the official source and the rule’s validity."],
  policyScope: ["Kuralın hangi adaylara veya programlara uygulandığı teyit edilmeli.", "Confirm which applicants or programmes this rule covers."],
  invalidGrade: ["Diploma türü veya not ölçeği Katalog seçenekleriyle teyit edilmeli.", "Confirm the qualification or grading scale against the catalogue."],
  examScale: ["Sınavın sürümü, ölçeği veya puan koşulu teyit edilmeli.", "Confirm the test version, scale or score requirement."],
  languageAlternative: ["Dil belgesi alternatifleri ve şartlı kabul metni birlikte değerlendirilmeli.", "Review language evidence alternatives and conditional admission together."],
  calendarDetails: ["Dönem, yıl, son başvuru tarihi ve saat dilimi teyit edilmeli. Saat veya aday grubuna özel koşullar ayrıca incelenmeli.", "Confirm the intake, year, deadline and time zone. Review any time or applicant-specific conditions."],
  calendarMatch: ["Aynı adla birden fazla dönem kaydı var. Kampüsü doğrulayın.", "More than one intake has this name. Verify the campus."],
  feeCurrency: ["Ücret ve programın para birimi teyit edilmeli.", "Confirm the fee and the programme’s currency."],
  feeVariants: ["Birden fazla ücret veya aday grubu var. Geçerli tutar teyit edilmeli.", "Confirm the amount for each applicant group or fee variant."],
  programException: ["Program istisnaları ayrı eşleştirilip kontrol edilmeli.", "Match and review programme exceptions separately."],
  documentConditions: ["Koşullu, alternatif ve sonraki aşama evrakları incelenmeli.", "Review alternative, conditional and later-stage documents."],
  sourceConflict: ["Kaynaklardaki farklı değerleri karşılaştırın.", "Compare the different values in the sources."],
  packageOnly: ["Bu koşul üniversitenin bilgi paketinde incelenir.", "Review this requirement in the university information package."],
};
const labels = {
  proposed: ["Değişiklik önerisi", "Proposed change"], review: ["Teyit gerekli", "Needs review"],
  missing: ["Eksik bilgi", "Missing evidence"], unchanged: ["Aynı değer", "Unchanged"],
} as const;
const policyLabels = {
  inherit: ["Üniversitenin genel kuralı", "University default"],
  override: ["Programa özel değer", "Programme override"],
  source: ["Program belgesinden", "Programme source"],
} as const;
const optionCategories: Record<PartnerCatalogueSelection["category"], [string, string]> = {
  documents: ["Evrak türleri", "Document types"], exams: ["Dil sınavları", "Language exams"],
  academicExams: ["Akademik sınavlar", "Academic exams"], grades: ["Not sistemleri", "Grading systems"],
  degree: ["Eğitim seviyeleri", "Study levels"], language: ["Öğretim dilleri", "Teaching languages"],
  field: ["Bölüm alanları", "Fields of study"], duration: ["Eğitim süreleri", "Study durations"],
  currency: ["Para birimleri", "Currencies"], fee_type: ["Ücret dönemleri", "Tuition billing periods"],
  intake: ["Başlangıç dönemleri", "Intake options"], periods: ["Üniversitenin başvuru dönemleri", "University application periods"],
};

const selectClass = "h-9 w-full rounded-md border bg-background px-2.5 text-sm shadow-sm sm:w-auto";
const columns = "md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_9rem]";
const statusColor = {
  attention: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200",
  matched: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200",
  all: "border-border bg-muted text-muted-foreground",
};
type Edit = (target: PartnerCatalogEdit) => void;
type MatchFilter = keyof typeof statusColor;
type ChangeFilter = "all" | "attention" | "proposed" | "unchanged";
type Copy = (pair: readonly [string, string]) => string;
const searchText = (value: string) => catalogueText(value.normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/g, "i"));

function FilterButtons<T extends string>({ label, value, choices, onChange }: {
  label: string; value: T; choices: { key: T; label: string; count: number; tone?: MatchFilter }[]; onChange: (value: T) => void;
}) {
  return <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
    {choices.map(choice => <Button type="button" variant="outline" size="sm" key={choice.key} aria-pressed={value === choice.key}
      className="h-8 gap-1.5 rounded-lg border-border px-2.5 shadow-none aria-pressed:border-primary/45 aria-pressed:bg-primary/10 aria-pressed:text-primary"
      onClick={() => onChange(choice.key)}>
      {choice.label}
      <span className={cn("rounded-md border px-1.5 py-px text-[0.6875rem] tabular-nums", statusColor[choice.tone ?? "all"])}>{choice.count}</span>
    </Button>)}
  </div>;
}

function MatchActions({ row, programme, text, edit }: {
  row: PartnerCatalogueSelection; programme?: PartnerProgramRow; text: Copy; edit: Edit;
}) {
  const field = row.field;
  const shared = row.key && row.category !== "periods";
  const packageEditable = row.programmeId ? Boolean(programme) : field !== "programme";
  const editPackage = () => {
    if (programme) edit({ mode: "programme", row: programme, field: field === "programme" ? undefined : field, periodId: row.periodId });
    else if (field !== "programme" && !row.programmeId) edit({ mode: "answer", field });
  };
  return <div className="flex items-center justify-end gap-1 border-t pt-2 md:border-0 md:pt-0">
    {!row.options.length && row.key && <Button type="button" size="sm" variant="outline"
      className="h-8 border-primary/30 bg-primary/5 text-primary shadow-none"
      aria-label={text(["Eşleştir", "Match"]) + " · " + row.value} onClick={() => edit({ mode: "link", row })}>
      <Link2 className="size-3.5" />{text(["Eşleştir", "Match"])}
    </Button>}
    {!row.key && packageEditable && <Button type="button" size="sm" variant="outline" className="h-8 shadow-none" onClick={editPackage}>
      <Pencil className="size-3.5" />{text(["Düzenle", "Edit"])}
    </Button>}
    <TableRowActions recordLabel={row.value}>
      {row.key && <DropdownMenuItem onSelect={() => edit({ mode: "link", row })}><Link2 />
        {text(["Mevcut seçeneği eşleştir", "Link existing option"])}
      </DropdownMenuItem>}
      {packageEditable && <>
        {row.key && <DropdownMenuSeparator />}
        <DropdownMenuLabel className="text-xs text-muted-foreground">{text(["Bu üniversitenin paketi", "This university’s package"])}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={editPackage}><Pencil />
          {programme || field === "programme" ? text(["Program önerisini düzenle", "Edit programme proposal"]) :
            text(["Paket değerini düzenle", "Edit package value"])}
        </DropdownMenuItem>
      </>}
      {shared && <>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">{text(["Ortak Katalog", "Shared catalogue"])}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => edit({ mode: "create", row })}><Plus />
          {text(["Yeni Katalog seçeneği", "New catalogue option"])}
        </DropdownMenuItem>
        {row.options.map(option => <DropdownMenuItem key={option.id} onSelect={() => edit({ mode: "update", row, optionId: option.id })}>
          <Pencil /><span className="min-w-0 break-words">{row.options.length === 1 ?
            text(["Katalog seçeneğini düzenle", "Edit catalogue option"]) : text(["Düzenle · ", "Edit · "]) + option.label}</span>
        </DropdownMenuItem>)}
      </>}
    </TableRowActions>
  </div>;
}

function CatalogueSelections({ selections, programmes, tr, text, edit }: {
  selections: PartnerCatalogueSelection[]; programmes: PartnerProgramRow[]; tr: boolean; text: Copy; edit?: Edit;
}) {
  const [status, setStatus] = useState<MatchFilter>(() => selections.some(row => !row.options.length) ? "attention" : "all");
  const [category, setCategory] = useState<PartnerCatalogueSelection["category"] | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const categories = [...new Set(selections.map(row => row.category))];
  const byId = new Map(programmes.map(row => [row.id, row]));
  const reviewCount = selections.filter(row => !row.options.length).length;
  const keyword = searchText(search);
  const rows = selections.filter(row => (category === "all" || row.category === category) &&
    (status === "all" || Boolean(row.options.length) === (status === "matched")) &&
    (!keyword || searchText([
      row.value, row.programme, text(optionCategories[row.category]),
      row.field === "programme" ? undefined : partnerIntakeFieldTitle(row.field, tr),
      ...row.options.flatMap(option => [option.label, option.value]),
    ].filter(Boolean).join(" ")).includes(keyword)));
  const pageSize = 15;
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * pageSize;
  const reset = () => { setSearch(""); setCategory("all"); setStatus("all"); setPage(0); };
  const inputLabel = text(["Katalog eşleşmelerinde ara", "Search catalogue matches"]);

  return <div className="space-y-4">
    <div className="sticky top-0 z-10 -mx-4 -mt-4 space-y-3 border-b bg-background px-4 py-3 sm:-mx-6 sm:px-6">
      <FilterButtons label={text(["Eşleşme durumu", "Match status"])} value={status} choices={[
        { key: "attention", label: text(["Eşleşme gerekiyor", "Needs matching"]), count: reviewCount, tone: "attention" },
        { key: "matched", label: text(["Eşleşti", "Matched"]), count: selections.length - reviewCount, tone: "matched" },
        { key: "all", label: text(["Tümü", "All"]), count: selections.length },
      ]} onChange={value => { setStatus(value); setPage(0); }} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input aria-label={inputLabel} placeholder={text(["Değer, program veya kod ara", "Search values, programmes or codes"])}
            className="ps-9 text-base sm:text-sm" type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
        </div>
        <select aria-label={text(["Katalog grubu", "Catalogue group"])} className={selectClass} value={category} onChange={event => {
          setCategory(event.target.value as typeof category);
          setPage(0);
        }}>
          <option value="all">{text(["Tüm Katalog grupları", "All catalogue groups"])}</option>
          {categories.map(key => <option key={key} value={key}>{text(optionCategories[key])}</option>)}
        </select>
      </div>
    </div>
    {rows.length > 0 ? <div className="overflow-hidden rounded-xl border bg-card">
      <div className={cn("hidden gap-5 border-b bg-muted/50 px-4 py-2.5 text-xs font-semibold md:grid", columns)} aria-hidden="true">
        <span>{text(["Paketteki değer", "Package value"])}</span><span>{text(["Katalog karşılığı", "Catalogue match"])}</span>
        {edit && <span className="text-end">{text(["İşlemler", "Actions"])}</span>}
      </div>
      <ul className="divide-y" aria-label={text(["Katalog seçenek eşleşmeleri", "Catalogue option matches"])}>
        {rows.slice(start, start + pageSize).map((row, index) => {
          const level = row.level === "all" ? text(["Tüm seviyeler", "All levels"]) : row.level === "unspecified"
            ? text(["Seviye belirtilmemiş", "Unspecified level"]) : row.level && text(levels[row.level]);
          const scope = row.field === "programme" ? row.programme || text(["Program", "Programme"]) :
            [partnerIntakeFieldTitle(row.field, tr), level, row.programme].filter(Boolean).join(" · ");
          const matched = row.options.length > 0;
          return <li key={row.key ?? start + index} className={cn("grid items-start gap-2.5 px-4 py-3 text-sm md:gap-5", columns,
            !matched && "bg-amber-50/35 dark:bg-amber-950/15")}>
            <div className="min-w-0 break-words">
              <span className="sr-only">{text(["Paketteki değer", "Package value"])}</span>
              <p className="text-xs text-muted-foreground">{scope}</p>
              <span className="mt-1 block font-semibold">{row.value}</span>
            </div>
            <div className="min-w-0 break-words">
              <span className="sr-only">{text(["Katalog karşılığı", "Catalogue match"])}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className={cn("gap-1 font-medium", matched ? statusColor.matched : statusColor.attention)}>
                  {matched ? <Check className="size-3" aria-hidden="true" /> : <CircleAlert className="size-3" aria-hidden="true" />}
                  {matched ? row.options.length > 1 ? text([`${row.options.length} eşleşme`, `${row.options.length} matches`]) :
                    text(["Eşleşti", "Matched"]) : text(["Eşleşme bekliyor", "Awaiting a match"])}
                </Badge>
                <span className="text-xs text-muted-foreground">{text(optionCategories[row.category])}</span>
              </div>
              {matched && <div className="mt-1.5 space-y-1">
                {row.options.map(option => <p key={option.id} className="font-medium">
                  {option.label}{option.value !== option.label && row.category !== "periods" &&
                    <span className="ms-2 font-mono text-xs font-normal text-muted-foreground">{option.value}</span>}
                </p>)}
              </div>}
            </div>
            {edit && <MatchActions row={row} programme={row.programmeId ? byId.get(row.programmeId) : undefined} text={text} edit={edit} />}
          </li>;
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/25 px-4 py-2 text-xs text-muted-foreground">
        <span role="status">{lastPage > 0 && `${start + 1}–${Math.min(start + pageSize, rows.length)} / `}
          {rows.length} {text(["satır", rows.length === 1 ? "row" : "rows"])}
        </span>
        {lastPage > 0 && <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{text(["Önceki", "Previous"])}</Button>
          <Button type="button" size="sm" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>{text(["Sonraki", "Next"])}</Button>
        </div>}
      </div>
    </div> : <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed bg-muted/20 p-4 text-sm">
      {status === "attention" && !reviewCount ? <CircleCheck className="size-5 text-emerald-600 dark:text-emerald-400" /> : <Search className="size-5 text-muted-foreground" />}
      <p className="min-w-[8rem] flex-1">{status === "attention" && !reviewCount && selections.length ?
        text(["Pakette eşleşme bekleyen değer kalmadı.", "Every package value has a catalogue match."]) :
        selections.length ? text(["Bu filtrelerle eşleşen satır yok.", "No rows match these filters."]) :
          text(["Pakette eşleştirilecek Katalog değeri yok.", "There are no catalogue values to match in this package."])}</p>
      {selections.length > 0 && <Button type="button" size="sm" variant="outline" onClick={reset}>{text(["Tüm satırları göster", "Show all rows"])}</Button>}
    </div>}
  </div>;
}

function ValueList({ values, empty }: { values: readonly string[]; empty: string }) {
  if (!values.length) return <p className="text-muted-foreground">{empty}</p>;
  return <ul className="space-y-1">{values.map((value, index) => <li className="whitespace-pre-wrap break-words" key={index}>{value}</li>)}</ul>;
}

function ChangeCard({ change, programmes, proposal, text, tr, edit }: {
  change: PartnerCatalogChange; programmes: Map<number, Preview["programs"][number]>; proposal?: PartnerProgramRow; text: Copy; tr: boolean; edit?: Edit;
}) {
  const attention = change.status === "review" || change.status === "missing";
  const reasons = change.reasons.filter(reason => reason !== "missingEvidence" && reason !== "noProgram");
  const title = [partnerIntakeFieldTitle(change.field, tr), change.level && text(levels[change.level]), change.label].filter(Boolean).join(" · ");
  const target: PartnerCatalogEdit | undefined = proposal ? { mode: "programme", row: proposal, field: change.field, periodId: change.programmePeriodId } :
    change.programmeId ? undefined : { mode: "answer", field: change.field };
  return <section className="min-w-0 overflow-hidden rounded-xl border bg-card">
    <header className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/25 px-4 py-3">
      <div className="min-w-0">
        <h3 className="break-words text-sm font-semibold">{title}</h3>
        <p className="mt-1 flex items-start gap-1.5 text-xs text-muted-foreground">
          <ArrowRight className="mt-px size-3.5 shrink-0 rtl:rotate-180" aria-hidden="true" />
          <span className="min-w-0 break-words">{text(destinations[change.target])}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {change.programmeMode && <Badge variant="outline" className={statusColor.all}>{text(policyLabels[change.programmeMode])}</Badge>}
        {change.publishesToCatalogue && change.status === "proposed" &&
          <Badge variant="outline" className={statusColor.matched}>{text(["Yayımla ile Katalog’a işlenir", "Published to Catalogue on confirmation"])}</Badge>}
        <Badge variant="outline" className={cn("font-medium", attention ? statusColor.attention : statusColor.all)}>{text(labels[change.status])}</Badge>
        {edit && target && <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-primary" onClick={() => edit(target)}>
          <Pencil className="size-3.5" />{proposal ? text(["Program değerini düzenle", "Edit programme value"]) : text(["Paket değerini düzenle", "Edit package value"])}
        </Button>}
      </div>
    </header>
    <div className="grid gap-2 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)] sm:gap-2">
      <div className="min-w-0 space-y-2 rounded-lg border bg-muted/30 p-3">
        <h4 className="text-xs font-semibold text-muted-foreground">{text(["Katalogdaki mevcut değer", "Current catalogue value"])}</h4>
        {!change.current.length && <p className="text-muted-foreground">{text(["Eşleşen Katalog kaydı bulunamadı.", "No matching catalogue record."])}</p>}
        {change.current.map((group, index) => <div key={index} className="space-y-1">
          <ValueList values={group.values} empty={text(["Henüz girilmemiş", "None recorded"])} />
          {!!group.programIds?.length && <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">{text([`${group.programIds.length} programı göster`,
              `Show ${group.programIds.length} ${group.programIds.length === 1 ? "programme" : "programmes"}`])}</summary>
            <ul className="mt-1 max-h-32 space-y-1 overflow-y-auto ps-3">
              {group.programIds.map(id => {
                const row = programmes.get(id);
                return row && <li key={id} className="break-words">
                  <a className="text-primary underline" href={`${import.meta.env.BASE_URL.replace(/\/$/, "")}/admin/catalog?tab=programs&sourceId=${id}`}
                    target="_blank" rel="noreferrer">{[row.name, row.degree, row.language].filter(Boolean).join(" · ")}</a>
                </li>;
              })}
            </ul>
          </details>}
        </div>)}
      </div>
      <div className="flex justify-center self-center text-muted-foreground" aria-hidden="true">
        <ArrowDown className="size-4 sm:hidden" /><ArrowRight className="hidden size-4 sm:block rtl:rotate-180" />
      </div>
      <div className="min-w-0 space-y-2 rounded-lg border border-primary/15 bg-primary/5 p-3">
        <h4 className="text-xs font-semibold text-primary">{text(["Paketten önerilen değer", "Proposed package value"])}</h4>
        <ValueList values={change.proposed} empty={text(["Bilgi bekleniyor", "Awaiting information"])} />
        {change.sources.length > 0 && <ul aria-label={text(["Kaynak dosyalar", "Source files"])} className="space-y-1 border-t pt-2 text-xs text-muted-foreground">
          {change.sources.map(source => <li key={source} className="flex items-start gap-1.5">
            <FileText className="mt-px size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{source}</span>
          </li>)}
        </ul>}
      </div>
    </div>
    {reasons.length > 0 && <div className="flex items-start gap-2 border-t bg-amber-50/50 px-4 py-2.5 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      <ul className="min-w-0 space-y-1">{reasons.map(reason => <li key={reason}>{text(reviewReasons[reason])}</li>)}</ul>
    </div>}
  </section>;
}

function RecordPreview({ preview, proposals, text, tr, edit }: { preview: Preview; proposals: PartnerProgramRow[]; text: Copy; tr: boolean; edit?: Edit }) {
  const [field, setField] = useState<PartnerCatalogField | "all">("all");
  const proposalById = new Map(proposals.map(row => [row.id, row]));
  const [status, setStatus] = useState<ChangeFilter>("all");
  const [scope, setScope] = useState("all");
  const [page, setPage] = useState(0);
  const programmes = new Map(preview.programs.map(program => [program.id, program]));
  const needsReview = (change: PartnerCatalogChange) => change.status === "review" || change.status === "missing";
  const scoped = preview.changes.filter(change => scope === "all" || Boolean(change.programmeId) === (scope === "programme"));
  const visible = scoped.filter(change => (field === "all" || field === change.field) &&
    (status === "all" || (status === "attention" ? needsReview(change) : status === change.status)));
  const pageSize = 15;
  const lastPage = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * pageSize;
  return <div className="space-y-4">
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{text([
          "Paketi mevcut Katalog kayıtlarıyla karşılaştır ve teyit gereken alanları incele.",
          "Compare the package with the current catalogue and check the items that need attention.",
      ])}</p>
      {(preview.programs.length > 0 || preview.packagePrograms.unresolved > 0) && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border bg-muted/25 px-3 py-2 text-xs">
        <span><strong className="tabular-nums">{preview.programs.length}</strong> {text(["aktif Katalog programı", "active catalogue programmes"])}</span>
        <span><strong className="tabular-nums">{preview.packagePrograms.matched}</strong> {text(["eşleşen program önerisi", "matched programme proposals"])}</span>
        {preview.packagePrograms.unresolved > 0 && <span className="text-amber-800 dark:text-amber-200">
          <strong className="tabular-nums">{preview.packagePrograms.unresolved}</strong> {text(["eşleşme bekleyen program önerisi", "programme proposals awaiting a match"])}
        </span>}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterButtons<ChangeFilter> label={text(["Değişiklik durumu", "Change status"])} value={status} choices={[
          { key: "all", label: text(["Tümü", "All"]), count: scoped.length },
          { key: "attention", label: text(["Teyit gerekiyor", "Needs attention"]), count: scoped.filter(needsReview).length, tone: "attention" },
          { key: "proposed", label: text(["Öneriler", "Proposed"]), count: scoped.filter(change => change.status === "proposed").length },
          { key: "unchanged", label: text(["Aynı değer", "Unchanged"]), count: scoped.filter(change => change.status === "unchanged").length },
        ]} onChange={value => { setStatus(value); setPage(0); }} />
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <select aria-label={text(["Değişiklik kapsamı", "Change scope"])} className={selectClass} value={scope}
            onChange={event => { setScope(event.target.value); setField("all"); setPage(0); }}>
            <option value="all">{text(["Tüm kapsamlar", "All scopes"])}</option>
            <option value="university">{text(["Genel paket", "University package"])}</option>
            <option value="programme">{text(["Programa özel", "Programme-specific"])}</option>
          </select>
          <select aria-label={text(["Bilgi alanı", "Information field"])} className={selectClass} value={field}
            onChange={event => { setField(event.target.value as typeof field); setPage(0); }}>
            <option value="all">{text(["Tüm bilgi alanları", "All information fields"])}</option>
            {[...new Set(scoped.map(change => change.field))].map(key =>
              <option key={key} value={key}>{partnerIntakeFieldTitle(key, tr)}</option>)}
          </select>
        </div>
      </div>
    </div>
    {visible.length ? <div className="space-y-3">
      {visible.slice(start, start + pageSize).map((change, index) => <ChangeCard key={`${change.field}-${change.target}-${change.programmeId ?? ""}-${change.programmePeriodId ?? ""}-${change.level ?? ""}-${start + index}`}
        change={change} programmes={programmes} proposal={change.programmeId ? proposalById.get(change.programmeId) : undefined}
        text={text} tr={tr} edit={edit} />)}
      {lastPage > 0 && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span role="status">{start + 1}–{Math.min(start + pageSize, visible.length)} / {visible.length}</span>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{text(["Önceki", "Previous"])}</Button>
          <Button type="button" size="sm" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>{text(["Sonraki", "Next"])}</Button>
        </div>
      </div>}
    </div> : <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed bg-muted/20 p-4 text-sm">
      <p className="flex-1">{text(["Bu filtrelere uyan değişiklik yok.", "No changes match these filters."])}</p>
      {preview.changes.length > 0 && <Button type="button" size="sm" variant="outline" onClick={() => { setStatus("all"); setField("all"); setScope("all"); setPage(0); }}>
        {text(["Tüm değişiklikleri göster", "Show all changes"])}
      </Button>}
    </div>}
  </div>;
}

export function PartnerCatalogPreview({ path, tr, revision, view, programmeCatalogue, refreshPackage, programmeRequest, revise, busy, revisionError }: {
  path: string; tr: boolean; revision: number; view: PartnerIntakeView; refreshPackage: () => Promise<void>;
  programmeCatalogue?: import("@workspace/api-zod/university-partner-intake").PartnerProgrammePublication;
  programmeRequest?: { row: PartnerProgramRow };
  revise?: () => void; busy: boolean; revisionError?: string;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState(() => {
    const initial = new URLSearchParams(window.location.search).get("tab");
    return initial === "programmes" || initial === "changes" ? initial : "options";
  });
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get("preview") === "catalog");
  const [target, setTarget] = useState<PartnerCatalogEdit>();
  const [saved, setSaved] = useState<PartnerCatalogEdit["mode"]>();
  const handledProgramme = useRef<typeof programmeRequest>(undefined);
  useEffect(() => {
    if (!programmeRequest) return;
    setOpen(true);
    setTab("programmes");
    setSaved(undefined);
  }, [programmeRequest]);
  const client = useQueryClient();
  const text: Copy = pair => pair[tr ? 0 : 1];
  const title = text(["Katalog eşleşmeleri", "Catalogue matches"]);
  const query = useQuery({
    queryKey: [path, "catalog-preview", revision],
    queryFn: async (): Promise<Preview> => {
      const response = await apiFetch(path + "/partner-intake/catalog-preview", { cache: "no-store" });
      if (!response.ok) throw new Error("Catalogue preview unavailable");
      return response.json();
    },
    enabled: open, retry: false, refetchOnMount: "always", placeholderData: keepPreviousData,
  });
  const preview = query.data;
  useEffect(() => {
    if (!open || !programmeRequest || handledProgramme.current === programmeRequest || !preview?.review || preview.revision !== revision) return;
    // Let the parent dialog establish its focus scope before opening the editor.
    const frame = requestAnimationFrame(() => {
      handledProgramme.current = programmeRequest;
      setTarget({ mode: "programme", row: programmeRequest.row });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, programmeRequest, preview, revision]);
  const edit: Edit | undefined = preview?.review && preview.revision === revision ? next => {
    if ((!view.submittedAt || view.programmeRevision) && (next.mode === "answer" || next.mode !== "programme" && !next.row.programmeId)) return;
    setSaved(undefined);
    setTarget(next);
  } : undefined;
  const phase = !view.submittedAt ? t("universityOnboarding.draft") : view.programmeRevision ? view.programmeRevision.approved ?
    text(["Revizyon onaylandı · Yayımlama bekleniyor", "Revision approved · Awaiting publication"]) :
    text(["Program revizyonu · Taslak", "Programme revision · Draft"]) :
    preview?.published ? text(["Paket yayımlandı", "Package published"]) :
    preview?.reviewed ? text(["Onaylandı · Yayımlama bekleniyor", "Approved · Awaiting publication"]) :
      text(["Admin onayı bekliyor", "Awaiting administrator approval"]);
  const savedLabel = saved === "create" ? text(["Katalog seçeneği oluşturuldu ve eşleştirildi.", "Catalogue option created and matched."]) :
    saved === "update" ? text(["Ortak Katalog seçeneği kaydedildi.", "Shared catalogue option saved."]) :
      saved === "link" ? text(["Eşleştirme kaydedildi.", "Match saved."]) : text(["Paket düzenlemesi kaydedildi.", "Package edit saved."]);
  const scrollPane = "m-0 min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-4 sm:px-6 data-[state=inactive]:hidden";
  async function refresh() {
    await Promise.all([refreshPackage(),
      client.invalidateQueries({ queryKey: [path, "catalog-preview"] }),
      client.invalidateQueries({ queryKey: ["catalog-options"] }),
      client.invalidateQueries({ queryKey: ["document-type-catalog"] })]);
  }

  return <Dialog open={open} onOpenChange={next => {
    setOpen(next);
    if (!next) { setSaved(undefined); setTarget(undefined); handledProgramme.current = programmeRequest; }
  }}>
    <DialogTrigger asChild><Button size="sm" variant="outline"><GitCompareArrows className="size-4" />{title}</Button></DialogTrigger>
    <DialogContent className="flex h-[min(52rem,calc(100dvh_-_1rem))] w-[calc(100%-1rem)] max-w-6xl flex-col gap-0 overflow-hidden rounded-xl p-0"
      closeLabel={text(["Pencereyi kapat", "Close catalogue matches"])}>
      <DialogHeader className="shrink-0 border-b bg-muted/30 px-4 py-4 pe-11 text-start sm:px-6 sm:pe-12">
        <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 lg:grid-cols-[2.5rem_minmax(0,1fr)_auto]">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
            <ClipboardList className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-lg leading-tight sm:text-xl">{title}</DialogTitle>
            {preview && <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:text-sm">
              <span className="break-words font-medium text-foreground">{preview.university}</span>
              <span className="tabular-nums">{preview.academicYear}–{preview.academicYear + 1}</span>
            </div>}
          </div>
          {preview && <Badge variant="outline" className={cn("col-start-2 max-w-full justify-self-start whitespace-normal lg:col-start-3 lg:row-start-1 lg:max-w-56",
            (view.programmeRevision ? view.programmeRevision.approved : preview.reviewed || preview.published) ?
              statusColor.matched : statusColor.attention)}>{phase}</Badge>}
        </div>
      </DialogHeader>
      {query.isPending && <p role="status" className="px-4 py-5 text-sm text-muted-foreground sm:px-6">{text(["Katalog kayıtları okunuyor…", "Reading catalogue records…"])}</p>}
      {query.isError && <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6" role="alert">
        <p className="text-sm text-destructive">{text(["Önizleme yüklenemedi.", "The preview could not be loaded."])}</p>
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>{text(["Tekrar dene", "Try again"])}</Button>
      </div>}
      {preview && <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 border-b bg-background px-4 py-2.5 sm:px-6">
          <TabsList className="grid h-auto w-full max-w-2xl grid-cols-3 gap-1">
            <TabsTrigger value="options" className="min-h-9 gap-1.5 whitespace-normal px-1.5 text-xs sm:text-sm">
              <ListChecks className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />{text(["Eşleştirme", "Option matches"])}
            </TabsTrigger>
            <TabsTrigger value="programmes" className="min-h-9 gap-1.5 whitespace-normal px-1.5 text-xs sm:text-sm">
              <BookOpen className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />{text(["Program önerileri", "Programme proposals"])}
            </TabsTrigger>
            <TabsTrigger value="changes" className="min-h-9 gap-1.5 whitespace-normal px-1.5 text-xs sm:text-sm">
              <GitCompareArrows className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />{text(["Değişiklik önizlemesi", "Change preview"])}
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="options" forceMount className={scrollPane}>
          <CatalogueSelections selections={preview.selections} programmes={view.programs ?? []} tr={tr} text={text}
            edit={view.programmeRevision ? undefined : edit} />
        </TabsContent>
        <TabsContent value="programmes" forceMount className={scrollPane}>
          {(revise || view.programmeRevision) && <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
            <p className="text-sm text-muted-foreground">{preview.published ?
              text(["Yayımdaki kabul koşulları yeni revizyon yayımlanana kadar geçerli.", "Published admission rules stay active until the revision is published."]) :
              text(["Program değişiklikleri onay ve yayımlama adımlarından geçer.", "Programme changes go through approval and publication."])}</p>
            {revise && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={revise}>
              <Pencil className="size-4" />{view.programmeRevision ?
                text(["Revizyonu düzenle", "Edit revision"]) : text(["Programları yeniden düzenle", "Revise programmes"])}
            </Button>}
            {revisionError && <p className="w-full text-sm text-destructive" role="alert">{revisionError}</p>}
          </div>}
          <PartnerProgrammeList view={view} preview={preview} tr={tr} publication={programmeCatalogue}
            edit={edit ? (row, field) => edit({ mode: "programme", row, field }) : undefined} />
        </TabsContent>
        <TabsContent value="changes" forceMount className={scrollPane}>
          <RecordPreview preview={preview} proposals={view.programs ?? []} text={text} tr={tr} edit={view.programmeRevision ? undefined : edit} />
        </TabsContent>
      </Tabs>}
      <footer className="mt-auto flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background px-4 py-2.5 sm:px-6">
        <div className="min-w-0 flex-1 text-xs text-muted-foreground">
          {saved ? <p role="status" className="flex items-start gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
            <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />{savedLabel}
          </p> : preview && (!preview.published || view.programmeRevision) &&
            <p>{view.submittedAt || programmeCatalogue?.existingProgrammeIds?.length ?
              text(["Paket onayı ve yayımlama Onboarding ekranından yapılır.", "Approve and publish the package from the Onboarding page."]) :
              text(["Düzenlemeler taslağa kaydedilir. Onay, üniversite paketi gönderince açılır.", "Edits are saved to the draft. Approval opens after the university submits the package."])}</p>}
        </div>
        <DialogClose asChild><Button size="sm" variant="outline" type="button">{text(["Onboarding’e dön", "Back to Onboarding"])}</Button></DialogClose>
      </footer>
    </DialogContent>
    {target && preview?.review && <PartnerCatalogEditor target={target} preview={preview} view={view} tr={tr} path={path}
      close={() => setTarget(undefined)} onSaved={refresh} onSuccess={() => setSaved(target.mode)} />}
  </Dialog>;
}
