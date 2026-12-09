import { useMemo, useState } from "react";
import { LibraryBig, Pencil, Search } from "lucide-react";
import {
  catalogueText, matchCatalogueChoice, partnerCatalogueLevel, programmeAdmissionField, programmeFeeColumns, programmePolicyDetails,
  programmePolicyFromDetails, programmePolicyLines, programmePolicyMode, programmeSourceLines, programmeUniversityLines,
  type PartnerCatalogPreviewResponse, type PartnerCatalogueReviewAction, type PartnerFeeField, type PartnerIntakeField,
  type PartnerIntakeView, type PartnerProgrammePolicyValues, type PartnerProgrammePublication, type PartnerProgramRow,
} from "@workspace/api-zod/university-partner-intake";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/use-i18n";
import { partnerIntakeFieldTitle } from "./PartnerDocumentIntake";
import { partnerProgramWarnings } from "./PartnerIntakeExtras";
import { PartnerStructuredField } from "./PartnerStructuredFields";

type Copy = (en: string, tr: string) => string;
type Preview = PartnerCatalogPreviewResponse;
type PolicyMode = ReturnType<typeof programmePolicyMode>;
type ProgrammeFilter = "all" | "specific" | "unmatched";
const admissionFields = ["process", "requiredDocuments", "calendar", "minimumGrade", "ageLimit", "academicExams",
  "languageScores", "excludedNationalities"] as const satisfies readonly PartnerIntakeField[];
const feeFields = ["applicationFee", "enrollmentFee", "deposit", "refunds"] as const satisfies readonly PartnerIntakeField[];
const policyFields = [...admissionFields, ...feeFields];
const policyCatalogue = {
  requiredDocuments: "documents", calendar: "intake", minimumGrade: "grades",
  academicExams: "academicExams", languageScores: "exams", applicationFee: "currency", enrollmentFee: "currency", deposit: "currency",
} as const;
type PolicyCatalogueCategory = (typeof policyCatalogue)[keyof typeof policyCatalogue];
export const programmePolicyGroup = (field: PartnerIntakeField) =>
  feeFields.some(fee => fee === field) ? "fees" : "admission";

const programmeViewTitle = (copy: Copy, mode: PolicyMode) => mode === "override" ?
  copy("Programme override", "Programa özel kural") : mode === "source" ?
    copy("Programme source", "Program belgesinden") : copy("University default", "Üniversitenin genel kuralı");
const currencyAmount = (amount: string | undefined, currency: string | undefined) => [amount, currency].filter(Boolean).join(" ");
const pageSize = 12;

type CataloguePublicationControls = {
  state: PartnerProgrammePublication;
  busy: boolean;
  error?: string;
  approve: (proposalIds: string[]) => Promise<boolean>;
  publish: () => Promise<boolean>;
};
const publicationMessages = {
  document: "partnerIntake.catalogueProgrammeDocument",
  identity: "partnerIntake.catalogueProgrammeFields",
  catalog: "partnerIntake.catalogueProgrammeFields",
  duplicate: "partnerIntake.catalogueProgrammeDuplicate",
  price: "partnerIntake.catalogueProgrammePrice",
} as const;

function PolicyValues({ title, values, empty }: { title: string; values: string[]; empty: string }) {
  return <div className="min-w-0 rounded-lg border bg-muted/25 px-3 py-2.5 text-sm">
    <p className="mb-1 text-xs font-semibold text-muted-foreground">{title}</p>
    {values.length ? <ul className="space-y-1 break-words">
      {values.map((value, index) => <li key={index} className="whitespace-pre-line">{value}</li>)}
    </ul> : <p className="text-muted-foreground">{empty}</p>}
  </div>;
}

