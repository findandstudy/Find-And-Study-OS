import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarDays, Check, CircleCheck, ClipboardCheck, FileSpreadsheet, FileText, GraduationCap, Image, LockKeyhole, Sparkles, Upload, Wallet, X } from "lucide-react";
import { applyPartnerProgramEdits, partnerIntakeFields, partnerIntakeSteps, type PartnerIntakeDocument, type PartnerIntakeField } from "@workspace/api-zod/university-partner-intake";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { getTranslation, loadLanguage } from "@/lib/i18n/index";
import { PartnerIntakeMedia, PartnerProgramReview } from "./PartnerIntakeExtras";
import { PartnerStructuredField, structuredPartnerFields, type PartnerTranslate } from "./PartnerStructuredFields";
import { acceptByKind, comparable, incompleteProcess, usePartnerIntake } from "./usePartnerIntake";

type Step = typeof partnerIntakeSteps[number];
const steps: Record<Step, { en: string; tr: string; icon: typeof Upload; fields: PartnerIntakeField[] }> = {
  documents: { en: "Documents", tr: "Belgeler", icon: Upload, fields: [] },
  application: { en: "Application and calendar", tr: "Başvuru ve takvim", icon: CalendarDays, fields: ["process", "requiredDocuments", "calendar"] },
  admission: { en: "Admission requirements", tr: "Kabul koşulları", icon: GraduationCap, fields: ["minimumGrade", "ageLimit", "academicExams", "languageScores", "excludedNationalities"] },
  fees: { en: "Fees and refunds", tr: "Ücretler ve iadeler", icon: Wallet, fields: ["applicationFee", "enrollmentFee", "deposit", "refunds"] },
  programs: { en: "Programmes and exceptions", tr: "Programlar ve istisnalar", icon: FileSpreadsheet, fields: [] },
  media: { en: "University media", tr: "Üniversite medyası", icon: Image, fields: [] },
  review: { en: "Review and send", tr: "Kontrol ve gönder", icon: ClipboardCheck, fields: [] },
};

const labels: Record<PartnerIntakeField, [string, string, string, string]> = {
  process: ["Application process", "Başvuru süreci", "Explain the steps and add the official application link if there is one.", "Adımları yazın ve varsa resmî başvuru bağlantısını ekleyin."],
  requiredDocuments: ["Required documents", "Gerekli belgeler", "List required documents and any translation or certification requirements.", "Zorunlu belgeleri, varsa çeviri veya onay koşullarını yazın."],
  academicExams: ["Accepted academic exams", "Kabul edilen akademik sınavlar", "List accepted exams such as SAT, GRE or GMAT, with minimum scores where applicable.", "SAT, GRE veya GMAT gibi kabul edilen sınavları ve varsa taban puanları yazın."],
  minimumGrade: ["Diploma and minimum grade", "Diploma ve minimum not", "State the prior qualification, minimum grade and grading scale. Group by study level if needed.", "Önceki diploma türünü, minimum notu ve not ölçeğini yazın. Gerekirse eğitim seviyesine göre gruplandırın."],
  ageLimit: ["Age limits", "Yaş sınırı", "State the minimum or maximum age, or confirm there is no limit.", "Alt veya üst yaş sınırını yazın. Sınır yoksa açıkça belirtin."],
  languageScores: ["Language tests and scores", "Dil sınavları ve puanları", "Add accepted tests, overall or section scores, and any conditional language admission.", "Kabul edilen sınavları, genel veya bölüm puanlarını ve şartlı dil kabulünü yazın."],
  deposit: ["Deposit", "Depozito", "Add the amount, currency and payment deadline, or confirm no deposit applies.", "Tutarı, para birimini ve ödeme tarihini yazın. Depozito alınmıyorsa belirtin."],
  refunds: ["Refund conditions", "İade koşulları", "Explain application or visa refusal, withdrawal, amounts kept and request deadlines.", "Başvuru veya vize reddinde ve vazgeçmede iade koşullarını, kesintileri ve talep sürelerini yazın."],
  enrollmentFee: ["Enrollment fee", "Kayıt ücreti", "Add the amount, currency and when it is due, or confirm there is no enrollment fee.", "Tutarı, para birimini ve ödeme zamanını yazın. Ücret alınmıyorsa belirtin."],
  applicationFee: ["Application fee", "Başvuru ücreti", "Add the amount, currency and when it is due, or confirm there is no application fee.", "Tutarı, para birimini ve ödeme zamanını yazın. Ücret alınmıyorsa belirtin."],
  calendar: ["Application calendar", "Başvuru takvimi", "Use one line per semester, with the term and year, opening date and deadline. Add a time zone if the deadline has a time.", "Her dönem için ayrı satır kullanın. Dönem ve yılı, açılış tarihini ve son başvuru tarihini yazın. Saat varsa saat dilimini ekleyin."],
  excludedNationalities: ["Excluded nationalities", "Kabul edilmeyen uyruklar", "List nationalities with an explicit restriction and note any conditions. If there are none, say so.", "Açıkça kabul edilmeyen uyrukları ve varsa koşulları yazın. Kısıtlama yoksa belirtin."],
};

