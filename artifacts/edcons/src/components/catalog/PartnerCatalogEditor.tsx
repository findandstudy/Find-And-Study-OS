import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { academicExamRule, examRule, type ExamRule } from "@workspace/api-zod/exams";
import { gradeRule, type GradeRule } from "@workspace/api-zod/grades";
import {
  catalogueText, matchCatalogueChoice, partnerCatalogueReviewInput, partnerFeeFields, partnerProgramCatalogue, partnerProgramEdit,
  type PartnerCatalogChoice, type PartnerCatalogPreviewResponse, type PartnerCatalogue, type PartnerCatalogueDefinition,
  type PartnerCatalogueReviewAction, type PartnerCatalogueSelection, type PartnerFeeField, type PartnerIntakeField, type PartnerIntakeView,
  type PartnerProgramEdit, type PartnerProgramRow,
} from "@workspace/api-zod/university-partner-intake";
import { ArrowLeft, LibraryBig, Pencil, Plus, Search } from "lucide-react";
import { MultiSelectFilter } from "@/components/admin/MultiSelectFilter";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/use-i18n";
import { apiFetch } from "@/lib/apiFetch";
import { PartnerStructuredField, structuredPartnerFields } from "./PartnerStructuredFields";
import { partnerIntakeFieldTitle } from "./PartnerDocumentIntake";
import { PartnerProgrammePolicies, programmePolicyGroup } from "./PartnerProgrammeReview";

type DefinitionChoice = PartnerCatalogChoice & { rule?: ExamRule | GradeRule };
type Copy = (en: string, tr: string) => string;
export type PartnerCatalogEdit =
  | { mode: "link" | "create"; row: PartnerCatalogueSelection }
  | { mode: "update"; row: PartnerCatalogueSelection; optionId: number }
  | { mode: "answer"; field: PartnerIntakeField }
  | { mode: "programme"; row: PartnerProgramRow; field?: PartnerIntakeField; periodId?: number };
type Review = NonNullable<PartnerCatalogPreviewResponse["review"]>;
type FormProps = { copy: Copy; save: (action: PartnerCatalogueReviewAction) => void; busy: boolean };
type MatchEdit = Extract<PartnerCatalogEdit, { row: PartnerCatalogueSelection }>;
type ProgrammeOptionCategory = Extract<PartnerCatalogueReviewAction, { action: "programme-catalogue-option" }>["category"];
type ProgrammeCatalogueScope = {
  field: PartnerCatalogueSelection["field"]; category: ProgrammeOptionCategory; label: string; periodId?: number;
};
const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium">{label}{children}</label>;
}

function choices(catalogue: PartnerCatalogue, category: PartnerCatalogueSelection["category"]): DefinitionChoice[] {
  return category === "periods" ? catalogue.periods.map(period => ({
    id: period.id, value: period.term, label: [period.term, period.campus].filter(Boolean).join(" · "),
  })) : catalogue[category];
}

function LinkForm({ row, options, copy, save, busy }: FormProps & { row: PartnerCatalogueSelection; options: DefinitionChoice[] }) {
  const multiple = row.field === "programme" && row.category === "intake";
  const [ids, setIds] = useState(row.options.map(item => item.id));
  const [search, setSearch] = useState("");
  const find = catalogueText(search);
  const results = options.filter(item => [item.label, item.value, ...(item.aliases ?? [])].some(value => catalogueText(value).includes(find)));
  return <form className="space-y-3" onSubmit={event => {
    event.preventDefault();
    if (row.key && ids.length) save({ action: "link", key: row.key, optionIds: ids });
  }}>
    <div className="relative"><Search className="absolute start-3 top-2.5 size-4 text-muted-foreground" />
      <Input className="ps-9" aria-label={copy("Search catalogue options", "Katalog seçeneklerini ara")}
        placeholder={copy("Search by name or code", "Ad veya kodla ara")} value={search} onChange={event => setSearch(event.target.value)} /></div>
    <div className="max-h-64 divide-y overflow-y-auto rounded-lg border">
      {results.map(option => <label key={option.id} className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-sm hover:bg-muted/40">
        <input className="mt-1 accent-primary" type={multiple ? "checkbox" : "radio"} name="catalogue-match" checked={ids.includes(option.id)}
          onChange={event => setIds(multiple ? event.target.checked ? [...ids, option.id] : ids.filter(id => id !== option.id) : [option.id])} />
        <span className="min-w-0 break-words">{option.label}
          {option.label !== option.value && <span className="ms-2 text-xs text-muted-foreground">{option.value}</span>}
        </span>
      </label>)}
      {!results.length && <p className="p-3 text-sm text-muted-foreground">{copy("No options found.", "Seçenek bulunamadı.")}</p>}
    </div>
    <Button type="submit" disabled={busy || ids.length === 0 || ids.length > 20}>{copy("Save match", "Eşleşmeyi kaydet")}</Button>
  </form>;
}