export function PartnerProgrammeList({ view, preview, tr, edit, publication }: {
  view: PartnerIntakeView; preview?: Preview; tr: boolean;
  edit?: (row: PartnerProgramRow, field?: PartnerIntakeField) => void;
  publication?: CataloguePublicationControls;
}) {
  const { t } = useI18n();
  const copy: Copy = (en, turkish) => tr ? turkish : en;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ProgrammeFilter>("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmSave, setConfirmSave] = useState(false);
  const rows = useMemo(() => (view.programs ?? []).map(row => {
    const match = preview?.programmeMatches?.[row.id];
    const policy = view.programmePolicies?.[row.id];
    const specific = policyFields.flatMap<{ field: PartnerIntakeField; mode: PolicyMode }>(field => {
      const mode = programmePolicyMode(view, row, field, match);
      if (mode === "inherit" && !policy?.inherit.includes(field)) return [];
      return [{ field, mode }];
    });
    const intakeRules = Object.entries(policy?.periods ?? {}).flatMap(([id, scope]) => {
      const period = view.programmePeriods?.find(item => item.id === Number(id));
      const label = period ? [period.term, period.campus].filter(Boolean).join(" · ") : `#${id}`;
      return policyFields.filter(field => scope.overrides[field] !== undefined).map(field => ({ id, field, label, values: scope.overrides }));
    });
    return { row, match, specific, intakeRules };
  }), [view, preview?.programmeMatches]);
  const keyword = catalogueText(search);
  const visible = rows.filter(({ row, match, specific, intakeRules }) => {
    if (filter === "specific" && !intakeRules.length && specific.every(entry => entry.mode === "inherit")) return false;
    if (filter === "unmatched" && match) return false;
    const values = row.values;
    return catalogueText([values.name, values.degree, values.language, values.intakes].filter(Boolean).join(" ")).includes(keyword);
  });
  const lastPage = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * pageSize;
  const catalogue = preview?.review?.catalogue;
  const universityConfirmed = new Set(view.details?.approvedProgramIds);
  const empty = copy("No value in the package", "Pakette değer yok");
  const approval = publication?.state.approval;
  const approved = new Set(approval?.current ? approval.proposalIds : []);
  const ready = (id: string) => {
    const status = publication?.state.rows[id]?.status;
    return status === "create" || status === "update";
  };
  const selectedReady = [...selected].filter(ready);
  const visibleReady = visible.map(({ row }) => row.id).filter(ready);
  const allVisibleSelected = visibleReady.length > 0 && visibleReady.every(id => selected.has(id));
  const someVisibleSelected = visibleReady.some(id => selected.has(id));

  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{copy(
      "Review fees and admissions for each programme. University defaults apply unless the programme has a specific value.",
      "Program bazında ücretleri ve kabul koşullarını inceleyin. Programa özel değer bulunmayan alanlarda üniversitenin genel kuralı geçerli olur.",
    )}</p>
    {publication && <div className="space-y-2 rounded-lg border bg-muted/25 p-3">
      <p className="text-sm text-muted-foreground">{t("partnerIntake.catalogueProgrammeHint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={allVisibleSelected || (someVisibleSelected ? "indeterminate" : false)}
            disabled={publication.busy || !visibleReady.length}
            onCheckedChange={checked => setSelected(previous => {
              const next = new Set(previous);
              for (const id of visibleReady) {
                if (checked) next.add(id); else next.delete(id);
              }
              return next;
            })} />
          {t("common.selectAll")}
        </label>
        <span className="text-xs text-muted-foreground" role="status">{t("partnerIntake.selectedCount", { count: selectedReady.length })}</span>
        <Button type="button" size="sm" variant="outline" className="ms-auto" disabled={publication.busy || !selectedReady.length}
          onClick={() => { void publication.approve(selectedReady).then(saved => { if (saved) setSelected(new Set()); }); }}>
          {t("partnerIntake.approveCatalogueProgrammes")}
        </Button>
        <Button type="button" size="sm" disabled={publication.busy || !approval?.current} onClick={() => setConfirmSave(true)}>
          {t("partnerIntake.saveCatalogueProgrammes")}
        </Button>
      </div>
      {approval && !approval.current && <p className="text-sm text-amber-800 dark:text-amber-300" role="status">
        {t("partnerIntake.catalogueProgrammeChanged")}
      </p>}
    </div>}
    <div className="flex flex-col gap-2 sm:flex-row">
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
        <Input className="ps-9" type="search" aria-label={copy("Search programme proposals", "Program önerilerini ara")}
          placeholder={copy("Search name, level, language or intake", "Ad, seviye, dil veya dönem ara")}
          value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
      </div>
      <select className="h-9 rounded-md border bg-background px-2.5 text-sm" value={filter}
        aria-label={copy("Filter programme proposals", "Program önerilerini filtrele")}
        onChange={event => { setFilter(event.target.value as ProgrammeFilter); setPage(0); }}>
        <option value="all">{copy("All programmes", "Tüm programlar")} ({rows.length})</option>
        <option value="specific">{copy("Programme-specific values", "Programa özel değerler")}</option>
        {preview && <option value="unmatched">{copy("Awaiting a catalogue match", "Katalog eşleşmesi bekleyenler")}</option>}
      </select>
    </div>
    <ul className="space-y-2" aria-label={copy("Programme proposals", "Program önerileri")}>
      {visible.slice(start, start + pageSize).map(({ row, match, specific, intakeRules }) => {
        const { name, degree, language, intakes, duration, tuitionFee, discountedFee, currency, feeType } = row.values;
        const title = name || copy("Unnamed programme", "Adı eksik program");
        const destination = publication?.state.rows[row.id];
        return <li key={row.id} className="space-y-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            {publication && ready(row.id) && <Checkbox checked={selected.has(row.id)} className="my-0.5"
              aria-label={t("partnerIntake.selectCatalogueProgramme", { name: title })} disabled={publication.busy}
              onCheckedChange={checked => setSelected(previous => {
                const next = new Set(previous);
                if (checked) next.add(row.id); else next.delete(row.id);
                return next;
              })} />}
            <div className="min-w-0 flex-1">
              <h3 className="break-words text-sm font-semibold">{title}</h3>
              <p className="mt-1 break-words text-xs text-muted-foreground">{[degree, language, duration, intakes].filter(Boolean).join(" · ")}</p>
            </div>
            {destination?.status === "saved" && destination.programId && <Button size="sm" variant="outline" asChild>
              <a href={import.meta.env.BASE_URL.replace(/\/$/, "") + "/admin/catalog?tab=programs&sourceId=" + destination.programId}>
                {t("partnerIntake.openCatalogueProgramme")}
              </a>
            </Button>}
            {edit && destination?.status !== "saved" && <Button type="button" size="sm" variant="outline" disabled={publication?.busy} onClick={() => edit(row)}
              aria-label={t("partnerIntake.editCatalogueProgramme", { name: title })}>
              <Pencil className="size-3.5" />{t("common.edit")}
            </Button>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {tuitionFee && <p className="font-medium">
              <span className="text-muted-foreground">{copy("Tuition", "Öğrenim ücreti")}</span> {currencyAmount(tuitionFee, currency)}{feeType && ` · ${feeType}`}
            </p>}
            {discountedFee && <p className="font-medium">
              <span className="text-muted-foreground">{copy("Discounted", "İndirimli")}</span> {currencyAmount(discountedFee, currency)}
            </p>}
            {preview && <Badge variant="outline" className={match ? "text-emerald-700 dark:text-emerald-300" : "border-amber-200 text-amber-800 dark:border-amber-800 dark:text-amber-200"}>
              {match ? copy("Catalogue match", "Katalog eşleşmesi var") : copy("Awaiting catalogue match", "Katalog eşleşmesi bekliyor")}
            </Badge>}
            {universityConfirmed.has(row.id) && <Badge variant="outline" className="font-medium text-emerald-700 dark:text-emerald-300">{t("partnerIntake.programmeConfirmed")}</Badge>}
            {approved.has(row.id) && <Badge variant="outline" className="text-emerald-700 dark:text-emerald-300">{t("common.approved")}</Badge>}
            {destination?.inactive && <Badge variant="secondary">{t("common.inactive")}</Badge>}
          </div>
          {!!row.issues.length && <p className="break-words text-xs text-amber-800 dark:text-amber-300">{partnerProgramWarnings(row, copy).join(" · ")}</p>}
          {destination?.reason && <p className="text-xs text-muted-foreground">{t(publicationMessages[destination.reason])}</p>}
          {specific.length + intakeRules.length > 0 ? <details className="rounded-lg border bg-muted/20 px-3 py-2 text-sm">
            <summary className="cursor-pointer font-medium">
              {copy("Programme policy decisions", "Program koşulu seçimleri")} · {specific.length + intakeRules.length}
            </summary>
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {specific.map(({ field, mode }) => <li key={field} className="min-w-0">
                <PolicyValues title={`${partnerIntakeFieldTitle(field, tr)} · ${programmeViewTitle(copy, mode)}`}
                  values={mode === "override" ? programmePolicyLines(view.programmePolicies?.[row.id]?.overrides ?? {}, field, catalogue, tr) :
                    mode === "source" ? programmeSourceLines(view, row, field, match) :
                      programmeUniversityLines(view, row, field, catalogue, tr)} empty={empty} />
              </li>)}
              {intakeRules.map(({ label, id, field, values }) => <li key={`${id}:${field}`} className="min-w-0">
                <PolicyValues title={`${label} · ${partnerIntakeFieldTitle(field, tr)}`}
                  values={programmePolicyLines(values, field, catalogue, tr)} empty={empty} />
              </li>)}
            </ul>
          </details> : <p className="text-xs text-muted-foreground">{copy("Uses the university’s general admissions and fees.", "Üniversitenin genel kabul ve ücret kurallarını kullanır.")}</p>}
        </li>;
      })}
    </ul>
    {publication && <Dialog open={confirmSave} onOpenChange={open => { if (!publication.busy) setConfirmSave(open); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("partnerIntake.saveCatalogueProgrammes")}</DialogTitle>
          <DialogDescription>{t("partnerIntake.confirmCatalogueProgrammes", { count: approved.size })}</DialogDescription>
        </DialogHeader>
        <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
          {rows.filter(({ row }) => approved.has(row.id)).map(({ row }) => <li key={row.id}>
            {[row.values.name, row.values.degree, row.values.language,
              currencyAmount(row.values.tuitionFee, row.values.tuitionFee ? row.values.currency : undefined),
              publication.state.rows[row.id]?.inactive && t("common.inactive")].filter(Boolean).join(" · ")}
          </li>)}
        </ul>
        {publication.error && <p className="text-sm text-destructive" role="alert">{publication.error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={publication.busy} onClick={() => setConfirmSave(false)}>{t("common.cancel")}</Button>
          <Button type="button" disabled={publication.busy || !approval?.current} onClick={() => {
            void publication.publish().then(saved => { if (saved) setConfirmSave(false); });
          }}>{t("common.confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
    {!visible.length && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
      {rows.length ? copy("No programme proposals match these filters.", "Bu filtrelere uyan program önerisi yok.") :
        copy("No programme list was supplied in this package.", "Bu pakette program listesi bulunmuyor.")}
    </p>}
    {lastPage > 0 && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <p role="status">{start + 1}–{Math.min(visible.length, start + pageSize)} / {visible.length}</p>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{copy("Previous", "Önceki")}</Button>
        <Button type="button" size="sm" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>{copy("Next", "Sonraki")}</Button>
      </div>
    </div>}
  </div>;
}

type PolicyEditorProps = {
  row: PartnerProgramRow; view: PartnerIntakeView; preview: Preview; tr: boolean; busy: boolean;
  save: (action: PartnerCatalogueReviewAction) => void;
  manageCatalogue: (field: PartnerIntakeField, category: PolicyCatalogueCategory, periodId?: number) => void;
};

export function PartnerProgrammePolicies({ group, initialField, initialPeriodId, ...props }: PolicyEditorProps & {
  group: "admission" | "fees"; initialField?: PartnerIntakeField; initialPeriodId?: number;
}) {
  const [periodId, setPeriodId] = useState(initialPeriodId);
  const periodOptions = props.preview.review?.catalogue.periods ?? [];
  const fields = group === "fees" ? feeFields : periodId === undefined ? admissionFields : admissionFields.filter(item => programmeAdmissionField.safeParse(item).success);
  const [field, setField] = useState<PartnerIntakeField>(() =>
    initialField && fields.some(item => item === initialField) ? initialField : fields[0]);
  const match = props.preview.programmeMatches?.[props.row.id];
  const general = props.view.programmePolicies?.[props.row.id];
  const period = periodId === undefined ? undefined : general?.periods?.[String(periodId)];
  const retiredPeriods = Object.keys(general?.periods ?? {}).filter(id => !periodOptions.some(item => String(item.id) === id));
  const raw = periodId === undefined ? general?.overrides[field] : period?.overrides[field];
  const mode = periodId === undefined ? programmePolicyMode(props.view, props.row, field, match) : raw === undefined ? "inherit" : "override";
  return <div className="space-y-3">
    {group === "admission" && (periodOptions.length > 0 || retiredPeriods.length > 0) && <label className="grid gap-1.5 text-sm font-medium">
      {props.tr ? "Kabul koşulunun dönemi" : "Admission rule intake"}
      <select className="h-9 w-full rounded-md border bg-background px-2 text-sm sm:max-w-sm" value={periodId ?? ""} disabled={props.busy}
        onChange={event => {
          const id = event.target.value ? Number(event.target.value) : undefined;
          setPeriodId(id);
          if (id && !programmeAdmissionField.safeParse(field).success) setField("minimumGrade");
        }}>
        <option value="">{props.tr ? "Program geneli" : "Programme default"}</option>
        {periodOptions.map(item => <option key={item.id} value={item.id}>
          {[item.term, item.campus, props.preview.academicYear].filter(Boolean).join(" · ")}
        </option>)}
        {retiredPeriods.map(id => <option key={id} value={id}>{props.tr ? "Arşivlenen dönem" : "Inactive intake"} #{id}</option>)}
      </select>
    </label>}
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={props.tr ? "Program koşulu" : "Programme condition"}>
      {fields.map(item => {
        const specific = periodId === undefined ? programmePolicyMode(props.view, props.row, item, match) !== "inherit" : period?.overrides[item] !== undefined;
        return <Button key={item} type="button" disabled={props.busy} variant="outline" size="sm" aria-pressed={field === item}
          className="h-auto min-h-8 whitespace-normal px-2.5 py-1 text-start aria-pressed:border-primary/45 aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={() => setField(item)}>
          {partnerIntakeFieldTitle(item, props.tr)}
          {specific && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label={props.tr ? "Programa özel" : "Programme-specific"} />}
        </Button>;
      })}
    </div>
    <ProgrammePolicyField key={JSON.stringify([field, periodId, mode, raw])} {...props} field={field} mode={mode} periodId={periodId} />
  </div>;
}

function ProgrammePolicyField({ row, view, preview, tr, busy, save, field, mode, periodId, manageCatalogue }: PolicyEditorProps & {
  field: PartnerIntakeField; mode: PolicyMode; periodId?: number;
}) {
  const { t, lang } = useI18n();
  const copy: Copy = (en, turkish) => tr ? turkish : en;
  const catalogue = preview.review?.catalogue;
  const match = preview.programmeMatches?.[row.id];
  const policy = view.programmePolicies?.[row.id];
  const scoped = (periodId === undefined ? policy?.overrides : policy?.periods?.[String(periodId)]?.overrides) ?? {};
  const level = partnerCatalogueLevel(row.values.degree) ?? "bachelor";
  const source = programmeSourceLines(view, row, field, match);
  const university = programmeUniversityLines(view, row, field, catalogue, tr);
  const programmeDefaultMode = programmePolicyMode(view, row, field, match);
  const programmeDefault = programmeDefaultMode === "override" ? programmePolicyLines(policy?.overrides ?? {}, field, catalogue, tr) :
    programmeDefaultMode === "source" ? source : university;
  const inherited = periodId === undefined ? university : programmeDefault;
  const [details, setDetails] = useState(() => {
    const initial = programmePolicyDetails(scoped, field, level);
    if (scoped[field] !== undefined || mode !== "source" || !Object.hasOwn(programmeFeeColumns, field)) return initial;
    const fee = field as PartnerFeeField;
    const amount = row.values[programmeFeeColumns[fee]];
    const currency = matchCatalogueChoice(catalogue?.currency ?? [], row.values.currency ?? "");
    return amount ? { fees: { [fee]: { rows: [{ title: copy("All applicants", "Tüm adaylar"), amount,
      currency: currency?.value ?? row.values.currency ?? "", currencyOptionId: currency?.id, due: "" }], none: false } } } : initial;
  });
  const [answer, setAnswer] = useState(field === "process" || field === "refunds" ? scoped[field] ?? (mode === "source" ? source[0] : "") ?? "" : "");
  const [editing, setEditing] = useState(mode === "override");
  const active = mode === "override" ? programmePolicyLines(scoped, field, catalogue, tr) : mode === "source" ? source : inherited;
  const savePolicy = (change: { mode: "override"; values: PartnerProgrammePolicyValues } | { mode: "inherit" } | { mode: "source" }) =>
    save({ action: "programme-policy", id: row.id, field, change, periodId });
  const label = partnerIntakeFieldTitle(field, tr);
  const catalogueCategory = policyCatalogue[field as keyof typeof policyCatalogue];

  return <section className="space-y-3 rounded-lg border p-3 sm:p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{label}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{periodId === undefined ? programmeViewTitle(copy, mode) : mode === "override" ?
          copy("Intake override", "Döneme özel kural") : copy("Programme default", "Programın genel kuralı")}</Badge>
        {catalogueCategory && <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-primary" disabled={busy}
          aria-label={copy(`Catalogue options for ${label}`, `${label} için Katalog seçenekleri`)}
          onClick={() => manageCatalogue(field, catalogueCategory, periodId)}>
          <LibraryBig className="size-3.5" />{copy("Catalogue", "Katalog")}
        </Button>}
      </div>
    </header>
    <div className="grid gap-2 sm:grid-cols-2">
      <PolicyValues title={periodId === undefined ? copy("University default", "Üniversitenin genel kuralı") :
        copy("Programme default", "Programın genel kuralı")} values={inherited}
        empty={copy("No general value recorded.", "Genel bir değer girilmemiş.")} />
      <PolicyValues title={copy("Proposed programme value", "Program için önerilen değer")} values={active}
        empty={copy("No programme value recorded.", "Program için değer girilmemiş.")} />
    </div>
    {periodId === undefined && source.length > 0 && mode !== "source" && <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">{copy("View programme source value", "Program belgesindeki değeri göster")}</summary>
      <div className="mt-2"><PolicyValues title={copy("Programme source", "Program belgesinden")} values={source} empty="" /></div>
    </details>}
    <div className="flex flex-wrap gap-2">
      {!editing && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
        <Pencil className="size-3.5" />{copy("Set programme value", "Programa özel değer gir")}
      </Button>}
      {mode !== "inherit" && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => savePolicy({ mode: "inherit" })}>
        {periodId === undefined ? copy("Use university default", "Üniversitenin genel kuralını kullan") :
          copy("Use programme default", "Programın genel kuralını kullan")}
      </Button>}
      {periodId === undefined && mode !== "source" && source.length > 0 && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => savePolicy({ mode: "source" })}>
        {copy("Use programme source", "Program belgesindeki değeri kullan")}
      </Button>}
    </div>
    {editing && (field === "applicationFee" || field === "deposit") && <p className="text-xs text-muted-foreground">{copy(
      "To publish a fee to the Catalogue, enter one All applicants amount in the programme’s currency and leave the payment timing blank.",
      "Ücreti Katalog’a aktarmak için Tüm başvuranlar adıyla programın para biriminde tek tutar girin ve ödeme zamanı alanını boş bırakın.",
    )}</p>}
    {editing && (field === "process" || field === "refunds" ? <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      savePolicy({ mode: "override", values: { [field]: answer } });
    }}>
      <Textarea aria-label={label} rows={4} maxLength={2200} value={answer} disabled={busy} onChange={event => setAnswer(event.target.value)} />
      <Button type="submit" size="sm" disabled={busy || !answer.trim()}>{copy("Save programme value", "Program değerini kaydet")}</Button>
    </form> : <PartnerStructuredField field={field} programmeLevel={level} details={details} disabled={busy}
      data={{ answers: {}, findings: {}, documents: [], submittedAt: view.submittedAt, university: preview.university, academicYear: preview.academicYear,
        revision: preview.revision, aiEnabled: false, catalogue, countries: preview.review?.countries }}
      programs={[]} locale={lang}
      t={(key, params) => key === "partnerIntake.confirmAnswer" ? copy("Save programme value", "Program değerini kaydet") : t(key, params)}
      update={patch => setDetails(previous => ({ ...previous, ...patch }))}
      confirm={patch => savePolicy({ mode: "override", values: programmePolicyFromDetails(patch, field, level) })} />)}
  </section>;
}
