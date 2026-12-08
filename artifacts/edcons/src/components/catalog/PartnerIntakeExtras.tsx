import { useEffect, useId, useState } from "react";
import { Download, FileSpreadsheet, FileText, Image, Link2, Pencil, Search, Upload, X } from "lucide-react";
import { catalogueProgrammeFields, partnerIntakeField, partnerIntakeFields, partnerMediaUrl, partnerProgramCatalogue, partnerProgramEdit,
  type PartnerCatalogue, type PartnerIntakeDetails, type PartnerIntakeDocument, type PartnerIntakeField, type PartnerIntakeProgress, type PartnerProgramEdit, type PartnerProgramRow } from "@workspace/api-zod/university-partner-intake";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { PartnerTranslate } from "./PartnerStructuredFields";

type Tr = (en: string, tr: string) => string;
type Exceptions = PartnerIntakeProgress["exceptions"];
type Media = PartnerIntakeProgress["mediaLinks"];

export function partnerProgramWarnings(program: PartnerProgramRow, t: Tr) {
  const labels = {
    identity: t("Name, level or language missing", "Ad, seviye veya dil eksik"),
    currency: t("Currency needs review", "Para birimi incelenmeli"),
    amount: t("Amount needs review", "Tutar incelenmeli"),
    duplicate: t("Possible duplicate", "Olası mükerrer"),
    tuition: t("Tuition fee missing", "Öğrenim ücreti eksik"),
    unmapped: t("Unmatched columns", "Eşleşmeyen sütunlar"),
    catalog: t("Catalogue values need review", "Katalog değerleri incelenmeli"),
  };
  return program.issues.map(issue => issue === "unmapped" && program.unmappedColumns?.length ?
    labels[issue] + " · " + program.unmappedColumns.join(", ") : labels[issue]);
}