function DefinitionForm({ target, existing, copy, save, busy, programmeId }: FormProps & {
  target: MatchEdit; existing?: DefinitionChoice; programmeId?: string;
}) {
  const { row } = target;
  const exam = row.category === "exams" || row.category === "academicExams";
  const grade = row.category === "grades";
  const document = row.category === "documents";
  const currency = row.category === "currency";
  const codeField = exam || document || currency;
  const rule = existing?.rule;
  const priorExam = rule && "kind" in rule ? rule : undefined;
  const [name, setName] = useState(existing?.label ?? ((document ? row.value : row.suppliedName) ?? "").slice(0, 100));
  const [code, setCode] = useState(existing?.value ?? "");
  const [kind, setKind] = useState<ExamRule["kind"]>(priorExam?.kind ?? "numeric");
  const [mode, setMode] = useState<ExamRule["inputMode"]>(priorExam?.inputMode ?? "number");
  const [min, setMin] = useState(rule?.min?.toString() ?? "");
  const [max, setMax] = useState(rule?.max?.toString() ?? "");
  const [step, setStep] = useState(rule?.step?.toString() ?? "");
  const [levels, setLevels] = useState(priorExam?.levels?.join(", ") ?? "");
  const [sourceUrl, setSourceUrl] = useState(priorExam?.sourceUrl ?? "");
  const [checkedAt, setCheckedAt] = useState(priorExam?.checkedAt ?? "");
  const [order, setOrder] = useState(existing?.sortOrder?.toString() ?? "");
  const [updatedAt] = useState(existing?.updatedAt);
  const [aliases, setAliases] = useState(existing?.aliases?.slice(0, 12).join("\n") ?? "");
  const [accept, setAccept] = useState(existing?.document?.accept ?? ".pdf,.jpg,.jpeg,.png");
  const [icon, setIcon] = useState(existing?.document?.icon ?? "📄");
  const [validation, setValidation] = useState("");
  const numeric = { min: Number(min), max: Number(max), step: Number(step) };
  const list = levels.split(/[,\n]+/).map(value => value.trim()).filter(Boolean);
  const scale = (): PartnerCatalogueDefinition["scale"] => grade ? { ...numeric, kind: "grade" } : exam ?
    kind === "numeric" ? { ...numeric, kind, inputMode: mode, sourceUrl, checkedAt } : { kind, levels: list, sourceUrl, checkedAt } : undefined;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((!row.key && !programmeId) || busy) return;
    const value = scale();
    const metadata = { ...value, schemaVersion: 1, code, scale: Number(max), inputMode: kind === "levels" ? "select" : mode };
    if (exam && !(row.category === "exams" ? examRule : academicExamRule)(metadata) || grade && !gradeRule(metadata) ||
      (exam && kind === "numeric" || grade) && [min, max, step].some(number => number === "")) {
      setValidation(copy("Check the score range, step size and source details.", "Puan aralığını, artışı ve kaynak bilgilerini kontrol edin."));
      return;
    }
    const definition = { name, code: codeField ? code : undefined, scale: value, sortOrder: order === "" ? undefined : Number(order),
      aliases: aliases.split("\n").map(alias => alias.trim()).filter(Boolean),
      document: document ? { accept: accept.split(",").map(extension => extension.trim()).join(","), icon } : undefined };
    setValidation("");
    if (target.mode === "update" && !updatedAt) return;
    if (!row.key && programmeId && row.category !== "periods") {
      save({ action: "programme-catalogue-option", id: programmeId, category: row.category, definition,
        existing: target.mode === "update" && updatedAt ? { optionId: target.optionId, updatedAt } : undefined });
    } else if (row.key) {
      if (target.mode === "update" && updatedAt) save({ action: "update", key: row.key, optionId: target.optionId, updatedAt, definition });
      if (target.mode === "create") save({ action: "create", key: row.key, definition });
    }
  }

  return <form className="space-y-4" onSubmit={submit}>
    <p className="rounded-md bg-muted p-3 text-sm">{copy(
      "This saves a shared Catalogue option. Other forms and matching rules can use the saved definition.",
      "Bu işlem ortak Katalog seçeneğini kaydeder. Diğer formlar ve eşleştirme kuralları da bu tanımı kullanabilir.",
    )}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={exam ? copy("Exam name", "Sınav adı") : copy("Option name", "Seçenek adı")}>
        <Input value={name} onChange={event => setName(event.target.value)} required maxLength={grade ? 80 : 100} />
      </Field>
      {codeField && <Field label={currency ? copy("Currency code", "Para birimi kodu") : document ? copy("Document key", "Evrak kodu") : copy("Exam code", "Sınav kodu")}>
        <Input value={code} required readOnly={Boolean(existing)} maxLength={currency ? 3 : document ? 64 : 24}
          pattern={currency ? "[A-Z]{3}" : document ? "[a-z0-9_\\-]{1,64}" : "[A-Z][A-Z0-9_]{1,23}"}
          onChange={event => setCode(document ? event.target.value.toLowerCase() : event.target.value.toUpperCase())} />
      </Field>}
      {exam && <Field label={copy("Score format", "Puan biçimi")}><select className={selectClass} value={kind} onChange={event => setKind(event.target.value as ExamRule["kind"])}>
        <option value="numeric">{copy("Numeric range", "Sayısal aralık")}</option>
        <option value="levels">{copy("Levels", "Seviyeler")}</option>
      </select></Field>}
      {exam && kind === "numeric" && <Field label={copy("Score entry", "Puan girişi")}><select className={selectClass} value={mode} onChange={event => setMode(event.target.value as ExamRule["inputMode"])}>
        <option value="number">{copy("Enter a number", "Sayı gir")}</option>
        <option value="select">{copy("Select from a list", "Listeden seç")}</option>
      </select></Field>}
    </div>
    {document && <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Field label={copy("Accepted file extensions", "Kabul edilen dosya uzantıları")}>
        <Input value={accept} onChange={event => setAccept(event.target.value)} placeholder=".pdf,.jpg,.jpeg,.png" required maxLength={160} />
      </Field>
      <Field label={copy("Document icon", "Evrak simgesi")}>
        <Input value={icon} onChange={event => setIcon(event.target.value)} required maxLength={4} />
      </Field>
    </div>}
    {(grade || exam && kind === "numeric") && <div className="grid gap-3 sm:grid-cols-3">
      <Field label={copy("Minimum score", "En düşük puan")}><Input type="number" min={0} step="any" required value={min} onChange={event => setMin(event.target.value)} /></Field>
      <Field label={grade ? copy("Maximum score and denominator", "En yüksek puan ve ölçek") : copy("Maximum score", "En yüksek puan")}>
        <Input type="number" min={0} step={grade ? "1" : "any"} required value={max} readOnly={grade && Boolean(existing)} onChange={event => setMax(event.target.value)} />
      </Field>
      <Field label={copy("Score step", "Puan artışı")}><Input type="number" min={0.01} step="any" required value={step} onChange={event => setStep(event.target.value)} /></Field>
    </div>}
    {exam && kind === "levels" && <Field label={copy("Levels, separated by commas", "Virgülle ayrılmış seviyeler")}>
      <Input value={levels} maxLength={1100} required onChange={event => setLevels(event.target.value)} />
    </Field>}
    {exam && <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Field label={copy("Official source URL", "Resmî kaynak adresi")}><Input type="url" placeholder="https://" value={sourceUrl} maxLength={2000} required onChange={event => setSourceUrl(event.target.value)} /></Field>
      <Field label={copy("Verified date", "Doğrulama tarihi")}><Input type="date" value={checkedAt} required onChange={event => setCheckedAt(event.target.value)} /></Field>
    </div>}
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer text-sm font-medium">{copy("Aliases and display order", "Diğer adlar ve sıralama")}</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label={copy("Aliases, one per line", "Her satıra bir alternatif ad")}><Textarea rows={3} maxLength={1212} value={aliases} onChange={event => setAliases(event.target.value)} /></Field>
        <Field label={copy("Display order", "Sıra")}><Input type="number" min={0} max={10000} step="1" value={order} onChange={event => setOrder(event.target.value)} /></Field>
      </div>
    </details>
    {validation && <p role="alert" className="text-sm text-destructive">{validation}</p>}
    <Button type="submit" disabled={busy || target.mode === "update" && !updatedAt}>{target.mode === "update" ?
      copy("Save catalogue option", "Katalog seçeneğini kaydet") :
      row.key ? copy("Create and link", "Oluştur ve eşleştir") : copy("Create catalogue option", "Katalog seçeneğini oluştur")}</Button>
  </form>;
}

