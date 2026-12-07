import { useEffect, useState } from "react";
import { FileSpreadsheet, Image, Link2, Search, Upload, X } from "lucide-react";
import { partnerIntakeField, partnerIntakeFields, partnerMediaUrl, type PartnerIntakeDocument, type PartnerIntakeField, type PartnerIntakeProgress, type PartnerProgramRow } from "@workspace/api-zod/university-partner-intake";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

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
  };
  return program.issues.map(issue => issue === "unmapped" && program.unmappedColumns?.length ?
    labels[issue] + " · " + program.unmappedColumns.join(", ") : labels[issue]);
}

export function PartnerProgramReview({ programs, exceptions, setExceptions, fieldName, answers, t, reviewing, hasFile }: {
  programs: PartnerProgramRow[]; exceptions: Exceptions; setExceptions: (value: Exceptions) => void;
  fieldName: (field: PartnerIntakeField) => string; answers: Partial<Record<PartnerIntakeField, string>>;
  t: Tr; reviewing: boolean; hasFile: boolean;
}) {
  const [search, setSearch] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [field, setField] = useState<PartnerIntakeField>("calendar");
  const [override, setOverride] = useState("");
  const programNames = new Map(programs.map(program => [program.id, program.values.name]));
  const query = search.trim().toLocaleLowerCase();
  const visible = programs.filter(program => (!onlyIssues || program.issues.length > 0) &&
    [program.values.name, program.values.degree, program.values.language].some(value => value?.toLocaleLowerCase().includes(query)));
  const pageSize = 12;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1));
  const pageRows = visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const issueCount = programs.filter(program => program.issues.length).length;
  const activeSelected = selected.filter(id => programNames.has(id));
  return <div className="space-y-4">
    <div className="rounded-xl border bg-muted/30 p-4">
      <p className="flex items-center gap-2 font-medium"><FileSpreadsheet className="size-4 text-primary" />{t("Programme list", "Program listesi")}</p>
      <p className="mt-1 text-sm text-muted-foreground">{reviewing ? t("Reading the programme sheet…", "Program tablosu okunuyor…") :
        programs.length ? t(`${programs.length} programmes found · ${issueCount} need a team review`, `${programs.length} program bulundu · ${issueCount} program ekip incelemesi gerektiriyor`) :
        hasFile ? t("The team can review the original workbook.", "Ekip orijinal Excel dosyasını inceleyebilir.") :
        t("You can add a workbook in Documents.", "Belgeler adımından program dosyası ekleyebilirsiniz.")}</p>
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
        {pageRows.map(program => <label key={program.id} className="flex items-start gap-3 border-b px-3 py-3 last:border-b-0">
          <Checkbox className="mt-1" aria-label={program.values.name || t("Unidentified programme", "Program adı eksik")}
            checked={activeSelected.includes(program.id)} disabled={!activeSelected.includes(program.id) && activeSelected.length >= 250}
            onCheckedChange={checked => setSelected(checked ? [...activeSelected, program.id] : activeSelected.filter(id => id !== program.id))} />
          <span className="min-w-0 flex-1">
            <span className="block break-words text-sm font-medium">{program.values.name || t("Unidentified programme", "Program adı eksik")}</span>
            <span className="block break-words text-xs text-muted-foreground">{[program.values.degree, program.values.language, program.values.intakes,
              program.values.tuitionFee && [program.values.tuitionFee, program.values.currency].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}</span>
            {program.issues.length > 0 && <span className="mt-1 block text-xs text-amber-800 dark:text-amber-300">{partnerProgramWarnings(program, t).join(" · ")}</span>}
          </span>
        </label>)}
        {!pageRows.length && <p className="p-3 text-sm text-muted-foreground">{t("No matching programmes", "Eşleşen program yok")}</p>}
      </div>
      {visible.length > pageSize && <div className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t("Previous", "Önceki")}</Button>
        <span className="text-sm tabular-nums">{currentPage + 1} / {Math.ceil(visible.length / pageSize)}</span>
        <Button variant="outline" size="sm" disabled={(currentPage + 1) * pageSize >= visible.length} onClick={() => setPage(currentPage + 1)}>{t("Next", "Sonraki")}</Button>
      </div>}
      {activeSelected.length > 0 && <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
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
    let url: string | undefined;
    void load(document.id, cancel.signal).then(blob => {
      if (!cancel.signal.aborted) { url = URL.createObjectURL(blob); setSrc(url); }
    }).catch(() => {});
    return () => { cancel.abort(); if (url) URL.revokeObjectURL(url); };
  }, [document.id, load]);
  return src ? <img src={src} alt={document.name} className="aspect-video w-full rounded-md bg-muted object-contain" /> :
    <div className="grid aspect-video place-items-center rounded-md bg-muted"><Image className="size-6 text-muted-foreground" /></div>;
}

export function PartnerIntakeMedia({ documents, mediaLinks, setLinks, upload, remove, load, disabled, t }: {
  documents: PartnerIntakeDocument[]; mediaLinks: Media; setLinks: (links: Media) => void;
  upload: (files: File[], kind: "logo" | "gallery") => void; remove: (id: string) => void;
  load: (id: string, signal: AbortSignal) => Promise<Blob>; disabled: boolean; t: Tr;
}) {
  const [kind, setKind] = useState<Media[number]["kind"]>("gallery");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  const labels = { logo: t("Logo", "Logo"), gallery: t("Gallery", "Galeri"), video: t("Video", "Video"), brochure: t("Brochure", "Broşür") };
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2">
      {(["logo", "gallery"] as const).map(category => <label key={category} className="relative flex cursor-pointer flex-col gap-1 rounded-xl border border-dashed bg-muted/30 p-4 focus-within:ring-2 focus-within:ring-primary">
        <span className="flex items-center gap-2 font-medium"><Upload className="size-4 text-primary" />{labels[category]}</span>
        <span className="text-xs text-muted-foreground">JPG, PNG</span>
        <input className="sr-only" type="file" accept=".jpg,.jpeg,.png" disabled={disabled} multiple={category === "gallery"} aria-label={labels[category]}
          onChange={event => { upload(Array.from(event.target.files ?? []), category); event.target.value = ""; }} />
      </label>)}
    </div>
    {documents.length > 0 && <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
      {documents.map(document => <div className="min-w-0 rounded-lg border p-2" key={document.id}>
        <MediaImage document={document} load={load} />
        <div className="flex items-center gap-1"><p className="flex-1 truncate text-xs" title={document.name}>{document.name}</p>
          <Button size="icon" variant="ghost" aria-label={t("Remove image", "Görseli kaldır")} disabled={disabled} onClick={() => remove(document.id)}><X className="size-4" /></Button></div>
      </div>)}
    </div>}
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