export function PartnerProgramReview({ programs, exceptions, setExceptions, fieldName, answers, t, copy, reviewing, hasFile, details, update, catalogue }: {
  programs: PartnerProgramRow[]; exceptions: Exceptions; setExceptions: (value: Exceptions) => void;
  fieldName: (field: PartnerIntakeField) => string; answers: Partial<Record<PartnerIntakeField, string>>;
  t: Tr; copy: PartnerTranslate; reviewing: boolean; hasFile: boolean; details: PartnerIntakeDetails;
  update: (patch: Pick<PartnerIntakeDetails, "programEdits" | "approvedProgramIds">) => void;
  catalogue?: PartnerCatalogue;
}) {
  const optionList = useId();
  const [search, setSearch] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [field, setField] = useState<PartnerIntakeField>("calendar");
  const [override, setOverride] = useState("");
  const [editing, setEditing] = useState<{ id: string; fields: PartnerProgramEdit }>();
  const programNames = new Map(programs.map(program => [program.id, program.values.name]));
  const query = search.trim().toLocaleLowerCase();
  const visible = programs.filter(program => (!onlyIssues || program.issues.length > 0) &&
    [program.values.name, program.values.degree, program.values.language, program.values.intakes].some(value => value?.toLocaleLowerCase().includes(query)));
  const pageSize = 12;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1));
  const pageRows = visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const issueCount = programs.filter(program => program.issues.length).length;
  const activeSelected = selected.filter(id => programNames.has(id));
  const selectedIds = new Set(activeSelected);
  const approved = new Set(details.approvedProgramIds ?? []);
  const confirmable = programs.filter(row => !row.issues.includes("identity") && !row.issues.includes("duplicate"));
  const selectedValid = confirmable.filter(row => selectedIds.has(row.id) && !approved.has(row.id));
  const allVisible = visible.length > 0 && visible.every(row => selectedIds.has(row.id));
  return <div className="space-y-4">
    <div className="rounded-xl border bg-muted/30 p-4">
      <p className="flex items-center gap-2 font-medium"><FileSpreadsheet className="size-4 text-primary" />{t("Programme list", "Program listesi")}</p>
      <p className="mt-1 text-sm text-muted-foreground">{reviewing ? copy("partnerIntake.readingProgrammes") :
        programs.length ? t(`${programs.length} programmes found · ${issueCount} need a team review`, `${programs.length} program bulundu · ${issueCount} program ekip incelemesi gerektiriyor`) :
        hasFile ? copy("partnerIntake.noProgrammeRows") : copy("partnerIntake.addProgrammeSource")}</p>
    </div>
    {programs.length > 0 && <>
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-48 flex-1"><Search className="absolute start-3 top-2.5 size-4 text-muted-foreground" />
          <Input className="ps-9" aria-label={t("Search programmes", "Programlarda ara")} placeholder={t("Search programmes", "Programlarda ara")}
            value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
        </label>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={onlyIssues} onCheckedChange={value => { setOnlyIssues(value === true); setPage(0); }} />
          {t("Needs review", "İnceleme gerekenler")}</label>
      </div>
      <div className="overflow-hidden rounded-xl border">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/50 p-2.5">
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={allVisible} disabled={!visible.length || reviewing} onCheckedChange={checked => {
            for (const row of visible) { if (checked) selectedIds.add(row.id); else selectedIds.delete(row.id); }
            setSelected([...selectedIds]);
          }} />{copy("common.selectAll")}</label>
          <span className="text-xs text-muted-foreground" role="status">{copy("partnerIntake.selectedCount", { count: activeSelected.length })}</span>
          <Button className="ms-auto" type="button" size="sm" disabled={!selectedValid.length || reviewing} onClick={() => {
            update({ approvedProgramIds: [...approved, ...selectedValid.map(row => row.id)] });
            setSelected([]);
          }}>{copy("partnerIntake.approveSelected")}</Button>
        </div>
        {pageRows.map(program => <div key={program.id} className="border-b p-3 last:border-b-0">
          <div className="flex items-start gap-3">
            <label className="flex min-w-0 flex-1 items-start gap-3">
              <Checkbox className="mt-1" aria-label={program.values.name || t("Unidentified programme", "Program adı eksik")}
                checked={selectedIds.has(program.id)} onCheckedChange={checked => setSelected(checked ? [...activeSelected, program.id] : activeSelected.filter(id => id !== program.id))} />
              <span className="min-w-0 space-y-1">
                <span className="block break-words text-sm font-semibold">{program.values.name || t("Unidentified programme", "Program adı eksik")}</span>
                <span className="block break-words text-xs text-muted-foreground">{[
                  `${copy("courseFinderPage.studyLevel")} · ${program.values.degree || "—"}`,
                  `${copy("partnerIntake.teachingLanguage")} · ${program.values.language || "—"}`,
                  `${copy("partnerIntake.term")} · ${program.values.intakes || "—"}`,
                ].join("   /   ")}</span>
                {program.issues.length > 0 && <span className="block text-xs text-amber-800 dark:text-amber-300">{partnerProgramWarnings(program, t).join(" · ")}</span>}
                {approved.has(program.id) && <span className="block text-xs font-medium text-emerald-700 dark:text-emerald-300">{copy("partnerIntake.programmeConfirmed")}</span>}
              </span>
            </label>
            <Button type="button" size="sm" variant="outline" disabled={reviewing} onClick={() => setEditing({ id: program.id,
              fields: { name: program.values.name ?? "", degree: program.values.degree ?? "", language: program.values.language ?? "",
                intakes: program.values.intakes ?? "", field: program.values.field, duration: program.values.duration,
                feeType: program.values.feeType, currency: program.values.currency } })}>
              <Pencil className="size-3.5" />{copy("common.edit")}</Button>
          </div>
          {editing?.id === program.id && <div className="mt-3 grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-2">
            {Boolean(catalogue?.programs.length) && <label className="grid gap-1 text-sm sm:col-span-2">{t("Use a programme from the catalogue", "Katalogdan program seç")}
              <select className="h-9 rounded-md border bg-background px-2" aria-label={t("Use a programme from the catalogue", "Katalogdan program seç")} defaultValue="" onChange={event => {
                const chosen = catalogue?.programs.find(item => String(item.id) === event.target.value);
                if (chosen) setEditing({ ...editing, fields: { name: chosen.name, degree: chosen.degree ?? "", language: chosen.language ?? "",
                  intakes: chosen.intakes ?? "", field: chosen.field ?? "", duration: chosen.duration ?? "", feeType: chosen.feeType ?? "", currency: chosen.currency ?? "" } });
              }}><option value="">—</option>{catalogue?.programs.map(item =>
                <option key={item.id} value={item.id}>{[item.name, item.degree, item.language].filter(Boolean).join(" · ")}</option>)}</select>
            </label>}
            {([
              ["name", copy("partnerIntake.programName"), 220], ["degree", copy("courseFinderPage.studyLevel"), 80],
              ["language", copy("partnerIntake.teachingLanguage"), 80], ["intakes", copy("partnerIntake.term"), 190],
              ["field", t("Field of study", "Eğitim alanı"), 100], ["duration", t("Duration", "Eğitim süresi"), 100],
              ["feeType", t("Tuition billing period", "Öğrenim ücreti dönemi"), 100], ["currency", copy("financePage.currency"), 12],
            ] as const).map(([key, label, limit]) => {
              const choices = key === "name" ? [] : catalogue?.[partnerProgramCatalogue[key]] ?? [];
              return <label key={key} className="grid gap-1 text-sm">{label}<Input aria-label={label} maxLength={limit} value={editing.fields[key] ?? ""}
                list={choices.length ? optionList + key : undefined}
                placeholder={key === "intakes" ? t("Use commas for multiple intakes", "Birden fazla dönemi virgülle yazın") : undefined}
                onChange={event => setEditing({ ...editing, fields: { ...editing.fields, [key]: event.target.value } })} />
                {choices.length > 0 && <datalist id={optionList + key}>{choices.map(choice => <option key={choice.id} value={choice.value}>{choice.label}</option>)}</datalist>}
              </label>;
            })}
            {catalogue && catalogueProgrammeFields(editing.fields, catalogue).unmatched.length > 0 &&
              <p className="text-xs font-medium text-amber-800 dark:text-amber-300 sm:col-span-2">{t("Some catalogue values need review.", "Bazı Katalog değerleri teyit gerektiriyor.")}</p>}
            <div className="flex flex-wrap gap-2 sm:col-span-2"><Button type="button" size="sm" disabled={!editing.fields.name.trim()} onClick={() => {
              update({ programEdits: { ...details.programEdits, [program.id]: partnerProgramEdit.parse(editing.fields) },
                approvedProgramIds: [...approved].filter(id => id !== program.id) });
              setEditing(undefined);
            }}>{copy("common.save")}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(undefined)}>{copy("common.cancel")}</Button></div>
          </div>}
        </div>)}
        {!pageRows.length && <p className="p-3 text-sm text-muted-foreground">{t("No matching programmes", "Eşleşen program yok")}</p>}
      </div>
      {visible.length > pageSize && <div className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t("Previous", "Önceki")}</Button>
        <span className="text-sm tabular-nums">{currentPage + 1} / {Math.ceil(visible.length / pageSize)}</span>
        <Button variant="outline" size="sm" disabled={(currentPage + 1) * pageSize >= visible.length} onClick={() => setPage(currentPage + 1)}>{t("Next", "Sonraki")}</Button>
      </div>}
      {activeSelected.length > 0 && activeSelected.length <= 250 && <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
        <p className="font-medium">{t(`Add an exception for ${activeSelected.length} programmes`, `${activeSelected.length} program için istisna ekle`)}</p>
        <label className="grid gap-1 text-sm">{t("Which rule differs?", "Hangi kural farklı?")}
          <select className="h-9 rounded-md border bg-background px-2" value={field} onChange={event => setField(partnerIntakeField.parse(event.target.value))}>
            {partnerIntakeFields.map(item => <option key={item} value={item}>{fieldName(item)}</option>)}
          </select>
        </label>
        {answers[field] && <p className="whitespace-pre-line text-sm text-muted-foreground">{t("University rule", "Üniversitenin genel kuralı")} · {answers[field]}</p>}
        <Textarea aria-label={t("Programme exception", "Programa özel kural")} rows={3} maxLength={2200} value={override} onChange={event => setOverride(event.target.value)} />
        <Button size="sm" disabled={!override.trim() || exceptions.length >= 40} onClick={() => {
          // One rule per programme and field. Later edits replace only the selected programmes.
          const changed = new Set(activeSelected);
          const remaining = exceptions.map(item => item.field !== field ? item : { ...item, programIds: item.programIds.filter(id => !changed.has(id)) }).filter(item => item.programIds.length);
          setExceptions([...remaining, { programIds: activeSelected, field, value: override.trim() }]);
          setOverride(""); setSelected([]);
        }}>{t("Save exception", "İstisnayı kaydet")}</Button>
      </div>}
      {exceptions.map((item, index) => <div key={index} className="flex justify-between gap-3 rounded-lg border p-3 text-sm">
        <div className="min-w-0"><p className="font-medium">{fieldName(item.field)} · {item.programIds.length}</p>
          <p className="break-words text-xs text-muted-foreground">{item.programIds.slice(0, 3).map(id => programNames.get(id)).filter(Boolean).join(", ")}{item.programIds.length > 3 ? "…" : ""}</p>
          <p className="whitespace-pre-line break-words">{item.value}</p></div>
        <Button variant="ghost" size="icon" aria-label={t("Remove exception", "İstisnayı kaldır")} onClick={() => setExceptions(exceptions.filter((_, i) => index !== i))}><X className="size-4" /></Button>
      </div>)}
    </>}
  </div>;
}