function AnswerForm({ field, review, view, preview, copy, save, busy }: FormProps & {
  field: PartnerIntakeField; review: Review; view: PartnerIntakeView; preview: PartnerCatalogPreviewResponse;
}) {
  const { t, lang } = useI18n();
  const [details, setDetails] = useState(view.details ?? {});
  const [answer, setAnswer] = useState(view.answers[field] ?? view.findings[field]?.[0]?.value ?? "");
  const original = review.originalAnswers[field];
  return <div className="space-y-4">
    {original && <details className="rounded-lg border bg-muted/40 p-3 text-sm">
      <summary className="cursor-pointer font-medium">{copy("Original university answer", "Üniversitenin gönderdiği cevap")}</summary>
      <p className="mt-2 whitespace-pre-wrap break-words">{original}</p>
    </details>}
    {structuredPartnerFields.includes(field) ? <PartnerStructuredField field={field} details={details}
      data={{ ...view, university: preview.university, academicYear: preview.academicYear, revision: preview.revision, aiEnabled: false,
        countries: review.countries, catalogue: review.catalogue }}
      programs={view.programs ?? []} t={(key, params) => key === "partnerIntake.confirmAnswer" ? copy("Save package value", "Paket değerini kaydet") : t(key, params)} locale={lang}
      disabled={busy} update={patch => setDetails(previous => ({ ...previous, ...patch }))}
      confirm={(patch, value) => {
        const fee = field as PartnerFeeField;
        save({ action: "answer", field, value, details: partnerFeeFields.includes(fee) ? { fees: { [fee]: patch.fees?.[fee] } } : patch });
      }} /> :
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        save({ action: "answer", field, value: answer, details: {} });
      }}>
        <Field label={copy("Package value", "Paket değeri")}><Textarea value={answer} rows={8} maxLength={2200} required onChange={event => setAnswer(event.target.value)} /></Field>
        <Button type="submit" disabled={busy || !answer.trim()}>{copy("Save package value", "Paket değerini kaydet")}</Button>
      </form>}
  </div>;
}

