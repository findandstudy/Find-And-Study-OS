import { useEffect, useRef, useState } from "react";
import { AlertCircle, Clock, FileText, Globe, Loader2, Sparkles, X } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import type { InboxUrgency } from "./StaffInboxWorkflowControls";
import { CopyableInboxValue } from "./CopyableInboxValue";
import { InboxActionButton } from "./InboxActionButton";

export interface StaffInboxFeatures {
  draft: boolean;
  coverage: boolean;
  proofreading: boolean;
  documents: boolean;
  waiting: boolean;
  snooze: boolean;
  source: boolean;
  identityReview: boolean;
  urgency: boolean;
  digest: boolean;
  sourceIcons: boolean;
}

interface RequestedApplication {
  id: number;
  program: string | null;
  university: string | null;
  documents: string[];
}

export interface StaffInboxDetails {
  draft: boolean;
  review: boolean;
  urgency?: InboxUrgency | null;
  snooze: { until: string | null; lastInboundId: number } | null;
  requests: { applications: RequestedApplication[]; tooMany: boolean } | null;
  source: {
    domain: string | null;
    page: string | null;
    form: string | null;
    source: string | null;
    firstSeenAt: string;
    utm: Record<string, string | null>;
  } | null;
  identity: {
    nameDifference: { profileName: string; inboxName: string } | null;
    leadStage: string | null;
    studentStage: string | null;
  } | null;
}

interface StaffDraft { text: string; checks: string[]; sources: string[]; }
export interface StaffReplyReview { unanswered: string[]; correction: string | null; }

const emptyApplications: RequestedApplication[] = [];
const assistUrl = (id: number) => "/api/inbox/conversations/" + id + "/staff-assist";

function getDetails(id: number, signal: AbortSignal) {
  return customFetch<StaffInboxDetails>(assistUrl(id), { signal });
}

export function useStaffInboxDetails(id: number | null, features?: StaffInboxFeatures, refresh?: string) {
  const enabled = Boolean(features &&
    (features.draft || features.coverage || features.proofreading || features.documents || features.source || features.identityReview || features.snooze || features.urgency));
  const [details, setDetails] = useState<{ id: number; data: StaffInboxDetails } | null>(null);
  useEffect(() => {
    if (!id || !enabled) return;
    const controller = new AbortController();
    void getDetails(id, controller.signal).then((data) => {
      if (!controller.signal.aborted) setDetails({ id, data });
    }).catch(() => {
      if (!controller.signal.aborted) setDetails(null);
    });
    return () => controller.abort();
  }, [id, enabled, refresh]);
  return enabled && details?.id === id ? details.data : null;
}

export async function requestStaffReplyReview(id: number, reply: string, signal: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) return null;
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = window.setTimeout(cancel, 1800);
  try {
    return await customFetch<StaffReplyReview>(assistUrl(id), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "review", reply }),
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}

function applicationLabel(application: RequestedApplication) {
  return [application.program, application.university].filter(Boolean).join(" · ") || "#" + application.id;
}

