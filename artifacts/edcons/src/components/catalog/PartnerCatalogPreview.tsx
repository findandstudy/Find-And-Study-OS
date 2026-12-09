import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, GitCompareArrows } from "lucide-react";
import type {
  PartnerCatalogField, PartnerCatalogPreviewResponse as Preview, PartnerCatalogueReview, PartnerCatalogueSelection,
  PartnerCatalogReviewReason, PartnerCatalogTarget, PartnerDocumentLevel,
} from "@workspace/api-zod/university-partner-intake";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiFetch } from "@/lib/apiFetch";
import { partnerIntakeFieldTitle } from "./PartnerDocumentIntake";

const destinations: Record<PartnerCatalogTarget, [string, string]> = {
  programDocuments: ["Program · Gerekli evraklar", "Programme · Required documents"],
  programAdmission: ["Program · Kabul koşulları", "Programme · Admission requirements"],
  programNotes: ["Program · Kabul notları", "Programme · Admission notes"],
  universityLanguage: ["Üniversite · Varsayılan dil koşulları", "University · Default language requirements"],
  universityNationality: ["Üniversite · Kabul edilmeyen uyruklar", "University · Excluded nationalities"],
  universityCalendar: ["Üniversite · Ortak başvuru takvimi", "University · Shared application calendar"],
  programFees: ["Program · Ücret ve iade", "Programme · Fees and refunds"],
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
const optionCategories: Record<PartnerCatalogueSelection["category"], [string, string]> = {
  documents: ["Evrak türleri", "Document types"], exams: ["Dil sınavları", "Language exams"],
  academicExams: ["Akademik sınavlar", "Academic exams"], grades: ["Not sistemleri", "Grading systems"],
  degree: ["Eğitim seviyeleri", "Study levels"], language: ["Öğretim dilleri", "Teaching languages"],
  field: ["Bölüm alanları", "Fields of study"], duration: ["Eğitim süreleri", "Study durations"],
  currency: ["Para birimleri", "Currencies"], fee_type: ["Ücret dönemleri", "Tuition billing periods"],
  intake: ["Başlangıç dönemleri", "Intake options"], periods: ["Üniversitenin başvuru dönemleri", "University application periods"],
};

function CatalogueSelections({ selections, tr }: { selections: PartnerCatalogueSelection[]; tr: boolean }) {
  const [category, setCategory] = useState<PartnerCatalogueSelection["category"] | "all">("all");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [page, setPage] = useState(0);
  const text = (pair: readonly [string, string]) => pair[tr ? 0 : 1];
  const categories = [...new Set(selections.map(row => row.category))];
  const reviewCount = selections.filter(row => !row.options.length).length;
  const visible = selections.filter(row => (category === "all" || row.category === category) && (!reviewOnly || !row.options.length));
  const pageSize = 20;
  const lastPage = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const selectClass = "rounded-md border bg-background px-2 py-1.5";

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="outline">{selections.length - reviewCount} · {tr ? "Eşleşti" : "Matched"}</Badge>
      <Badge variant="secondary">{reviewCount} · {tr ? "Teyit gerekli" : "Needs review"}</Badge>
    </div>
    <div className="flex flex-wrap items-center gap-4 text-sm">
      <label className="flex flex-wrap items-center gap-2">
        {tr ? "Katalog grubu" : "Catalogue group"}
        <select className={selectClass} value={category} onChange={event => {
          setCategory(event.target.value as typeof category);
          setPage(0);
        }}>
          <option value="all">{tr ? "Tümü" : "All"}</option>
          {categories.map(key => <option key={key} value={key}>{text(optionCategories[key])}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={reviewOnly} onChange={event => {
        setReviewOnly(event.target.checked);
        setPage(0);
      }} />{tr ? "Teyit gerekenler" : "Needs review"}</label>
    </div>
    {visible.length ? <div className="overflow-hidden rounded-lg border">
      <div className="hidden grid-cols-2 gap-4 border-b bg-muted/40 px-4 py-2 text-sm font-medium sm:grid" aria-hidden="true">
        <span>{tr ? "Paketteki değer" : "Submitted value"}</span><span>{tr ? "Katalog karşılığı" : "Catalogue match"}</span>
      </div>
      <ul className="divide-y" aria-label={tr ? "Katalog seçenek eşleşmeleri" : "Catalogue option matches"}>
        {visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((row, index) => {
          const level = row.level === "all" ? (tr ? "Tüm seviyeler" : "All levels") : row.level === "unspecified"
            ? (tr ? "Seviye belirtilmemiş" : "Unspecified level") : row.level && text(levels[row.level]);
          const scope = row.programme || (row.field === "programme" ? (tr ? "Program" : "Programme") :
            [partnerIntakeFieldTitle(row.field, tr), level].filter(Boolean).join(" · "));
          return <li className="grid gap-2 px-4 py-3 text-sm sm:grid-cols-2 sm:gap-4" key={currentPage * pageSize + index}>
            <div className="min-w-0 break-words">
              <p className="text-xs text-muted-foreground">{scope}</p><p className="font-medium">{row.value}</p>
            </div>
            <div className="min-w-0 break-words">
              <p className="text-xs text-muted-foreground">{text(optionCategories[row.category])}</p>
              {row.options.length ? row.options.map(option => <p key={option.id} className="font-medium">
                {option.label}{option.value !== option.label && row.category !== "periods" &&
                  <span className="ms-2 text-xs font-normal text-muted-foreground">{option.value}</span>}
              </p>) : <p className="text-muted-foreground">{tr ? "Eşleşme bekliyor" : "Awaiting a match"}</p>}
            </div>
          </li>;
        })}
      </ul>
    </div> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">{tr ? "Bu görünümde eşleşme yok." : "No matches in this view."}</p>}
    {lastPage > 0 && <div className="flex items-center justify-end gap-2">
      <span className="text-sm text-muted-foreground">{currentPage + 1} / {lastPage + 1}</span>
      <Button type="button" size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{tr ? "Önceki" : "Previous"}</Button>
      <Button type="button" size="sm" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>{tr ? "Sonraki" : "Next"}</Button>
    </div>}
  </div>;
}

export function PartnerCatalogPreview({ path, tr, revision }: { path: string; tr: boolean; revision: number }) {
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get("preview") === "catalog");
  const [field, setField] = useState<PartnerCatalogField | "all">("all");
  const text = (pair: readonly [string, string]) => pair[tr ? 0 : 1];
  const title = tr ? "Katalog eşleşmeleri" : "Catalogue matches";
  const query = useQuery({
    queryKey: [path, "catalog-preview", revision],
    queryFn: async (): Promise<Preview> => {
      const response = await apiFetch(path + "/partner-intake/catalog-preview", { cache: "no-store" });
      if (!response.ok) throw new Error("Catalogue preview unavailable");
      return response.json();
    },
    enabled: open, retry: false, refetchOnMount: "always",
  });
  const preview = query.data;
  const visible = preview?.changes.filter(change => field === "all" || field === change.field) ?? [];
  const statusCount = (status: keyof typeof labels) => preview?.changes.filter(change => change.status === status).length ?? 0;
  const programs = new Map(preview?.programs.map(program => [program.id, program]));

  function values(entries: readonly string[], empty: string) {
    if (!entries.length) return <span className="text-muted-foreground">{empty}</span>;
    return <ul className="space-y-1">{entries.map((entry, index) => <li className="whitespace-pre-wrap break-words" key={index}>{entry}</li>)}</ul>;
  }

  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="sm" variant="outline"><GitCompareArrows className="size-4" />{title}</Button></DialogTrigger>
    <DialogContent className="flex max-h-[88dvh] w-[calc(100%-1.25rem)] max-w-5xl flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="shrink-0 border-b px-5 py-4 pe-10 sm:px-6">
        <DialogTitle className="flex items-center gap-2 text-lg"><ClipboardList className="size-5 text-primary" />{title}</DialogTitle>
        {preview && <p className="text-sm text-muted-foreground">{preview.university} · {preview.academicYear}–{preview.academicYear + 1}</p>}
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
        {query.isPending && <p role="status" className="text-sm text-muted-foreground">{tr ? "Katalog kayıtları okunuyor…" : "Reading catalogue records…"}</p>}
        {query.isError && <div className="flex flex-wrap items-center gap-3" role="alert">
          <p className="text-sm text-destructive">{tr ? "Önizleme yüklenemedi." : "The preview could not be loaded."}</p>
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>{tr ? "Tekrar dene" : "Try again"}</Button>
        </div>}
        {preview && <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{preview.published ? (tr ? "Paket yayımlanmış" : "Package published") :
              preview.reviewed ? (tr ? "Yayım öncesi" : "Before publication") : (tr ? "Admin onayı bekliyor" : "Awaiting administrator approval")}</Badge>
          </div>
          <Tabs defaultValue={new URLSearchParams(window.location.search).get("preview") === "catalog" ? "changes" : "options"}>
            <TabsList className="mb-2">
              <TabsTrigger value="options">{tr ? "Seçenek eşleşmeleri" : "Option matches"}</TabsTrigger>
              <TabsTrigger value="changes">{tr ? "Kayıt önizlemesi" : "Record preview"}</TabsTrigger>
            </TabsList>
            <TabsContent value="options"><CatalogueSelections selections={preview.selections} tr={tr} /></TabsContent>
            <TabsContent value="changes" className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {(["proposed", "review", "missing"] as const).filter(status => statusCount(status) > 0).map(status =>
                  <Badge key={status} variant="secondary">{statusCount(status)} · {text(labels[status])}</Badge>)}
              </div>
              <div className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm">
                <p>{tr
                  ? `${preview.programs.length} aktif Katalog programı · Paketten ${preview.packagePrograms.matched} eşleşen, ${preview.packagePrograms.unresolved} eşleşme bekleyen satır`
                  : `${preview.programs.length} active catalogue programmes · ${preview.packagePrograms.matched} matched and ${preview.packagePrograms.unresolved} unresolved package rows`}</p>
                {preview.documentEvidenceOnly && <p className="text-muted-foreground">{tr
                  ? "Test üniversitesi için öneriler, okunmuş belgelerdeki bilgilere dayanır."
                  : "Proposed values for this test institution are based on its processed source documents."}</p>}
              </div>
              <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {tr ? "Alan" : "Field"}
                <select className="max-w-full rounded-md border bg-background px-2 py-1.5" value={field} onChange={event => setField(event.target.value as typeof field)}>
                  <option value="all">{tr ? "Tüm alanlar" : "All fields"}</option>
                  {[...new Set(preview.changes.map(change => change.field))].map(key =>
                    <option key={key} value={key}>{partnerIntakeFieldTitle(key, tr)}</option>)}
                </select>
              </label>
              <div className="space-y-3">
                {visible.map((change, index) => <section key={`${change.field}-${change.target}-${change.level ?? ""}-${index}`} className="rounded-lg border">
                  <header className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/30 px-4 py-3">
                    <div>
                      <h4 className="text-sm font-semibold">{[partnerIntakeFieldTitle(change.field, tr), change.level && text(levels[change.level]), change.label].filter(Boolean).join(" · ")}</h4>
                      <p className="mt-1 text-xs text-muted-foreground">{text(destinations[change.target])}</p>
                    </div>
                    <Badge variant={change.status === "review" ? "secondary" : "outline"}>{text(labels[change.status])}</Badge>
                  </header>
                  <div className="grid gap-4 px-4 py-3 text-sm sm:grid-cols-2">
                    <div className="min-w-0">
                      <p className="mb-1 font-medium">{tr ? "Katalogdaki mevcut değer" : "Current catalogue value"}</p>
                      {!change.current.length && <span className="text-muted-foreground">{tr ? "Eşleşen kayıt yok" : "No matching record"}</span>}
                      {change.current.map((group, groupIndex) => <div key={groupIndex} className="mb-2">
                        {group.programIds && <details className="mb-0.5 text-xs text-muted-foreground">
                          <summary className="cursor-pointer">{group.programIds.length} {tr ? "program" : "programmes"}</summary>
                          <ProgramNames ids={group.programIds} programs={programs} />
                        </details>}
                        {values(group.values, tr ? "Henüz girilmemiş" : "None recorded")}
                      </div>)}
                    </div>
                    <div className="min-w-0">
                      <p className="mb-1 font-medium">{tr ? "Önerilen değer" : "Proposed value"}</p>
                      {values(change.proposed, tr ? "Bilgi bekleniyor" : "Awaiting information")}
                      {change.sources.length > 0 && <p className="mt-2 break-words text-xs text-muted-foreground">{change.sources.join(" · ")}</p>}
                    </div>
                  </div>
                  {change.reasons.some(reason => reason !== "missingEvidence" && reason !== "noProgram") &&
                    <ul className="space-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
                      {change.reasons.filter(reason => reason !== "missingEvidence" && reason !== "noProgram").map(reason => <li key={reason}>{text(reviewReasons[reason])}</li>)}
                    </ul>}
                </section>)}
              </div>
            </TabsContent>
          </Tabs>
        </div>}
      </div>
    </DialogContent>
  </Dialog>;
}

function ProgramNames({ ids, programs }: { ids: number[]; programs: Map<number, Preview["programs"][number]> }) {
  return <ul className="mt-1 max-h-32 overflow-y-auto ps-3">
    {ids.map(id => {
      const program = programs.get(id);
      return program && <li key={id}>{[program.name, program.degree, program.language].filter(Boolean).join(" · ")}</li>;
    })}
  </ul>;
}

export function PartnerCatalogReviewControls({ review, link, tr, busy }: {
  review: PartnerCatalogueReview; link: (key: string, optionId: number) => void; tr: boolean; busy: boolean;
}) {
  const [value, setValue] = useState("");
  const [optionId, setOptionId] = useState("");
  const row = review.rows.find(item => item.key === value);
  const options = row ? review[row.kind === "document" ? "documents" : row.kind] : [];
  return <details className="space-y-2 rounded-lg border bg-muted/30 p-3">
    <summary className="cursor-pointer text-sm font-semibold">
      {tr ? "Katalog eşleştirmesi bekleyen değerler" : "Values awaiting a catalogue match"} · {review.rows.length}
    </summary>
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid flex-1 gap-1 text-sm">{tr ? "Paketteki değer" : "Submitted value"}
        <select className="h-9 rounded-md border bg-background px-2" aria-label={tr ? "Paketteki değer" : "Submitted value"} value={row?.key ?? ""} onChange={event => {
          setValue(event.target.value);
          setOptionId("");
        }}><option value="">—</option>{review.rows.map(item => <option key={item.key} value={item.key}>
          {[item.name, item.minimum, item.scope && levels[item.scope][tr ? 0 : 1]].filter(Boolean).join(" · ")}
        </option>)}</select>
      </label>
      <label className="grid flex-1 gap-1 text-sm">{tr ? "Katalog seçeneği" : "Catalogue option"}
        <select className="h-9 rounded-md border bg-background px-2" aria-label={tr ? "Katalog seçeneği" : "Catalogue option"} value={optionId} disabled={!row}
          onChange={event => setOptionId(event.target.value)}><option value="">—</option>{options.map(item =>
            <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </label>
      <Button type="button" size="sm" variant="outline" disabled={!row || !optionId || busy}
        onClick={() => { if (row) link(row.key, Number(optionId)); }}>{tr ? "Eşleştir" : "Link option"}</Button>
    </div>
  </details>;
}