function ProgrammeForm({ row, catalogue, copy, save, busy, manage }: FormProps & {
  row: PartnerProgramRow; catalogue: PartnerCatalogue; manage: (scope: ProgrammeCatalogueScope) => void;
}) {
  const v = row.values;
  const [values, setValues] = useState<PartnerProgramEdit>({
    name: v.name ?? "", degree: v.degree ?? "", language: v.language ?? "", intakes: v.intakes ?? "", field: v.field,
    duration: v.duration, feeType: v.feeType, currency: v.currency, tuitionFee: v.tuitionFee, discountedFee: v.discountedFee,
  });
  const [invalid, setInvalid] = useState(false);
  const previousValues = useRef(v);
  useEffect(() => {
    const previous = previousValues.current;
    previousValues.current = v;
    setValues(current => {
      const changes = Object.keys(partnerProgramCatalogue) as (keyof typeof partnerProgramCatalogue)[];
      return { ...current, ...Object.fromEntries(changes.filter(key => previous[key] !== v[key]).map(key => [key, v[key] ?? ""])) };
    });
  }, [v]);
  const setField = (field: keyof PartnerProgramEdit, value: string) => setValues(previous => ({ ...previous, [field]: value }));
  const fields = [
    ["name", copy("Programme name", "Program adı"), 220], ["degree", copy("Study level", "Eğitim seviyesi"), 80],
    ["language", copy("Teaching language", "Öğretim dili"), 80], ["intakes", copy("Intakes", "Dönemler"), 190],
    ["field", copy("Field of study", "Bölüm alanı"), 100], ["duration", copy("Duration", "Eğitim süresi"), 100],
    ["tuitionFee", copy("Tuition", "Öğrenim ücreti"), 14], ["discountedFee", copy("Discounted tuition", "İndirimli öğrenim ücreti"), 14],
    ["feeType", copy("Tuition billing period", "Ücret dönemi"), 100],
    ["currency", copy("Currency", "Para birimi"), 3],
  ] as const;
  return <form className="space-y-4" onSubmit={event => {
    event.preventDefault();
    const parsed = partnerProgramEdit.safeParse(values);
    setInvalid(!parsed.success);
    if (parsed.success) save({ action: "programme", id: row.id, values: parsed.data });
  }}>
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map(([key, label, limit]) => {
        const amount = key === "tuitionFee" || key === "discountedFee";
        const category = key === "name" || amount ? undefined : partnerProgramCatalogue[key];
        const options = category ? catalogue[category] : [];
        const current = values[key] ?? "";
        const mapped = matchCatalogueChoice(options, current);
        if (category) return <div key={key} className="min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-1 text-sm font-medium">
            <span>{label}</span>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-primary" disabled={busy}
              aria-label={copy(`Catalogue options for ${label}`, `${label} için Katalog seçenekleri`)}
              onClick={() => manage({ field: "programme", category, label })}>
              <LibraryBig className="size-3.5" />{copy("Catalogue", "Katalog")}
            </Button>
          </div>
          {key === "intakes" ? <MultiSelectFilter options={options.map(option => ({ value: option.value, label: option.label }))}
            value={current.split(/[,;\n]+/).map(value => value.trim()).filter(Boolean).map(value => matchCatalogueChoice(options, value)?.value ?? value)}
            onChange={next => setField(key, next.join(", "))}
            placeholder={copy("Select catalogue intakes", "Katalog dönemlerini seç")}
            searchPlaceholder={copy("Search intakes", "Dönem ara")} emptyText={copy("No intake found", "Dönem bulunamadı")}
            selectedText={count => copy(`${count} intakes selected`, `${count} dönem seçildi`)} disabled={busy} className="w-full" /> :
          <select aria-label={label} className={selectClass} value={mapped?.value ?? current} disabled={busy}
            onChange={event => setField(key, event.target.value)}>
            <option value="">—</option>
            {current && !mapped && <option value={current}>{current} · {copy("Needs matching", "Eşleşme bekliyor")}</option>}
            {options.map(option => <option key={option.id} value={option.value}>{option.label}</option>)}
          </select>}
        </div>;
        return <Field key={key} label={label}>
          <Input value={values[key] ?? ""} maxLength={limit}
            required={key === "name"} inputMode={amount ? "decimal" : undefined}
            onChange={event => setField(key, event.target.value)} />
        </Field>;
      })}
    </div>
    {invalid && <p role="alert" className="text-sm text-destructive">{copy("Check the programme fields and tuition amount.", "Program alanlarını ve öğrenim ücretini kontrol edin.")}</p>}
    <Button type="submit" disabled={busy}>{copy("Save programme proposal", "Program önerisini kaydet")}</Button>
  </form>;
}