export function partnerIntakeFieldTitle(field: PartnerIntakeField, tr: boolean) {
  return labels[field][tr ? 1 : 0];
}

export function PartnerDocumentIntake() {
  const [tr, setTurkish] = useState(() => new URLSearchParams(window.location.search).get("lang") === "tr");
  const locale = tr ? "tr" : "en";
  const [loadedLanguage, setLoadedLanguage] = useState<string>();
  useEffect(() => {
    let live = true;
    void loadLanguage(locale).then(() => { if (live) setLoadedLanguage(locale); });
    return () => { live = false; };
  }, [locale]);
  async function selectLanguage(turkish: boolean) {
    if (!await loadLanguage(turkish ? "tr" : "en")) return;
    const url = new URL(window.location.href);
    url.searchParams.set("lang", turkish ? "tr" : "en");
    window.history.replaceState(window.history.state, "", url);
    setTurkish(turkish);
  }
  const t = (en: string, turkish: string) => tr ? turkish : en;
  const copy: PartnerTranslate = (key, values) => getTranslation(locale, key, values);
  const { data, answers, edits, setEdits, progress, setProgress, details, updateDetails, updateProgramDetails, busy, reading, error, readError, message, confirmed, hasDocuments, ready,
    upload, remove, confirm, save, loadMedia, startReading } = usePartnerIntake(t);
  const [dragging, setDragging] = useState(false);
  const [mobileChecklist, setMobileChecklist] = useState(false);
  const [activeField, setActiveField] = useState<PartnerIntakeField>();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const documentPicker = useRef<HTMLInputElement>(null);
  const docs = data?.documents ?? [];
  const admissionDocs = docs.filter(file => !file.kind || file.kind === "admissions" || file.kind === "programs");
  const mediaDocs = docs.filter(file => file.kind === "logo" || file.kind === "gallery" || file.kind === "brochure");
  const programs = useMemo(() => applyPartnerProgramEdits(data?.programs ?? [], details.programEdits), [data?.programs, details.programEdits]);
  const refreshAvailable = data?.aiEnabled && admissionDocs.some(file => file.needsRefresh);
  const failedReading = readError || admissionDocs.some(file => file.state === "failed");
  const sent = Boolean(data?.submittedAt);
  const names = new Map(docs.map(file => [file.id, file.name]));
  const findings = data?.findings ?? {};
  const structuredDrafts: Partial<Record<PartnerIntakeField, boolean>> = {
    requiredDocuments: Boolean(data?.suggestedDocuments?.some(item => !item.stage || item.stage === "application") ||
      data?.suggestedDocumentNotes?.some(item => item.stage === "application")),
    calendar: Boolean(data?.suggestedCalendar?.length),
    minimumGrade: Boolean(data?.suggestedGrades?.length),
    ageLimit: Boolean(data?.suggestedAges?.length),
    academicExams: Boolean(data?.suggestedExams?.length),
    languageScores: Boolean(data?.suggestedLanguageExams?.length || data?.suggestedLanguageConditions?.length),
    excludedNationalities: Boolean(data?.suggestedNationalities?.length),
    applicationFee: data?.suggestedFees?.some(fee => fee.field === "applicationFee"),
    enrollmentFee: data?.suggestedFees?.some(fee => fee.field === "enrollmentFee"),
    deposit: data?.suggestedFees?.some(fee => fee.field === "deposit"),
  };
  const currentFields = steps[progress.step].fields;
  const field = activeField && currentFields.includes(activeField) ? activeField : currentFields.find(item => !confirmed.includes(item)) ?? currentFields[0];
  const fraction = (step: Step) => Math.round(steps[step].fields.filter(item => confirmed.includes(item)).length * 100 / steps[step].fields.length);
  const percentage: Record<Step, number> = {
    documents: progress.documentsReady && hasDocuments ? 100 : hasDocuments ? 50 : 0,
    application: fraction("application"), admission: fraction("admission"), fees: fraction("fees"),
    programs: progress.programsReviewed ? 100 : programs.length ? 50 : 0,
    media: mediaDocs.length || progress.mediaLinks.length ? 100 : 0,
    review: Math.round((confirmed.length + Number(progress.documentsReady) + Number(!programs.length || progress.programsReviewed)) * 100 / (partnerIntakeFields.length + 2)),
  };

  useEffect(() => {
    if (stepHeading.current) {
      window.scrollTo(0, 0);
      stepHeading.current.focus({ preventScroll: true });
    }
  }, [progress.step, sent]);

  const failure = (code: string) => {
    if (["ONBOARDING_LINK_UNAVAILABLE", "ONBOARDING_NOT_FOUND"].includes(code)) return t("This invitation is unavailable or has expired.", "Bu bağlantının süresi dolmuş veya bağlantı geçersiz.");
    if (code === "ONBOARDING_DOCUMENT_LIMIT") return t("The file limit has been reached.", "Dosya sınırına ulaşıldı.");
    if (code === "ONBOARDING_LOGO_LIMIT") return copy("partnerIntake.logoLimit");
    if (code === "INVALID_ONBOARDING_INPUT" || code === "ONBOARDING_INVALID_PROGRAM") return copy("universityOnboarding.invalidValue");
    if (code === "ONBOARDING_INVALID_CATALOG_OPTION") return t("Check the catalogue selection or score scale.", "Katalog seçimini veya puan ölçeğini kontrol edin.");
    if (code === "ONBOARDING_INVALID_PROGRAM_SHEET") return t("Use a readable Excel or CSV with up to 750 programme rows.", "En fazla 750 program satırı içeren okunabilir bir Excel veya CSV yükleyin.");
    if (code === "ONBOARDING_PROGRAM_FILE_EXISTS") return t("Remove the current programme file before replacing it.", "Yeni program dosyası eklemeden önce mevcut dosyayı kaldırın.");
    if (code === "ONBOARDING_CHANGED") return t("The draft changed or a file is still being read. Please try again.", "Taslak değişti veya belge okunuyor. Tekrar deneyin.");
    if (code === "ONBOARDING_INCOMPLETE") return t("Complete the remaining required information before sending.", "Göndermeden önce açık zorunlu maddeleri tamamlayın.");
    return t("This action could not be completed. Please try again.", "İşlem tamamlanamadı. Lütfen tekrar deneyin.");
  };

  function fileRows(files: PartnerIntakeDocument[]) {
    return files.length ? <ul className="space-y-2">{files.map(file => <li key={file.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
      <FileText className="size-4 shrink-0 text-primary" /><span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
      <span className={file.state === "read" ? "text-xs font-medium text-emerald-700" : "text-xs text-muted-foreground"}>
        {file.state === "read" ? t("Read", "Okundu") : file.state === "failed" ? t("Could not read", "Okunamadı") : t("Uploaded", "Yüklendi")}</span>
      <Button variant="ghost" size="icon" className="size-7" disabled={Boolean(busy) || reading} aria-label={t("Remove file", "Dosyayı kaldır") + " · " + file.name}
        onClick={() => remove(file.id)}><X className="size-3.5" /></Button>
    </li>)}</ul> : null;
  }

  function dropzone() {
    const title = copy("universityOnboarding.partnerAdmissionDocs");
    return <div className="space-y-3">
      <div><h3 className="font-semibold">{title}</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">{copy("partnerIntake.singleUploadHint")}</p></div>
      <div className={"flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center " +
        (dragging ? "border-primary bg-primary/10" : "border-primary/25 bg-primary/5")}
        onDragOver={event => { event.preventDefault(); if (!busy && !reading) setDragging(true); }}
        onDragLeave={() => setDragging(false)} onDrop={event => {
          event.preventDefault(); setDragging(false);
          if (!busy && !reading) upload(Array.from(event.dataTransfer.files), "admissions");
        }}>
        <Upload size={30} className="text-primary" />
        <Button size="sm" disabled={Boolean(busy) || reading} onClick={() => documentPicker.current?.click()}>{copy("partnerIntake.chooseDocuments")}</Button>
        <input className="sr-only" type="file" ref={documentPicker} aria-label={title} accept={acceptByKind.admissions}
          multiple disabled={Boolean(busy) || reading} onChange={event => { upload(Array.from(event.target.files ?? []), "admissions"); event.target.value = ""; }} />
        <p className="text-xs text-muted-foreground">PDF, DOCX, XLSX, CSV, PPTX, JPG, PNG</p>
      </div>
      {fileRows(admissionDocs)}
    </div>;
  }

  function fieldEditor(item: PartnerIntakeField) {
    const [en, turkish, enHint, trHint] = labels[item];
    const sourceProposals = findings[item] ?? [];
    const completeProcess = item === "process" ? sourceProposals.filter(option => !option.missing?.length) : [];
    const proposals = completeProcess.length ? completeProcess : sourceProposals;
    const candidate = proposals[0];
    const multiple = Boolean(candidate && proposals.some(option => comparable(option.value) !== comparable(candidate.value)));
    const structured = structuredPartnerFields.includes(item);
    const textDraft = item === "process" || item === "refunds";
    const current = edits[item] ?? answers[item] ?? (textDraft && !multiple ? candidate?.value : undefined) ?? "";
    const missing = item === "process" && !confirmed.includes(item) ? candidate?.missing ?? [] : [];
    const incomplete = item === "process" && incompleteProcess(data, current);
    const showingSuggestedText = Boolean(textDraft && candidate && !multiple && comparable(current) === comparable(candidate.value));
    const onEdit = (value: string) => setEdits(previous => ({ ...previous, [item]: value }));
    const confirmUnavailable = !current.trim() || Boolean(busy) || incomplete;
    return <article className="space-y-3 rounded-xl border p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={"intake-label-" + item} className="font-semibold">{t(en, turkish)}</h3>
        {confirmed.includes(item) ? <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900">{t("Confirmed", "Onaylandı")}</span> :
          candidate ? <span className={"rounded-full px-2 py-1 text-xs font-medium " + (multiple || missing.length ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900")}>
            {missing.length ? copy("partnerIntake.completeProcess") : multiple ? t("Different proposals", "Farklı öneriler var") : t("Found in documents", "Belgede bulundu")}</span> : null}
      </div>
      <p id={"intake-hint-" + item} className="text-sm text-muted-foreground">{structured ? copy(
        ["applicationFee", "enrollmentFee", "deposit"].includes(item) ? "partnerIntake.feeHint" : "partnerIntake." + item + "Hint") : t(enHint, trHint)}</p>
      {missing.length > 0 && <ul className="list-disc space-y-1 rounded-lg bg-amber-50 py-2 pe-3 ps-8 text-sm text-amber-900">
        {missing.map(part => <li key={part}>{copy(part === "steps" ? "partnerIntake.missingSteps" : "partnerIntake.missingLink")}</li>)}
      </ul>}
      {candidate && showingSuggestedText && <p className="text-xs text-muted-foreground">{copy("universityOnboarding.sourceDocument")} · {names.get(candidate.documentId)}</p>}
      {candidate && (textDraft ? !showingSuggestedText : !confirmed.includes(item)) && <div className="space-y-2">{(multiple ? proposals.slice(0, 5) : [candidate]).map((option, index) => <div
        className="space-y-2 rounded-lg border bg-muted/40 p-3" key={index}>
        <p className="whitespace-pre-line break-words text-sm">{option.value}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="max-w-full break-all text-xs text-muted-foreground">{names.get(option.documentId)}</span>
          {!structured && <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => textDraft ? onEdit(option.value) : confirm({ [item]: option.value })}>
            {textDraft ? copy("partnerIntake.useDraft") : t("Confirm suggestion", "Öneriyi onayla")}</Button>}
        </div>
      </div>)}</div>}
      {completeProcess.length > 0 && sourceProposals.some(option => option.missing?.length) && <details className="rounded-lg border p-3 text-sm">
        <summary className="cursor-pointer font-medium">{t("Additional source notes", "Diğer belgelerdeki notlar")}</summary>
        {sourceProposals.filter(option => option.missing?.length).slice(0, 5).map((option, index) => <div key={index} className="mt-2 space-y-1">
          <p className="whitespace-pre-line break-words">{option.value}</p><p className="text-xs text-muted-foreground">{names.get(option.documentId)}</p>
        </div>)}
      </details>}
      {structured && data ? <>
        {answers[item] && <p className="whitespace-pre-line break-words rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">{answers[item]}</p>}
        <PartnerStructuredField key={item} field={item} data={data} details={details} programs={programs} disabled={Boolean(busy)} t={copy} locale={locale}
          update={patch => updateDetails(item, patch)} confirm={(patch, answer) => { updateDetails(item, patch); confirm({ [item]: answer }); }} />
      </> : <>
        <Textarea id={"intake-" + item} aria-labelledby={"intake-label-" + item} aria-describedby={"intake-hint-" + item}
          rows={textDraft ? 5 : 3} maxLength={2200} disabled={Boolean(busy)} value={current} onChange={event => onEdit(event.target.value)} />
        <Button size="sm" variant="outline" disabled={confirmUnavailable} onClick={() => confirm({ [item]: current.trim() })}>{copy("partnerIntake.confirmAnswer")}</Button>
      </>}
    </article>;
  }

  const index = partnerIntakeSteps.indexOf(progress.step);
  const navigate = (destination: Step, item?: PartnerIntakeField) => {
    if (destination === progress.step || (!progress.documentsReady && destination !== "documents")) return;
    setActiveField(item); setMobileChecklist(false);
    save(destination);
  };
  const readyThisStep = currentFields.filter(item => !structuredPartnerFields.includes(item) && item !== "process" &&
    !confirmed.includes(item) && edits[item] === undefined).flatMap(item => {
    const candidates = findings[item] ?? [];
    return candidates.length && candidates.every(option => comparable(option.value) === comparable(candidates[0].value)) ? [[item, candidates[0].value]] : [];
  });

  return <div lang={tr ? "tr" : "en"} dir="ltr" className="min-h-screen bg-[#f3f6fa] text-foreground dark:bg-background">
    <header className="border-b bg-card"><div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-7">
      <img src="/api/settings/branding/logo?variant=header" alt="Find & Study" width={155} height={43} className="max-h-12 object-contain" />
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockKeyhole className="size-3.5" />{t("Private university invitation", "Üniversiteye özel bağlantı")}</span>
        <div className="flex gap-1" role="group" aria-label={t("Page language", "Sayfa dili")}>
          <Button size="sm" variant={tr ? "ghost" : "outline"} aria-pressed={!tr} lang="en" onClick={() => selectLanguage(false)}>English</Button>
          <Button size="sm" variant={tr ? "outline" : "ghost"} aria-pressed={tr} lang="tr" onClick={() => selectLanguage(true)}>Türkçe</Button>
        </div>
      </div>
    </div></header>
    <main className="mx-auto max-w-6xl space-y-5 px-4 pb-12 pt-5 sm:px-7 sm:pt-8">
      {!data && <p role={error ? "alert" : "status"} className="rounded-xl border bg-card p-5">{error ? failure(error) : t("Loading your invitation…", "Bağlantınız yükleniyor…")}</p>}
      {data && sent && <section className="mx-auto max-w-2xl space-y-4 rounded-2xl border bg-card px-6 py-10 text-center sm:py-16">
        <CircleCheck className="mx-auto size-14 text-emerald-600" />
        <p className="text-sm font-medium text-muted-foreground">{data.university} · {data.academicYear}–{data.academicYear + 1}</p>
        <h1 ref={stepHeading} tabIndex={-1} className="text-3xl font-semibold tracking-tight">{t("Thank you for sharing your information", "Bilgilerinizi paylaştığınız için teşekkürler")}</h1>
        <p className="text-muted-foreground">{t("Your submission has been received and is awaiting review by Find & Study.",
          "Gönderiminiz alındı ve Find & Study ekibinin incelemesini bekliyor.")}</p>
      </section>}
      {data && !sent && loadedLanguage === locale && <>
        <section className="rounded-2xl bg-[#142c66] px-5 py-5 text-white sm:px-7 sm:py-6">
          <p className="mb-1.5 flex flex-wrap items-center gap-2 text-sm text-blue-100"><GraduationCap className="size-4" />{data.university} · {data.academicYear}–{data.academicYear + 1}</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("Share your admissions information", "Başvuru bilgilerinizi paylaşın")}</h1>
        </section>
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_292px]">
          <aside className="sticky top-2 z-10 min-w-0 rounded-xl border bg-card p-3 shadow-sm lg:top-4 lg:order-2 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:p-4">
            <div className="hidden items-center gap-2 px-1 pb-3 text-sm font-semibold lg:flex"><ClipboardCheck className="size-4 text-primary" />{t("Admissions checklist", "Başvuru kontrol listesi")}</div>
            <button type="button" className="flex w-full items-center justify-between gap-2 text-start text-sm font-medium lg:hidden"
              aria-expanded={mobileChecklist} onClick={() => setMobileChecklist(!mobileChecklist)}>
              <span>{t(steps[progress.step].en, steps[progress.step].tr)} · {index + 1}/{partnerIntakeSteps.length}</span>
              <span>{tr ? "%" + percentage[progress.step] : percentage[progress.step] + "%"}</span>
            </button>
            <nav aria-label={t("Admissions checklist", "Başvuru kontrol listesi")} className={(mobileChecklist ? "mt-2 block " : "hidden ") + "lg:mt-0 lg:block"}>
              {partnerIntakeSteps.map(step => {
                const { en, tr: turkish, icon: Icon } = steps[step];
                const percent = percentage[step];
                return <button type="button" key={step} aria-current={progress.step === step ? "step" : undefined}
                  disabled={Boolean(busy) || !progress.documentsReady && step !== "documents"} onClick={() => navigate(step)}
                  className={"mb-1 block w-full rounded-lg px-2.5 py-2 text-start text-xs hover:bg-muted disabled:cursor-default disabled:opacity-60 " +
                    (progress.step === step ? "bg-primary/10 text-primary" : "")}>
                  <span className="flex justify-between gap-2"><span className="flex items-center gap-1.5 font-medium"><Icon className="size-3.5 shrink-0" />{t(en, turkish)}</span>
                    <span className="tabular-nums">{tr ? "%" + percent : percent + "%"}</span></span>
                  <span role="progressbar" aria-label={t(en, turkish)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="relative mt-1.5 block h-1.5 w-full overflow-hidden rounded bg-muted">
                    <span className="absolute inset-0 rounded bg-gradient-to-r from-red-600 via-amber-500 to-emerald-600 transition-[clip-path] motion-reduce:transition-none"
                      style={{ clipPath: "inset(0 " + (100 - Math.max(2, percent)) + "% 0 0)" }} />
                  </span>
                </button>;
              })}
            </nav>
          </aside>
          <section aria-labelledby="partner-step-title" className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-6 lg:order-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 tabIndex={-1} ref={stepHeading} id="partner-step-title" className="text-xl font-semibold outline-none">{t(steps[progress.step].en, steps[progress.step].tr)}</h2>
              <span className="text-xs tabular-nums text-muted-foreground">{index + 1} / {partnerIntakeSteps.length}</span></div>
            {error && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{failure(error)}</p>}
            {(message || busy) && <p role="status" className="text-sm text-muted-foreground">{busy || message}</p>}
            {reading && <div role="status" className="flex gap-2 rounded-lg bg-primary/5 p-3 text-sm"><Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
              {t("Reading your files. You can continue completing the form.", "Dosyalarınız okunuyor. Formu doldurmaya devam edebilirsiniz.")}</div>}
            {(failedReading || refreshAvailable) && !reading && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              <span>{failedReading ? t("Some files could not be read. You can retry or enter the missing information.", "Bazı dosyalar okunamadı. Tekrar deneyebilir veya eksikleri elle girebilirsiniz.") : copy("partnerIntake.refreshHint")}</span>
              <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void startReading(true)}>{copy("partnerIntake.reread")}</Button>
            </div>}
            {progress.step === "documents" && <>
              {data.aiEnabled && <p className="flex gap-2 rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground"><Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
                {copy("partnerIntake.aiUploadHint")}</p>}
              {dropzone()}
              <p className="text-xs text-muted-foreground">{t("Up to 20 files, 5 MB each.", "Dosya başına 5 MB, en fazla 20 dosya.")}</p>
            </>}
            {currentFields.length > 0 && <>
              <div className="flex flex-wrap gap-1.5" aria-label={t("Section fields", "Bölümdeki alanlar")}>
                {currentFields.map(item => <Button size="sm" variant={field === item ? "default" : "outline"} aria-pressed={field === item} key={item} onClick={() => setActiveField(item)}>
                  {confirmed.includes(item) && <Check className="size-3.5" aria-hidden="true" />}{partnerIntakeFieldTitle(item, tr)}</Button>)}
              </div>
              {readyThisStep.length > 1 && <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => confirm(Object.fromEntries(readyThisStep))}>{t("Confirm suggestions for this step", "Bu adımdaki önerileri onayla")}</Button>}
              {field && fieldEditor(field)}
            </>}
            {progress.step === "programs" && <PartnerProgramReview catalogue={data.catalogue} programs={programs} exceptions={progress.exceptions} answers={answers} details={details}
              t={t} copy={copy} update={updateProgramDetails} fieldName={item => partnerIntakeFieldTitle(item, tr)} reviewing={reading} hasFile={admissionDocs.length > 0}
              setExceptions={exceptions => setProgress(previous => ({ ...previous, exceptions }))} />}
            {progress.step === "media" && <>
              <p className="text-sm text-muted-foreground">{t("Optional. Add the logo, campus photos or links you want the team to review.", "İsteğe bağlı. Ekibin incelemesini istediğiniz logo, kampüs görselleri veya bağlantıları ekleyin.")}</p>
              <PartnerIntakeMedia documents={mediaDocs} mediaLinks={progress.mediaLinks} load={loadMedia}
                upload={upload} remove={remove} disabled={Boolean(busy) || reading} t={t} copy={copy} setLinks={mediaLinks => setProgress(previous => ({ ...previous, mediaLinks }))} />
            </>}
            {progress.step === "review" && <div className="space-y-3">
              <p className="text-sm text-muted-foreground">{t("Your submission will wait for approval by Find & Study.", "Gönderiminiz Find & Study ekibinin onayını bekleyecek.")}</p>
              {partnerIntakeFields.map(item => {
                const owner = partnerIntakeSteps.find(step => steps[step].fields.includes(item))!;
                const proposals = findings[item] ?? [];
                const fromDocuments = structuredDrafts[item] || proposals.some(option => !option.missing?.length);
                return <div key={item} className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
                  <div className="min-w-0"><p className="font-medium">{partnerIntakeFieldTitle(item, tr)}</p>
                    {confirmed.includes(item) ? <p className="whitespace-pre-line break-words text-muted-foreground">{answers[item]}</p> :
                      fromDocuments ? <p className="text-emerald-800 dark:text-emerald-300">{t("Document draft ready to review", "Belge önerisi incelemeye hazır")}</p> :
                        <p className="text-amber-800 dark:text-amber-300">{proposals.length ? t("More details needed", "Ek bilgi gerekiyor") :
                          t("Answer needed", "Yanıt gerekiyor")}</p>}</div>
                  <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => navigate(owner, item)}>{t("Review", "İncele")}</Button>
                </div>;
              })}
              {programs.length > 0 && !progress.programsReviewed && <Button variant="outline" onClick={() => navigate("programs")}>{t("Review the programme list", "Program listesini incele")}</Button>}
            </div>}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              {index > 0 ? <Button variant="ghost" disabled={Boolean(busy)} onClick={() => save(partnerIntakeSteps[index - 1])}>
                <ArrowLeft className="size-4" />{t("Back", "Geri")}</Button> : <span />}
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" disabled={Boolean(busy)} onClick={() => save(progress.step)}>{t("Save draft", "Taslağı kaydet")}</Button>
                {progress.step === "review" ? <Button disabled={Boolean(busy) || reading || !ready} onClick={() => save("review", false, true)}>{t("Send to Find & Study", "Find & Study’ye gönder")}<Check className="size-4" /></Button> :
                  <Button disabled={Boolean(busy) || progress.step === "documents" && !hasDocuments || progress.step === "programs" && reading}
                    onClick={() => { setActiveField(undefined); save(partnerIntakeSteps[index + 1], true); }}>
                    {t("Save and continue", "Kaydet ve devam et")}<ArrowRight className="size-4" /></Button>}
              </div>
            </div>
          </section>
        </div>
      </>}
    </main>
  </div>;
}