function MediaImage({ document, load }: { document: PartnerIntakeDocument; load: (id: string, signal: AbortSignal) => Promise<Blob> }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const cancel = new AbortController();
    const reader = new FileReader();
    void load(document.id, cancel.signal).then(blob => {
      if (cancel.signal.aborted || !["image/png", "image/jpeg"].includes(blob.type)) return;
      reader.onload = () => { if (!cancel.signal.aborted && typeof reader.result === "string") setSrc(reader.result); };
      // The partner page allows data images under its existing CSP.
      reader.readAsDataURL(blob);
    }).catch(() => {});
    return () => { cancel.abort(); if (reader.readyState === FileReader.LOADING) reader.abort(); };
  }, [document.id, load]);
  return src ? <img src={src} alt={document.name} onError={() => setSrc("")} className="aspect-video w-full rounded-md bg-muted object-contain" /> :
    <div className="grid aspect-video place-items-center rounded-md bg-muted"><Image className="size-6 text-muted-foreground" /></div>;
}

export function PartnerIntakeMedia({ documents, mediaLinks, setLinks, upload, remove, load, disabled, t, copy }: {
  documents: PartnerIntakeDocument[]; mediaLinks: Media; setLinks: (links: Media) => void;
  upload: (files: File[], kind: "logo" | "gallery" | "brochure") => void; remove: (id: string) => void;
  load: (id: string, signal: AbortSignal) => Promise<Blob>; disabled: boolean; t: Tr; copy: PartnerTranslate;
}) {
  const [kind, setKind] = useState<Media[number]["kind"]>("gallery");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const logoCount = documents.filter(document => document.kind === "logo").length;
  const labels = { logo: t("Logo", "Logo"), gallery: t("Gallery", "Galeri"), video: t("Video", "Video"), brochure: t("Brochure", "Broşür") };
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">
      {(["logo", "gallery", "brochure"] as const).map(category => <label key={category} className="relative flex cursor-pointer flex-col gap-1 rounded-xl border border-dashed bg-muted/30 p-4 focus-within:ring-2 focus-within:ring-primary">
        <span className="flex items-center gap-2 font-medium"><Upload className="size-4 text-primary" />{category === "brochure" ? copy("partnerIntake.brochureFiles") : labels[category]}</span>
        <span className="text-xs text-muted-foreground">{category === "brochure" ? "PDF" : category === "logo" ? `JPG, PNG · ${logoCount}/2` : "JPG, PNG"}</span>
        <input className="sr-only" type="file" accept={category === "brochure" ? ".pdf" : ".jpg,.jpeg,.png"} disabled={disabled || category === "logo" && logoCount >= 2}
          multiple aria-label={category === "brochure" ? copy("partnerIntake.brochureFiles") : labels[category]}
          onChange={event => { upload(Array.from(event.target.files ?? []), category); event.target.value = ""; }} />
      </label>)}
    </div>
    {documents.length > 0 && <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
      {documents.map(document => <div className="min-w-0 rounded-lg border p-2" key={document.id}>
        {document.kind === "brochure" ? <div className="grid aspect-video place-items-center rounded-md bg-muted"><FileText className="size-7 text-primary" /></div> :
          <MediaImage document={document} load={load} />}
        <div className="flex items-center gap-1"><p className="flex-1 truncate text-xs" title={document.name}>{document.name}</p>
          {document.kind === "brochure" && <Button type="button" size="icon" variant="ghost" aria-label={copy("partnerIntake.downloadPdf")} onClick={() => {
            setDownloadError(false);
            void load(document.id, AbortSignal.timeout(15_000)).then(blob => {
              if (blob.type !== "application/pdf") throw new Error("INVALID_PDF");
              const url = URL.createObjectURL(blob);
              const link = window.document.createElement("a");
              link.href = url; link.download = document.name; link.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }).catch(() => setDownloadError(true));
          }}><Download className="size-4" /></Button>}
          <Button size="icon" variant="ghost" aria-label={copy("common.remove") + " · " + document.name} disabled={disabled} onClick={() => remove(document.id)}><X className="size-4" /></Button></div>
      </div>)}
    </div>}
    {downloadError && <p role="alert" className="text-sm text-destructive">{copy("partnerIntake.downloadFailed")}</p>}
    <div className="space-y-3 rounded-xl border p-4">
      <p className="flex items-center gap-2 font-medium"><Link2 className="size-4 text-primary" />{t("Add a link", "Bağlantı ekle")}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <select aria-label={t("Link category", "Bağlantı kategorisi")} value={kind} onChange={event => setKind(event.target.value as Media[number]["kind"])} className="h-9 rounded-md border bg-background px-2">
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <Input maxLength={120} aria-label={t("Link title", "Bağlantı başlığı")} placeholder={t("Title", "Başlık")} value={title} onChange={event => setTitle(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Input type="url" maxLength={1000} aria-label={t("Media link", "Medya bağlantısı")} placeholder="https://" value={url} onChange={event => { setUrl(event.target.value); setError(false); }} className="min-w-40 flex-1" />
        <Button variant="outline" disabled={!title.trim() || !url.trim() || mediaLinks.length >= 20} onClick={() => {
          const parsed = partnerMediaUrl.safeParse(url);
          if (!parsed.success) { setError(true); return; }
          setLinks([...mediaLinks, { kind, title: title.trim(), url: parsed.data }]); setTitle(""); setUrl(""); setError(false);
        }}>{t("Add", "Ekle")}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t("Enter a valid HTTPS link.", "Geçerli bir HTTPS bağlantısı girin.")}</p>}
      {mediaLinks.map((link, index) => <div key={index} className="flex items-center gap-2 border-t pt-2 text-sm">
        <a className="min-w-0 flex-1 truncate font-medium text-primary underline" target="_blank" rel="noopener noreferrer" href={link.url}>{labels[link.kind]} · {link.title}</a>
        <Button size="icon" variant="ghost" aria-label={t("Remove link", "Bağlantıyı kaldır")} onClick={() => setLinks(mediaLinks.filter((_, i) => i !== index))}><X className="size-4" /></Button>
      </div>)}
    </div>
  </div>;
}