function ProgrammeCatalogueOptions({ scope, rows, options, copy, busy, open }: {
  scope: ProgrammeCatalogueScope; rows: PartnerCatalogueSelection[]; options: DefinitionChoice[];
  copy: Copy; busy: boolean; open: (target: MatchEdit) => void;
}) {
  const [search, setSearch] = useState("");
  const standalone = { field: scope.field, category: scope.category, value: "", options: [] };
  const matched = new Set(rows.flatMap(row => row.options.map(option => option.id)));
  const keyword = catalogueText(search);
  const visible = options.filter(option => [option.label, option.value, ...(option.aliases ?? [])]
    .some(value => catalogueText(value).includes(keyword)));
  return <div className="space-y-4">
    {rows.length > 0 && <div className="space-y-2">
      <h4 className="text-sm font-semibold">{copy("Values in this proposal", "Bu önerideki değerler")}</h4>
      {rows.map(row => <div key={row.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
        <div className="min-w-0 break-words text-sm">
          <p className="font-medium">{row.value}</p>
          <p className="mt-1 text-xs text-muted-foreground">{row.options.map(option => option.label).join(" · ") ||
            copy("Needs matching", "Eşleşme bekliyor")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => open({ mode: "link", row })}>
            {copy("Match to existing", "Mevcut seçenekle eşleştir")}
          </Button>
          {row.options.length === 0 && <Button type="button" variant="outline" size="sm" disabled={busy}
            onClick={() => open({ mode: "create", row })}>{copy("Create and link", "Oluştur ve eşleştir")}</Button>}
        </div>
      </div>)}
    </div>}
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{copy("Shared catalogue", "Ortak Katalog")}</h4>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => open({ mode: "create", row: standalone })}>
          <Plus className="size-4" />{copy("New catalogue option", "Yeni Katalog seçeneği")}
        </Button>
      </div>
      <Input aria-label={copy("Search catalogue options", "Katalog seçeneklerini ara")}
        placeholder={copy("Search by name or code", "Ad veya kodla ara")} value={search} onChange={event => setSearch(event.target.value)} />
      <ul className="max-h-60 divide-y overflow-auto rounded-md border">
        {visible.map(option => <li key={option.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
          <div className="min-w-0 break-words">
            <p>{option.label}</p>
            {matched.has(option.id) && <p className="text-xs text-primary">{copy("Matched", "Eşleşti")}</p>}
          </div>
          <Button type="button" size="sm" variant="ghost" disabled={busy || !option.updatedAt}
            aria-label={copy(`Edit catalogue option ${option.label}`, `${option.label} Katalog seçeneğini düzenle`)}
            onClick={() => open({ mode: "update", row: rows.find(row => row.options.some(match => match.id === option.id)) ?? standalone, optionId: option.id })}>
            <Pencil className="size-3.5" />{copy("Edit", "Düzenle")}
          </Button>
        </li>)}
        {!visible.length && <li className="p-3 text-sm text-muted-foreground">{copy("No options found.", "Seçenek bulunamadı.")}</li>}
      </ul>
    </div>
  </div>;
}

export function PartnerCatalogEditor({ target, preview, view, tr, path, close, onSaved, onSuccess }: {
  target: PartnerCatalogEdit; preview: PartnerCatalogPreviewResponse; view: PartnerIntakeView; tr: boolean; path: string;
  close: () => void; onSaved: () => Promise<void>; onSuccess: () => void;
}) {
  const copy: Copy = (en, turkish) => tr ? turkish : en;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(preview.revision);
  const [notice, setNotice] = useState("");
  const [catalogueScope, setCatalogueScope] = useState<ProgrammeCatalogueScope>();
  const [inlineTarget, setInlineTarget] = useState<MatchEdit>();
  if (!preview.review) return null;
  const { review } = preview;
  const descriptions = {
    link: copy("Link catalogue option", "Katalog seçeneği eşleştir"), create: copy("New catalogue option", "Yeni Katalog seçeneği"),
    update: copy("Edit catalogue option", "Katalog seçeneğini düzenle"), answer: copy("Edit package value", "Paket değerini düzenle"),
    programme: copy("Edit programme proposal", "Program önerisini düzenle"),
  };
  const options = "row" in target && target.mode !== "programme" ? choices(review.catalogue, target.row.category) : [];
  const selected = target.mode === "update" ? options.find(item => item.id === target.optionId) : undefined;
  const scope = target.mode === "answer" ? partnerIntakeFieldTitle(target.field, tr) :
    target.mode === "programme" ? target.row.values.name : target.row.value;
  const programme = target.mode === "programme" ? view.programs?.find(row => row.id === target.row.id) ?? target.row : undefined;
  const scopedRows = catalogueScope && programme ? preview.selections.filter(row => row.programmeId === programme.id &&
    row.field === catalogueScope.field && row.category === catalogueScope.category && row.periodId === catalogueScope.periodId && row.key) : [];
  const scopedOptions = catalogueScope ? choices(review.catalogue, catalogueScope.category) : [];
  const openCatalogue = (scope: ProgrammeCatalogueScope) => {
    setError("");
    setNotice("");
    setCatalogueScope(scope);
  };
  const location = target.mode === "create" || target.mode === "update" ? copy("Shared catalogue", "Ortak Katalog") :
    copy("This university’s package", "Bu üniversitenin paketi");
  async function save(action: PartnerCatalogueReviewAction) {
    if (busy) return;
    setError("");
    setNotice("");
    const input = partnerCatalogueReviewInput.safeParse({ ...action, revision });
    if (!input.success) {
      setError(copy("Check the values entered for this field.", "Bu alan için girdiğiniz değerleri kontrol edin."));
      return;
    }
    setBusy(true);
    try {
      const response = await apiFetch(path + "/partner-intake/catalog-review", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.data),
      });
      if (!response.ok) {
        const { code } = await response.json().catch(() => ({}));
        const messages: Record<string, string> = {
          ONBOARDING_CHANGED: copy("The package has changed. Close this editor and reopen the latest version.", "Paket değişti. Düzenlemeyi kapatıp güncel kaydı yeniden açın."),
          ONBOARDING_CATALOG_OPTION_CHANGED: copy("This option has changed. Close this editor and reopen the latest version.", "Seçenek değişti. Düzenlemeyi kapatıp güncel kaydı yeniden açın."),
          ONBOARDING_CATALOG_OPTION_DUPLICATE: copy("This code or value already exists in the Catalogue. Check the existing options.", "Bu kod veya değer Katalog’da zaten var. Mevcut seçenekleri kontrol edin."),
          ONBOARDING_INVALID_CATALOG_OPTION: copy("The selection is unavailable or does not accept this score. Check the package value and score scale.", "Seçenek kullanılamıyor veya bu puanı kabul etmiyor. Paket değerini ve puan ölçeğini kontrol edin."),
          ONBOARDING_CATALOG_OPTION_INVALID: copy("Check the option’s name, code, score range and source.", "Seçeneğin adını, kodunu, puan aralığını ve kaynağını kontrol edin."),
          ONBOARDING_DECISION_UNAVAILABLE: copy("This package has already been reviewed.", "Bu paket daha önce incelenmiş."),
          ONBOARDING_INVALID_VALUE: copy("Complete the required fields and check the values.", "Zorunlu alanları tamamlayıp değerleri kontrol edin."),
          ONBOARDING_INVALID_PROGRAMME_POLICY: copy("Check the programme value and its catalogue options.", "Program değerini ve Katalog seçeneklerini kontrol edin."),
        };
        setError(messages[code] ?? copy("The change could not be saved. Try again.", "Değişiklik kaydedilemedi. Tekrar deneyin."));
        if (response.status === 409 && code !== "ONBOARDING_CATALOG_OPTION_DUPLICATE") void onSaved();
        return;
      }
      onSuccess();
      if (action.action === "programme-policy" || inlineTarget) {
        const saved = response.status === 204 ? { revision: revision + 1 } : await response.json() as { revision: number };
        setRevision(saved.revision);
        setNotice(action.action === "programme-policy" ? copy("Programme policy saved in the package.", "Program koşulu pakete kaydedildi.") :
          action.action === "link" ? copy("Catalogue match saved.", "Katalog eşleşmesi kaydedildi.") :
            copy("Shared catalogue option saved.", "Ortak Katalog seçeneği kaydedildi."));
        await onSaved();
        setInlineTarget(undefined);
      } else {
        close();
        await onSaved();
      }
    } catch {
      setError(copy("Could not connect. Check the package before retrying.", "Bağlantı kurulamadı. Yeniden denemeden önce paketi kontrol edin."));
    } finally {
      setBusy(false);
    }
  }
  const form = { copy, save: (action: PartnerCatalogueReviewAction) => void save(action), busy };
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className={`flex max-h-[90dvh] w-[calc(100%-1.25rem)] flex-col gap-0 overflow-hidden p-0 ${programme ? "max-w-3xl" : "max-w-2xl"}`} closeLabel={copy("Close editor", "Düzenlemeyi kapat")}>
      <DialogHeader className="shrink-0 border-b px-5 py-4 pe-10">
        <p className="text-xs font-semibold text-primary">{location}</p>
        <DialogTitle>{descriptions[target.mode]}</DialogTitle>
        {selected && <p className="break-words text-sm font-medium">
          {selected.label}{selected.label !== selected.value && <span className="ms-2 break-all font-mono text-xs font-normal text-muted-foreground">{selected.value}</span>}
        </p>}
        {scope && scope !== selected?.label && <p className="break-words text-sm text-muted-foreground">{scope}</p>}
        {programme && <p className="break-words text-xs text-muted-foreground">
          {[programme.values.degree, programme.values.language, programme.values.intakes].filter(Boolean).join(" · ")}
        </p>}
      </DialogHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto p-5">
        {error && <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">{notice}</p>}
        {target.mode === "link" ? <LinkForm {...form} row={target.row} options={options} /> :
          target.mode === "answer" ? <AnswerForm {...form} field={target.field} review={review} view={view} preview={preview} /> :
          target.mode === "programme" ? <>
          {catalogueScope && <section className="space-y-3">
            <Button type="button" variant="ghost" size="sm" disabled={busy}
              onClick={() => { setError(""); if (inlineTarget) setInlineTarget(undefined); else setCatalogueScope(undefined); }}>
              <ArrowLeft className="size-4" />{inlineTarget ? copy("Back to catalogue options", "Katalog seçeneklerine dön") :
                copy("Back to programme fields", "Program alanlarına dön")}
            </Button>
            <h3 className="text-base font-semibold">{catalogueScope.label}{inlineTarget ? ` · ${descriptions[inlineTarget.mode]}` : ""}</h3>
            {inlineTarget?.mode === "link" ? <LinkForm {...form} row={inlineTarget.row} options={scopedOptions} /> :
              inlineTarget ? <DefinitionForm {...form} target={inlineTarget} programmeId={programme?.id}
                existing={inlineTarget.mode === "update" ? scopedOptions.find(option => option.id === inlineTarget.optionId) : undefined} /> :
                <ProgrammeCatalogueOptions scope={catalogueScope} rows={scopedRows} options={scopedOptions} copy={copy} busy={busy} open={next => {
                  setNotice("");
                  setInlineTarget(next);
                }} />}
          </section>}
          <Tabs className={catalogueScope ? "hidden" : undefined} defaultValue={target.field ? programmePolicyGroup(target.field) : "details"}>
            <TabsList className="grid h-auto w-full grid-cols-3 gap-1">
              <TabsTrigger value="details" disabled={busy} className="h-full whitespace-normal text-xs sm:text-sm">{copy("Programme details", "Program bilgileri")}</TabsTrigger>
              <TabsTrigger value="admission" disabled={busy} className="h-full whitespace-normal text-xs sm:text-sm">{copy("Admissions and intake", "Kabul ve takvim")}</TabsTrigger>
              <TabsTrigger value="fees" disabled={busy} className="h-full whitespace-normal text-xs sm:text-sm">{copy("Fees and refunds", "Ücretler ve iade")}</TabsTrigger>
            </TabsList>
            <TabsContent value="details" className="mt-4">
              <ProgrammeForm {...form} row={programme ?? target.row} catalogue={review.catalogue} manage={openCatalogue} />
            </TabsContent>
            <TabsContent value="admission" forceMount className="mt-4 data-[state=inactive]:hidden">
              <PartnerProgrammePolicies row={programme ?? target.row} view={view} preview={preview} tr={tr} busy={busy} save={form.save}
                group="admission" initialField={target.field} initialPeriodId={target.periodId} manageCatalogue={(field, category, periodId) =>
                  openCatalogue({ field, category, periodId, label: partnerIntakeFieldTitle(field, tr) })} />
            </TabsContent>
            <TabsContent value="fees" forceMount className="mt-4 data-[state=inactive]:hidden">
              <PartnerProgrammePolicies row={programme ?? target.row} view={view} preview={preview} tr={tr} busy={busy} save={form.save}
                group="fees" initialField={target.field} manageCatalogue={(field, category) =>
                  openCatalogue({ field, category, label: partnerIntakeFieldTitle(field, tr) })} />
            </TabsContent>
          </Tabs></> :
          <DefinitionForm {...form} target={target} existing={selected} />}
      </div>
    </DialogContent>
  </Dialog>;
}
