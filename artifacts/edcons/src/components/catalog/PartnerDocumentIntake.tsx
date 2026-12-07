import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowRight, CalendarDays, Check, CircleAlert, ClipboardCheck, CloudUpload, FileText, GraduationCap, LoaderCircle, LockKeyhole, Sparkles } from "lucide-react";
import { partnerIntakeAccept, partnerIntakeFields, partnerIntakeFileLimit, partnerIntakeMaxFiles,
  type PartnerIntakeDocument, type PartnerIntakeField, type PartnerIntakeView } from "@workspace/api-zod/university-partner-intake";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Intake = PartnerIntakeView & { university: string; academicYear: number; revision: number; aiEnabled: boolean };
type Policy = { hash: string; provider: string; model: string };
type Answers = Intake["answers"];
const path = "/api/public/university-onboarding/partner-intake";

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

const comparable = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

export function PartnerDocumentIntake() {
  const [tr, setTurkish] = useState(() => new URLSearchParams(window.location.search).get("lang") === "tr");
  const t = (english: string, turkish: string) => tr ? turkish : english;
  const [token] = useState(() => window.location.hash.slice(1));
  const [data, setData] = useState<Intake>();
  const [answers, setAnswers] = useState<Answers>({});
  const [edits, setEdits] = useState<Answers>({});
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [policy, setPolicy] = useState<Policy>();
  const [dragging, setDragging] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [manualReview, setManualReview] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const checklist = useRef<HTMLElement>(null);
  const currentAction = useRef(false);

  async function request<T>(suffix = "", init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("X-University-Onboarding-Token", token);
    const response = await fetch(path + suffix, { ...init, headers, credentials: "omit", cache: "no-store" });
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { code?: string } | null;
      throw new Error(problem?.code ?? String(response.status));
    }
    return response.json() as Promise<T>;
  }

  useEffect(() => {
    const controller = new AbortController();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) { setError("ONBOARDING_LINK_UNAVAILABLE"); return; }
    void request<Intake>("", { signal: controller.signal }).then(payload => {
      setData(payload); setAnswers(payload.answers);
    }).catch((reason: Error) => {
      if (!controller.signal.aborted) setError(reason.message);
    });
    return () => controller.abort();
  }, [token]);

  const findings = data?.findings ?? {};
  const stateOf = (field: PartnerIntakeField) => {
    if (answers[field]?.trim()) return "confirmed";
    const options = findings[field] ?? [];
    if (!options.length) return "missing";
    return options.every(option => comparable(option.value) === comparable(options[0].value)) ? "found" : "conflict";
  };
  const toDo = partnerIntakeFields.filter(field => ["missing", "conflict"].includes(stateOf(field)));
  const completed = partnerIntakeFields.filter(field => !toDo.includes(field));
  const documents = data?.documents ?? [];
  const names = new Map(documents.map(file => [file.id, file.name]));
  const pending = documents.filter(file => file.state !== "read");
  const currentYear = data?.academicYear;
  const sent = Boolean(data?.submittedAt);
  const reviewVisible = sent || manualReview || completed.length > 0 || (documents.length > 0 &&
    (!data?.aiEnabled || documents.every(document => document.state !== "uploaded")));
  const failLabel = (code: string) => {
    if (code === "ONBOARDING_LINK_UNAVAILABLE" || code === "ONBOARDING_NOT_FOUND") return t("This invitation has expired or is unavailable.", "Bu bağlantının süresi dolmuş veya bağlantı geçersiz.");
    if (code === "ONBOARDING_DOCUMENT_LIMIT") return t("The document limit has been reached.", "Belge sınırına ulaşıldı.");
    if (code === "ONBOARDING_CHANGED") return t("The draft changed. Refresh to load the latest version.", "Taslak değişti. Son sürüm için sayfayı yenileyin.");
    if (code === "ONBOARDING_AI_DISABLED") return t("Document reading is temporarily unavailable. Your files are saved.", "Belge okuma geçici olarak kullanılamıyor. Dosyalarınız kaydedildi.");
    if (code === "ONBOARDING_INCOMPLETE") return t("Add at least one document and complete every open item before sending.", "Göndermeden önce en az bir belge ekleyip açık kalan maddeleri tamamlayın.");
    return t("This action could not be completed. Please try again.", "İşlem tamamlanamadı. Lütfen tekrar deneyin.");
  };

  async function run(label: string, action: () => Promise<void>) {
    if (currentAction.current || sent) return;
    currentAction.current = true;
    setBusy(label); setMessage(""); setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "ERROR"); }
    finally { currentAction.current = false; setBusy(""); }
  }

  function upload(selection: FileList | File[]) {
    if (!data || sent) return;
    const files = Array.from(selection);
    if (!files.length) return;
    void run(t("Uploading documents", "Belgeler yükleniyor"), async () => {
      let revision = data.revision;
      let accepted = 0;
      const failed: string[] = [];
      for (const file of files.slice(0, partnerIntakeMaxFiles)) {
        if (!partnerIntakeAccept.split(",").some(extension => file.name.toLowerCase().endsWith(extension)) ||
            !file.size || file.size > partnerIntakeFileLimit) { failed.push(file.name); continue; }
        try {
          const uploaded = await request<{ revision: number }>("/documents", { method: "PUT", headers: {
            "Content-Type": "application/octet-stream", "X-Onboarding-Revision": String(revision), "X-Onboarding-Filename": encodeURIComponent(file.name),
          }, body: file });
          revision = uploaded.revision;
          accepted++;
        } catch (reason) {
          if (reason instanceof Error && ["ONBOARDING_CHANGED", "ONBOARDING_DOCUMENT_LIMIT", "ONBOARDING_LINK_UNAVAILABLE", "429"].includes(reason.message)) {
            setData(await request<Intake>());
            throw reason;
          }
          failed.push(file.name);
        }
      }
      setData(await request<Intake>());
      const count = accepted + t(" files received.", " dosya alındı.");
      const skipped = failed.length ? t(" Files to check: ", " Kontrol edin: ") + failed.slice(0, 5).join(", ") : "";
      const overflow = files.length > partnerIntakeMaxFiles ? t(" The batch exceeded 20 files.", " Seçim 20 dosyayı aştı.") : "";
      setMessage(count + skipped + overflow);
    });
  }

  function readDocuments() {
    if (!data || !pending.length) return;
    if (!policy) {
      void run(t("Checking document reader", "Belge okuyucu kontrol ediliyor"), async () => {
        setPolicy(await request<Policy>("/ai/disclosure"));
      });
      return;
    }
    void run(t("Reading documents", "Belgeler okunuyor"), async () => {
      let revision = data.revision, readCount = 0;
      try {
        for (const file of pending) {
          const result = await request<{ revision: number; state: PartnerIntakeDocument["state"] }>("/documents/" + encodeURIComponent(file.id) + "/read", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision, policyHash: policy.hash }),
          });
          revision = result.revision;
          if (result.state === "read") readCount++;
          setData(current => current && ({ ...current, revision, documents: current.documents.map(doc => doc.id === file.id ? { ...doc, state: result.state } : doc) }));
          setBusy(readCount + " / " + pending.length + t(" documents read", " belge okundu"));
        }
      } finally {
        setPolicy(undefined);
        setData(await request<Intake>());
      }
      setManualReview(true);
      requestAnimationFrame(() => checklist.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
      setMessage(readCount + t(" files read. Check the remaining items below.", " belge okundu. Aşağıdaki açık maddeleri inceleyin."));
    });
  }

  function save(submit: boolean) {
    if (!data) return;
    const cleaned = Object.fromEntries(Object.entries({ ...answers, ...edits }).filter(([, value]) => value.trim()).map(([field, value]) => [field, value.trim()]));
    void run(submit ? t("Sending information", "Bilgiler gönderiliyor") : t("Saving draft", "Taslak kaydediliyor"), async () => {
      const result = await request<{ revision: number; submittedAt: string | null }>("", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: data.revision, answers: cleaned, submit }),
      });
      setData({ ...data, ...result, answers: cleaned });
      setAnswers(cleaned);
      setEdits({});
      setMessage(submit ? t("Information sent to Find & Study.", "Bilgiler Find & Study ekibine gönderildi.") : t("Draft saved. Return using the same link.", "Taslak kaydedildi. Aynı bağlantıyla geri dönebilirsiniz."));
    });
  }

  function confirmAnswer(field: PartnerIntakeField, value: string) {
    if (!value.trim()) return;
    setAnswers(previous => ({ ...previous, [field]: value.trim() }));
    setEdits(previous => { const next = { ...previous }; delete next[field]; return next; });
  }

  function fieldCard(field: PartnerIntakeField, editable: boolean) {
    const state = stateOf(field);
    const found = state === "found" || state === "confirmed";
    const [en, turkish, enHint, trHint] = labels[field];
    const sources = findings[field] ?? [];
    return <article key={field} className={"min-w-0 rounded-xl border p-4 sm:p-5 " + (found ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900 dark:bg-emerald-950/20" : "bg-card")}>
      <div className="flex flex-wrap items-start justify-between gap-2"><h3 className="font-semibold" id={"intake-label-" + field}>{t(en, turkish)}</h3>
        <span className={found ? "rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-900" : "rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900"}>
          {state === "confirmed" ? t("Completed", "Tamamlandı") : state === "found" ? t("Found in documents", "Belgede bulundu") : state === "conflict" ? t("Check different values", "Farklı bilgileri kontrol edin") : t("To complete", "Eksik")}
        </span>
      </div>
      {editable && !sent && <p id={"intake-hint-" + field} className="mt-2 text-sm text-muted-foreground">{t(enHint, trHint)}</p>}
      {(!editable || sent) && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{answers[field] || sources[0]?.value}</p>}
      {sources.length > 0 && <ul className="mt-3 space-y-2 text-sm">
        {sources.slice(0, 4).map(source => <li key={source.documentId} className="rounded-lg border bg-background/70 px-3 py-2">
          {state === "conflict" && <p className="mb-1 whitespace-pre-wrap break-words">{source.value}</p>}
          <span className="break-words text-xs text-muted-foreground">{names.get(source.documentId)} · {source.location}</span>
          {state === "conflict" && !sent && <Button type="button" size="sm" variant="ghost" className="mt-1" onClick={() => confirmAnswer(field, source.value)}>{t("Use this answer", "Bu yanıtı kullan")}</Button>}
        </li>)}
      </ul>}
      {editable && !sent && <div className="mt-3 space-y-2">
        <Textarea className="bg-background" id={"intake-" + field} aria-labelledby={"intake-label-" + field}
          aria-describedby={"intake-hint-" + field} rows={field === "calendar" ? 4 : 2} maxLength={2200}
          placeholder={field === "calendar" ? t("Fall 2027 | Opens 1 March 2027 | Closes 30 June 2027", "Güz 2027 | Açılış 1 Mart 2027 | Son tarih 30 Haziran 2027") : undefined}
          value={edits[field] ?? ""} onChange={event => setEdits(previous => ({ ...previous, [field]: event.target.value }))} />
        <Button type="button" variant="outline" size="sm" disabled={!edits[field]?.trim()} onClick={() => confirmAnswer(field, edits[field]!)}>{t("Confirm answer", "Yanıtı tamamla")}</Button>
      </div>}
      {!editable && !sent && <details className="mt-3 space-y-2 text-sm"><summary className="cursor-pointer font-medium text-primary">{t("Edit answer", "Yanıtı düzenle")}</summary>
        <Textarea className="bg-background" aria-labelledby={"intake-label-" + field} rows={3} maxLength={2200}
          value={edits[field] ?? answers[field] ?? sources[0]?.value ?? ""} onChange={event => setEdits(previous => ({ ...previous, [field]: event.target.value }))} />
        <Button type="button" variant="outline" size="sm" disabled={!edits[field]?.trim()} onClick={() => confirmAnswer(field, edits[field]!)}>{t("Confirm answer", "Yanıtı tamamla")}</Button>
      </details>}
    </article>;
  }

  return <div lang={tr ? "tr" : "en"} dir="ltr" className="min-h-screen bg-[#f3f6fa] text-foreground dark:bg-background">
    <header className="border-b bg-card"><div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-7">
      <img src="/api/settings/branding/logo?variant=header" alt="Find & Study" width={155} height={43} className="max-h-12 object-contain" />
      <div className="flex flex-wrap items-center gap-3"><span className="inline-flex items-center gap-2 text-xs text-muted-foreground"><LockKeyhole className="size-3.5" />{t("Private university invitation", "Üniversiteye özel bağlantı")}</span>
        <div className="flex gap-1" role="group" aria-label={t("Page language", "Sayfa dili")}>
          <Button type="button" size="sm" variant={tr ? "ghost" : "outline"} lang="en" aria-pressed={!tr} onClick={() => setTurkish(false)}>English</Button>
          <Button type="button" size="sm" variant={tr ? "outline" : "ghost"} lang="tr" aria-pressed={tr} onClick={() => setTurkish(true)}>Türkçe</Button>
        </div>
      </div>
    </div></header>
    <main className="mx-auto max-w-6xl space-y-6 px-4 pb-12 pt-6 sm:px-7 sm:pt-9">
      <section className="rounded-3xl bg-[#142c66] px-6 py-8 text-white sm:px-10 sm:py-11">
        {data && <p className="mb-3 flex flex-wrap items-center gap-2 text-sm font-medium text-blue-100"><GraduationCap className="size-4" />{data.university} · {currentYear}–{currentYear! + 1}</p>}
        <h1 className="max-w-3xl text-3xl font-semibold tracking-tight sm:text-4xl">{t("Share your admissions information", "Başvuru bilgilerinizi paylaşın")}</h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-blue-100 sm:text-base">{t("Upload the documents you already have. We’ll read them and show what still needs an answer.", "Elinizdeki belgeleri yükleyin. Belgeleri okuyup yanıt bekleyen maddeleri göstereceğiz.")}</p>
      </section>
      {!data && <p role={error ? "alert" : "status"} className="rounded-xl border bg-card p-5">{error ? failLabel(error) : t("Loading your invitation…", "Bağlantınız yükleniyor…")}</p>}
      {data && <>
        {sent && <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900"><Check className="size-5" />{t("Information received. The Find & Study team will review it.", "Bilgiler alındı. Find & Study ekibi inceleyecek.")}</p>}
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
          <section className="min-w-0 space-y-4 rounded-2xl border bg-card p-5 sm:p-7">
            <h2 className="text-xl font-semibold">{t("University documents", "Üniversite belgeleri")}</h2>
            <p className="text-sm text-muted-foreground">{t("Programme lists, admissions guides, fees and refund policies can all go here together.", "Program listeleri, kabul kılavuzları, ücretler ve iade koşullarını aynı alana yükleyin.")}</p>
            {!sent && <div className={"rounded-2xl border-2 border-dashed p-6 text-center sm:p-9 " + (dragging ? "border-primary bg-primary/15" : "border-primary/30 bg-primary/5")}
              onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
              onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
              onDrop={event => { event.preventDefault(); setDragging(false); if (!busy) upload(event.dataTransfer.files); }}>
              <CloudUpload className="mx-auto size-11 text-primary" aria-hidden="true" />
              <p className="mt-2 font-semibold">{t("Drop your files here", "Dosyalarınızı buraya bırakın")}</p>
              <input ref={filePicker} type="file" multiple accept={partnerIntakeAccept} hidden onChange={event => { if (event.target.files) upload(event.target.files); event.target.value = ""; }} />
              <Button className="mt-3" disabled={Boolean(busy) || documents.length >= partnerIntakeMaxFiles} onClick={() => filePicker.current?.click()}>{t("Choose files", "Dosya seç")}</Button>
              <p className="mt-3 text-xs text-muted-foreground">{t("PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), JPG, PNG. Up to 20 files, 5 MB each.", "PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), JPG ve PNG. En fazla 20 dosya, dosya başına 5 MB.")}</p>
            </div>}
            {documents.length > 0 && <ul className="max-h-72 space-y-2 overflow-y-auto">
              {documents.map(doc => <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                <span className="flex min-w-0 items-start gap-2 break-all"><FileText className="mt-0.5 size-4 shrink-0 text-primary" />{doc.name}</span>
                <span className={doc.state === "read" ? "text-xs font-semibold text-emerald-700 dark:text-emerald-400" : "text-xs text-muted-foreground"}>
                  {doc.state === "read" ? t("Read", "Okundu") : doc.state === "failed" ? t("Could not read", "Okunamadı") : t("Uploaded", "Yüklendi")}
                </span>
              </li>)}
            </ul>}
            {!sent && data.aiEnabled && pending.length > 0 && <div className="space-y-3">
              {policy && <p className="rounded-lg border bg-muted/50 p-3 text-sm">{t("To extract admissions facts, the uploaded documents will be processed by", "Başvuru bilgilerini çıkarmak için belgeler şu sağlayıcıya iletilecek")} <strong>{policy.provider} / {policy.model}</strong>.</p>}
              <div className="flex flex-wrap gap-2">
                <Button onClick={readDocuments} disabled={Boolean(busy)}><Sparkles className="size-4" />{policy ? t("Allow AI to read these files", "AI’ın bu dosyaları okumasına izin ver") : t("Read documents with AI", "Belgeleri AI ile oku")}</Button>
                {policy && <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setPolicy(undefined)}>{t("Cancel", "İptal")}</Button>}
              </div>
            </div>}
            {busy && <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />{busy}</p>}
            {message && <p role="status" className="break-words text-sm text-muted-foreground">{message}</p>}
            {error && <p role="alert" className="flex items-center gap-2 text-sm text-destructive"><CircleAlert className="size-4 shrink-0" />{failLabel(error)}</p>}
          </section>
          <aside className="space-y-4 self-start rounded-2xl border bg-card p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold"><ClipboardCheck className="size-4 text-primary" />{t("Admissions checklist", "Başvuru kontrol listesi")}</h2>
            <p className="text-3xl font-semibold tabular-nums">{completed.length}<span className="text-sm font-normal text-muted-foreground"> / {partnerIntakeFields.length}</span></p>
            <progress className="h-2 w-full accent-emerald-600" aria-label={t("Completed items", "Tamamlanan maddeler")} value={completed.length} max={partnerIntakeFields.length} />
            <p className="text-sm text-muted-foreground">{reviewVisible ? toDo.length + t(" items to complete or check.", " madde yanıt veya kontrol bekliyor.") :
              documents.length ? t("Read the documents to see what is missing.", "Eksikleri görmek için belgeleri okutun.") :
                t("The checklist will appear here after you add documents.", "Belgeleri ekledikten sonra kontrol listesi burada görünecek.")}</p>
            {documents.length > 0 && <Button type="button" variant="outline" className="w-full" disabled={Boolean(busy)} onClick={() => {
              if (!reviewVisible) setManualReview(true);
              requestAnimationFrame(() => checklist.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
            }}>{reviewVisible ? t("See checklist", "Kontrol listesini gör") : t("Enter answers manually", "Bilgileri elle tamamla")} <ArrowDown className="size-4" /></Button>}
          </aside>
        </div>
        {reviewVisible && <section ref={checklist} className="scroll-mt-4 rounded-2xl border bg-card p-5 sm:p-7">
          <h2 className="flex items-center gap-2 text-xl font-semibold"><CalendarDays className="size-5 text-primary" />{t("General admissions information", "Genel başvuru bilgileri")}</h2>
          <p className="mb-5 mt-2 text-sm text-muted-foreground">{t("Answer once for the university. If a rule varies, note the study level, department or semester in the same answer.", "Üniversite için bir kez yanıtlayın. Kural değişiyorsa eğitim seviyesini, alanı veya dönemi aynı yanıtta belirtin.")}</p>
          {toDo.length > 0 && <div className="grid gap-3 lg:grid-cols-2">{toDo.map(field => fieldCard(field, true))}</div>}
          {completed.length > 0 && <div className={toDo.length ? "mt-5" : ""}>
            <Button type="button" variant="outline" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}><Check className="size-4 text-emerald-700" />{completed.length} {t("completed items", "tamamlanan madde")}</Button>
            {showDone ? <div className="mt-3 grid gap-3 lg:grid-cols-2">{completed.map(field => fieldCard(field, false))}</div> :
              <ul className="mt-3 flex flex-wrap gap-2" aria-label={t("Completed items", "Tamamlanan maddeler")}>{completed.map(field =>
                <li key={field} className="flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-900">
                  <Check className="size-3.5" aria-hidden="true" />{partnerIntakeFieldTitle(field, tr)}
                </li>)}</ul>}
          </div>}
          {!sent && <div className="mt-6 flex flex-wrap justify-end gap-2 border-t pt-4">
            <Button variant="outline" disabled={Boolean(busy)} onClick={() => save(false)}>{t("Save draft", "Taslağı kaydet")}</Button>
            <Button disabled={Boolean(busy) || Boolean(toDo.length) || !documents.length} onClick={() => save(true)}>{t("Send to Find & Study", "Find & Study’ye gönder")}<ArrowRight className="size-4 rtl:rotate-180" /></Button>
          </div>}
        </section>}
      </>}
    </main>
  </div>;
}

export function partnerIntakeFieldTitle(field: PartnerIntakeField, tr: boolean) {
  return labels[field][tr ? 1 : 0];
}
