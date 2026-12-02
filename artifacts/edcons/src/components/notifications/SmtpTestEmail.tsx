import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { useUiLanguage } from "@/lib/ui-localization";
import { smtpDiagnosticCode } from "@/lib/smtpDiagnostics";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const copy = {
  en: { action: "Send test email", title: "SMTP test email", recipient: "Test recipient", from: "Saved sender", note: "You choose the recipient. This sends one fixed test message using the latest saved settings. Save your changes first. It does not activate this sender or start automatic emails.", domains: "Allowed test recipient domains", send: "Send test email", sending: "Sending…", accepted: "The SMTP server accepted this test email. Check the recipient inbox and spam folder; inbox delivery is not yet confirmed.", rejected: "The test email was rejected or could not be submitted.", unknown: "Delivery outcome is uncertain. Do not retry blindly: first check the recipient inbox and spam folder using the test ID.", failed: "The test could not run. Refresh the saved sender and check the recipient and test policy.", disabled: "Test email sending is disabled in this environment.", refresh: "Refresh saved settings", close: "Close", testId: "Test ID" },
  tr: { action: "Test e-postası gönder", title: "SMTP test e-postası", recipient: "Test alıcısı", from: "Kayıtlı gönderici", note: "Alıcıyı siz belirlersiniz. Son kaydedilen ayarlarla tek bir sabit test mesajı gönderilir. Önce değişikliklerinizi kaydedin. Gönderici etkinleşmez ve otomatik e-postalar başlamaz.", domains: "İzin verilen test alıcısı alan adları", send: "Test e-postası gönder", sending: "Gönderiliyor…", accepted: "SMTP sunucusu test e-postasını kabul etti. Alıcının gelen kutusunu ve spam klasörünü kontrol edin; gelen kutusuna teslimat henüz doğrulanmadı.", rejected: "Test e-postası reddedildi veya sunucuya iletilemedi.", unknown: "Gönderim sonucu belirsiz. Tekrar göndermeden önce test kimliğiyle alıcının gelen kutusunu ve spam klasörünü kontrol edin.", failed: "Test çalıştırılamadı. Kayıtlı göndericiyi yenileyin; alıcıyı ve test iznini kontrol edin.", disabled: "Bu ortamda test e-postası gönderimi kapalı.", refresh: "Kayıtlı ayarları yenile", close: "Kapat", testId: "Test kimliği" },
};
type Context = { allowed: boolean; allowedDomains: string[]; token: string; fromEmail: string; fromName: string };
type Outcome = { status: "accepted" | "rejected" | "unknown"; recipient: string; testId: string; code?: string };
export function SmtpTestEmail({ senderAccountId }: { senderAccountId?: number }) {
  const { user } = useAuth(), { lang } = useUiLanguage();
  const c = lang === "tr" ? copy.tr : copy.en;
  const [open, setOpen] = useState(false), [recipient, setRecipient] = useState(user?.email ?? "");
  const [busy, setBusy] = useState(false), [result, setResult] = useState<Outcome | null>(null), [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const context = useQuery({ queryKey: ["smtp-test-context", senderAccountId, open], enabled: open, retry: false, staleTime: 0, gcTime: 0,
    queryFn: ({ signal }) => customFetch<Context>(`/api/notification-email/smtp-test${senderAccountId ? `?senderAccountId=${senderAccountId}` : ""}`, { signal, cache: "no-store" }) });
  async function send(event: React.FormEvent) {
    event.preventDefault(); if (inFlight.current || !context.data?.allowed || context.isFetching) return;
    inFlight.current = true; setBusy(true); setResult(null); setError(null);
    const target = recipient.trim();
    try {
      const value = await customFetch<Outcome>("/api/notification-email/smtp-test", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senderAccountId, recipient: target, expectedToken: context.data.token, requestId: crypto.randomUUID() }) });
      if (!["accepted", "rejected", "unknown"].includes(value.status) || value.recipient !== target) throw new Error("INVALID_TEST_RECEIPT");
      setResult(value);
    } catch (cause) { setError(smtpDiagnosticCode(cause)); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <><Button size="sm" variant="outline" onClick={() => { setError(null); setResult(null); setOpen(true); }}>{c.action}</Button>
    <Dialog open={open} onOpenChange={value => { if (!inFlight.current) setOpen(value); }}><DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle>{c.title}</DialogTitle></DialogHeader>
      <form onSubmit={send} className="space-y-4">
        <p className="text-sm text-muted-foreground">{c.note}</p>
        {context.data && <div className="rounded-lg border p-3 text-sm space-y-1"><p>{c.from}: <strong dir="ltr">{context.data.fromEmail}</strong></p><p>{c.domains}: {context.data.allowedDomains.join(", ")}</p></div>}
        <label className="block text-sm space-y-2"><span>{c.recipient}</span><Input type="email" required maxLength={254} value={recipient} onChange={e => setRecipient(e.target.value)} disabled={busy} dir="ltr" autoComplete="email" /></label>
        {context.data?.allowed === false && <p role="status" className="text-sm">{c.disabled}</p>}
        {(error || context.isError) && <p role="alert" className="text-sm text-destructive">{c.failed} {error && <span>({error})</span>}</p>}
        {result && <div role="status" className="rounded-lg border p-3 text-sm space-y-2"><p>{c[result.status]}</p><p dir="ltr">{result.recipient}</p><p>{c.testId}: <span dir="ltr">{result.testId}</span></p>{result.code && <p>{smtpDiagnosticCode({ data: { error: result.code } })}</p>}</div>}
        <div className="flex flex-wrap gap-2 justify-end"><Button type="button" variant="outline" disabled={busy} onClick={() => { setResult(null); setError(null); void context.refetch(); }}>{c.refresh}</Button><Button type="submit" disabled={busy || context.isFetching || !context.data?.allowed || result?.status === "unknown"}>{busy ? c.sending : c.send}</Button></div>
      </form>
    </DialogContent></Dialog></>;
}
