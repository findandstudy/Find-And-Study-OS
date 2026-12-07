import { useEffect, useState } from "react";
import { AlertTriangle, CalendarClock, Globe, Loader2 } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";

export type InboxUrgency = { messageId: number; category: "payment" | "visa_deadline" | "complaint" | "cancellation"; priority: 1 | 2 };
export type InboxSourceBadge = { domain: string; form: string | null; branded: boolean };

export function staffUrgencyLabel(lang: Parameters<typeof translateUi>[0], urgency: InboxUrgency) {
  const categories = {
    payment: ["Payment", "Ödeme"], visa_deadline: ["Visa or deadline", "Vize veya son tarih"],
    complaint: ["Complaint", "Şikâyet"], cancellation: ["Cancellation", "İptal"],
  } as const;
  const [en, tr] = categories[urgency.category];
  return `${translateUi(lang, urgency.priority === 2 ? "Urgent" : "Attention", urgency.priority === 2 ? "Acil" : "Dikkat")} · ${translateUi(lang, en, tr)}`;
}

export function StaffInboxSourceIcon({ source }: { source: InboxSourceBadge }) {
  const label = source.form ? `${source.domain} · ${source.form}` : source.domain;
  return (
    <span role="img" aria-label={label} title={label} data-testid="inbox-source-site-icon"
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border bg-background text-muted-foreground">
      {source.branded ? <img src="/favicon.svg" alt="" className="h-3.5 w-3.5" /> : <Globe aria-hidden="true" className="h-3.5 w-3.5" />}
    </span>
  );
}

export function StaffInboxUrgencyNotice({ conversationId, urgency, onDismissed }: {
  conversationId: number; urgency: InboxUrgency; onDismissed: () => void;
}) {
  const { lang } = useUiLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function dismiss() {
    setBusy(true);
    setError(false);
    try {
      await customFetch(`/api/inbox/conversations/${conversationId}/staff-urgency/dismiss`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId: urgency.messageId }),
      });
      onDismissed();
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div className="space-y-1 border-b bg-muted/30 px-3 py-2" data-testid="staff-inbox-urgency-detail">
    <div className="flex items-center gap-2 text-xs font-medium">
      <AlertTriangle aria-hidden="true" className={`h-3.5 w-3.5 ${urgency.priority === 2 ? "text-destructive" : "text-orange-600"}`} />
      {staffUrgencyLabel(lang, urgency)}
    </div>
    <Button type="button" size="sm" variant="ghost" className="h-7 px-1 text-xs" onClick={() => void dismiss()} disabled={busy}>
      {translateUi(lang, "Dismiss urgency marker", "Aciliyet işaretini kaldır")}
    </Button>
    {error && <p role="alert" className="text-xs text-destructive">{translateUi(lang, "The marker changed. Refresh and try again.", "İşaret değişti. Yenileyip tekrar deneyin.")}</p>}
  </div>;
}

type Totals = { waiting: number; urgent: number; documents: number; tasks: number };
type Digest = {
  timezone: string; day: string; shiftEndMinutes: number | null; totals: Totals;
  people: Array<Totals & { staffId: number; label: string; oldestMinutes: number | null; oldestConversationId: number | null; stillWorking: boolean }>;
  lastRun: { local_day: string; status: string } | null;
};

export function StaffInboxDigestControl() {
  const { lang } = useUiLanguage();
  const tr = (en: string, turkish: string) => translateUi(lang, en, turkish);
  const [open, setOpen] = useState(false);
  const [digest, setDigest] = useState<Digest | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!open) return;
    setDigest(null);
    setError(false);
    const controller = new AbortController();
    void customFetch<Digest>("/api/inbox/staff-digest", { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setDigest(data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [open]);
  const label = tr("End-of-shift summary", "Mesai sonu özeti");
  const items = [
    ["waiting", tr("Waiting 12+ hours", "12 saati geçenler")],
    ["documents", tr("Missing documents", "Eksik belgeler")],
    ["tasks", tr("Due follow-ups", "Bekleyen takip görevleri")],
    ["urgent", tr("Marked conversations", "İşaretli konuşmalar")],
  ] as const;
  const shiftMinute = digest?.shiftEndMinutes ?? null;
  const clock = shiftMinute === null ? null
    : `${String(Math.floor(shiftMinute % 1440 / 60)).padStart(2, "0")}:${String(shiftMinute % 60).padStart(2, "0")}`;
  const statusLabels: Record<string, string> = {
    simulated: tr("Test recorded", "Test kaydedildi"),
    queued: tr("Queued", "Kuyrukta"), sent: tr("Sent", "Gönderildi"),
    claimed: tr("Processing", "Hazırlanıyor"), unavailable: tr("Delivery unavailable", "Gönderim kullanılamıyor"),
  };
  return <>
    <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" title={label} aria-label={label} onClick={() => setOpen(true)}>
      <CalendarClock aria-hidden="true" className="h-4 w-4" />
    </Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>{label}</DialogTitle><DialogDescription>{tr("A preview of your current Inbox and follow-ups.", "Inbox ve takip görevlerinizin güncel özeti.")}</DialogDescription></DialogHeader>
      {error ? <p role="alert">{tr("The summary could not be loaded.", "Özet yüklenemedi.")}</p> : !digest
        ? <Loader2 aria-label={tr("Loading", "Yükleniyor")} className="h-5 w-5 animate-spin" />
        : <>
          <p className="text-xs text-muted-foreground">{clock ? `${clock} · ${digest.timezone}` : tr("Working hours are missing from the staff card.", "Personel kartında çalışma saati girilmemiş.")}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {items.map(([key, title]) => <div key={key} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{title}</p><p className="text-xl font-semibold tabular-nums">{digest.totals[key]}</p></div>)}
          </div>
          <div className="divide-y rounded-md border">
            {digest.people.map(person => <div key={person.staffId} className="space-y-1 p-3 text-sm">
              <p className="font-medium">{person.label || `#${person.staffId}`} {person.stillWorking && <span className="text-xs text-muted-foreground">· {tr("Current snapshot", "Anlık durum")}</span>}</p>
              <p className="text-xs text-muted-foreground">{items.map(([key, title]) => `${title} ${person[key]}`).join(" · ")}</p>
              {person.oldestConversationId && person.oldestMinutes !== null && <a href={`/staff/messages?conversation=${person.oldestConversationId}`}
                className="text-xs text-primary underline underline-offset-2">{tr("Longest wait", "En uzun bekleyen")} · {Math.floor(person.oldestMinutes / 60)} {tr("h", "sa")} {person.oldestMinutes % 60} {tr("min", "dk")}</a>}
            </div>)}
          </div>
          {digest.lastRun && <p className="text-xs text-muted-foreground">{digest.lastRun.local_day} · {statusLabels[digest.lastRun.status]}</p>}
        </>}
    </DialogContent></Dialog>
  </>;
}