export function StaffInboxSnoozeControl({
  id, state, onChanged,
}: {
  id: number;
  state: NonNullable<StaffInboxDetails["snooze"]>;
  onChanged: () => void;
}) {
  const { lang } = useUiLanguage();
  const tr = (en: string, turkish: string) => translateUi(lang, en, turkish);
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState(false);
  const [time, setTime] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function change(kind: "hour" | "tomorrow" | "custom" | "resume") {
    if (pending.current) return;
    const date = kind === "custom" ? new Date(time) : null;
    if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) {
      setError(tr("Choose a future date and time.", "İleri bir tarih ve saat seçin.")); return;
    }
    setError("");
    pending.current = true;
    setBusy(true);
    try {
      await customFetch("/api/inbox/conversations/" + id + "/staff-snooze", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "resume" ? { kind } : {
          kind, lastInboundId: state.lastInboundId, ...(date ? { until: date.toISOString() } : {}),
        }),
      });
      if (active.current) {
        setCustom(false);
        onChanged();
      }
    } catch (failure) {
      if (!active.current) return;
      const conflict = (failure as { status?: number })?.status === 409;
      setError(conflict
        ? tr("The conversation changed. Review it and try again.", "Konuşma güncellendi. İnceleyip tekrar deneyin.")
        : tr("Snooze could not be updated.", "Erteleme güncellenemedi."));
      if (conflict) onChanged();
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }
  const until = state.until ? new Date(state.until) : null;
  return (
    <div className="space-y-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <InboxActionButton disabled={busy}>
            <Clock aria-hidden="true" />
            {until ? tr("Snoozed", "Ertelendi") : tr("Snooze", "Ertele")}
          </InboxActionButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => void change("hour")}>{tr("For one hour", "Bir saat")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void change("tomorrow")}>{tr("Tomorrow at 09:00", "Yarın saat 09.00")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setCustom(true)}>{tr("Choose a date and time", "Tarih ve saat seç")}</DropdownMenuItem>
          {until && <DropdownMenuItem onSelect={() => void change("resume")}>{tr("Return to inbox", "Gelen kutusuna al")}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {until && <span className="ms-2 text-xs text-muted-foreground">{until.toLocaleString(lang, { dateStyle: "short", timeStyle: "short" })}</span>}
      {custom && (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="datetime-local" className="h-8 w-auto text-xs" value={time}
            aria-label={tr("Snooze until", "Erteleme bitişi")} onChange={event => setTime(event.target.value)} />
          <Button type="button" size="sm" className="h-8" disabled={busy} onClick={() => void change("custom")}>{tr("Snooze until then", "Bu zamana ertele")}</Button>
          <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setCustom(false)}>{tr("Cancel", "Vazgeç")}</Button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function StaffInboxDraftTools({
  id, details, reply, onDraft, blocked, windowClosed, busy, onTemplate,
}: {
  id: number;
  details: StaffInboxDetails;
  reply: string;
  onDraft: (text: string) => void;
  blocked: boolean;
  windowClosed: boolean;
  busy: boolean;
  onTemplate?: () => void;
}) {
  const { lang } = useUiLanguage();
  const tr = (en: string, turkish: string) => translateUi(lang, en, turkish);
  const [applicationId, setApplicationId] = useState("");
  const [suggestion, setSuggestion] = useState<StaffDraft | null>(null);
  const [inserted, setInserted] = useState(false);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<"draft" | "documents" | null>(null);
  const currentRequest = useRef<AbortController | null>(null);
  const currentReply = useRef(reply);
  const available = useRef({ blocked, windowClosed, busy });
  currentReply.current = reply;
  available.current = { blocked, windowClosed, busy };
  useEffect(() => () => currentRequest.current?.abort(), []);
  const applications = details.requests?.applications ?? emptyApplications;
  const chosen = applications.length === 1 ? String(applications[0].id) : applicationId;
  if (blocked || (!details.draft && !details.requests)) return null;

  async function prepare(kind: "draft" | "documents") {
    if (currentRequest.current || windowClosed || busy) return;
    const controller = new AbortController();
    currentRequest.current = controller;
    setPending(kind);
    setNotice("");
    setSuggestion(null);
    setInserted(false);
    try {
      let proposal: StaffDraft | null;
      if (kind === "draft") {
        proposal = await customFetch<StaffDraft | null>(assistUrl(id), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "draft" }), signal: controller.signal,
        });
        if (!proposal) setNotice(tr("There is no student message to answer yet.", "Henüz yanıtlanacak öğrenci mesajı yok."));
      } else {
        // Another user may have fulfilled a request after the conversation opened.
        const latest = await getDetails(id, controller.signal);
        const selected = latest.requests?.applications.find(application => String(application.id) === chosen);
        proposal = selected ? {
          text: [
            "Hello,",
            "Could you please provide the following documents for your application?",
            ...selected.documents.map(document => "• " + document),
            "Thank you.",
          ].join("\n\n"),
          checks: [],
          sources: [],
        } : null;
        if (!proposal) setNotice(tr("There are no outstanding requests for that application.", "Bu başvuruda açık belge talebi kalmadı."));
      }
      if (!proposal || controller.signal.aborted || available.current.blocked || available.current.windowClosed) return;
      setSuggestion(proposal);
      if (!currentReply.current.trim() && !available.current.busy) {
        onDraft(proposal.text);
        setInserted(true);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if ((error as { body?: { error?: string } })?.body?.error === "outside_24h_window" && onTemplate) {
        onTemplate();
      } else {
        setNotice(tr("Draft unavailable. You can still write your reply.", "Taslak hazırlanamadı. Yanıtınızı yazmaya devam edebilirsiniz."));
      }
    } finally {
      currentRequest.current = null;
      if (!controller.signal.aborted) setPending(null);
    }
  }

  if (windowClosed) return onTemplate ? (
    <Button type="button" size="sm" variant="outline" onClick={onTemplate} className="self-start gap-1.5">
      <FileText className="h-3.5 w-3.5" />{tr("Choose approved template", "Onaylı şablon seç")}
    </Button>
  ) : null;

  const showSuggestionPanel = suggestion && (!inserted || suggestion.checks.length > 0 || suggestion.sources.length > 0);
  const dismissLabel = tr("Dismiss", "Kapat");
  const dismissSuggestion = suggestion && (
    <InboxActionButton
      size="icon"
      className={showSuggestionPanel ? "absolute end-2 top-2" : undefined}
      aria-label={dismissLabel}
      title={dismissLabel}
      onClick={() => setSuggestion(null)}
    >
      <X aria-hidden="true" />
    </InboxActionButton>
  );

  return (
    <div className="space-y-2" aria-busy={Boolean(pending)} data-testid="inbox-draft-tools">
      <div className="flex flex-wrap items-center gap-2">
        {details.draft && (
          <Button type="button" size="sm" variant="outline" onClick={() => void prepare("draft")}
            disabled={busy || Boolean(pending)} className="h-7 gap-1.5 px-2 text-xs">
            {pending === "draft" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            {tr("Suggest draft", "Taslak öner")}
          </Button>
        )}
        {applications.length > 1 && (
          <select className="h-7 min-w-0 max-w-[16rem] rounded-md border bg-background px-2 text-xs"
            aria-label={tr("Application for document request", "Belge talebi için başvuru")}
            value={chosen} onChange={event => setApplicationId(event.target.value)} disabled={busy || Boolean(pending)}>
            <option value="">{tr("Choose application", "Başvuru seç")}</option>
            {applications.map(application => <option key={application.id} value={application.id}>{applicationLabel(application)}</option>)}
          </select>
        )}
        {applications.length > 0 && (
          <Button type="button" size="sm" variant="outline" onClick={() => void prepare("documents")}
            disabled={!chosen || busy || Boolean(pending)} className="h-7 gap-1.5 px-2 text-xs">
            {pending === "documents" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
            {tr("Request missing documents", "Eksik belgeleri iste")}
          </Button>
        )}
        {!showSuggestionPanel && dismissSuggestion}
      </div>
      {details.requests?.tooMany && (
        <p className="text-xs text-muted-foreground">{tr("Review document requests in Applications.", "Belge taleplerini Başvurular ekranından inceleyin.")}</p>
      )}
      {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
      {suggestion && showSuggestionPanel && (
        <div className="relative min-h-12 space-y-2 rounded-md border bg-muted/30 py-2 ps-3 pe-12 text-xs" data-testid="inbox-draft-suggestion">
          {dismissSuggestion}
          {!inserted && <p className="max-h-28 overflow-y-auto whitespace-pre-wrap">{suggestion.text}</p>}
          {suggestion.checks.length > 0 && (
            <ul className="space-y-1 text-amber-800 dark:text-amber-200" aria-label={tr("Check before sending", "Göndermeden önce kontrol et")}>
              {suggestion.checks.map((check, index) => <li key={index}>[CHECK: {check}]</li>)}
            </ul>
          )}
          {suggestion.sources.length > 0 && (
            <p className="text-muted-foreground">{tr("Sources", "Kaynaklar")} · {suggestion.sources.join(" · ")}</p>
          )}
          {!inserted && (
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => {
              onDraft(suggestion.text); setInserted(true);
            }}>{tr("Use draft", "Taslağı kullan")}</Button>
          )}
        </div>
      )}
    </div>
  );
}

export function StaffInboxReviewNotice({
  review, onEdit, onUseCorrection, onSend,
}: {
  review: StaffReplyReview;
  onEdit: () => void;
  onUseCorrection: (text: string) => void;
  onSend: () => void;
}) {
  const { lang } = useUiLanguage();
  const tr = (en: string, turkish: string) => translateUi(lang, en, turkish);
  return (
    <div role="status" className="space-y-2 rounded-md border border-amber-300 bg-amber-50/60 px-3 py-2 text-sm dark:bg-amber-950/20">
      {review.unanswered.length > 0 && (
        <>
          <p className="flex items-center gap-1.5 font-medium"><AlertCircle className="h-4 w-4" />{tr("Questions you may have missed", "Yanıtta değinilmemiş olabilecek sorular")}</p>
          <ul className="list-disc space-y-1 ps-5 text-xs">{review.unanswered.map((question, index) => <li key={index}>{question}</li>)}</ul>
        </>
      )}
      {review.correction && (
        <>
          <p className="font-medium">{tr("Suggested wording", "Yazım önerisi")}</p>
          <p className="max-h-28 overflow-y-auto whitespace-pre-wrap text-xs">{review.correction}</p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {review.correction && <Button type="button" size="sm" variant="outline" onClick={() => onUseCorrection(review.correction!)}>{tr("Apply correction", "Düzeltmeyi uygula")}</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={onEdit}>{tr("Edit", "Düzenle")}</Button>
        <Button type="button" size="sm" onClick={onSend}>{tr("Send as written", "Olduğu gibi gönder")}</Button>
      </div>
    </div>
  );
}

export function StaffInboxRecordDetails({ data }: { data: StaffInboxDetails }) {
  const { lang } = useUiLanguage();
  const tr = (en: string, turkish: string) => translateUi(lang, en, turkish);
  if (!data.source && !data.identity) return null;
  const { source, identity } = data;
  const name = identity?.nameDifference;
  const stages = [
    [tr("Lead status", "Lead durumu"), identity?.leadStage],
    [tr("Student status", "Öğrenci durumu"), identity?.studentStage],
  ] as const;
  const items: Array<readonly [string, string | null]> = source ? [
    [tr("Website", "Site"), source.domain],
    [tr("Source page", "Kaynak sayfa"), source.page],
    [tr("Form", "Form"), source.form],
    [tr("Source", "Kaynak"), source.source],
    [tr("First recorded", "İlk kayıt"), new Date(source.firstSeenAt).toLocaleDateString(lang)],
    ...Object.entries(source.utm).map(([key, value]) => ["UTM " + key, value] as const),
  ] : [];
  return (
    <div className="space-y-3 border-t px-3 py-3 text-xs">
      {source && (
        <details>
          <summary className="cursor-pointer font-medium"><Globe className="me-1 inline h-3.5 w-3.5" />{tr("Lead source", "Lead kaynağı")}</summary>
          <dl className="mt-2 grid grid-cols-[auto,minmax(0,1fr)] gap-x-3 gap-y-1">
            {items.map(([label, value]) => value && <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0"><CopyableInboxValue label={label} value={value} /></dd>
            </div>)}
          </dl>
        </details>
      )}
      {identity && (
        <details open={name ? true : undefined}>
          <summary className="cursor-pointer font-medium">{tr("CRM record check", "CRM kayıt kontrolü")}</summary>
          <dl className="mt-2 space-y-1">
            {stages.map(([label, value]) => value && <div key={label}>
              <dt className="inline text-muted-foreground">{label} · </dt>
              <dd className="inline">{value}</dd>
            </div>)}
            {name && <div className="rounded-md border border-amber-300 p-2">
              <dt className="font-medium">{tr("Verify the contact name", "İletişim adını doğrulayın")}</dt>
              <dd>{tr("Inbox", "Gelen kutusu")} · <CopyableInboxValue label={tr("Inbox", "Gelen kutusu")} value={name.inboxName} /></dd>
              <dd>{tr("Student profile", "Öğrenci profili")} · <CopyableInboxValue label={tr("Student profile", "Öğrenci profili")} value={name.profileName} /></dd>
            </div>}
          </dl>
        </details>
      )}
    </div>
  );
}
