import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, customFetch } from "@workspace/api-client-react";
import { ExternalLink, Loader2, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/use-i18n";

export const zernioSandboxPath = "/api/integrations/zernio/whatsapp-sandbox";
const settingsPath = "/admin/settings?tab=integrations";
export type ZernioSandboxConnection = { configured: false } | {
  configured: true;
  setupId: string;
  phoneEnding: string;
  status: "unchecked" | "ready" | "pending" | "active" | "other_phone";
  expiresAt?: string;
};

export function ZernioWhatsAppSandbox() {
  const { lang, dir } = useI18n();
  const tr = lang === "tr";
  const copy = (en: string, turkish: string) => tr ? turkish : en;
  const [open, setOpen] = useState(false);
  const [connection, setConnection] = useState<ZernioSandboxConnection | null>(null);
  const [editing, setEditing] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = copy("WhatsApp Sandbox", "WhatsApp Test Hattı");
  const normalizedPhone = phone.trim().replace(/[\s()-]/g, "");

  function errorMessage(cause: unknown) {
    const code = cause instanceof ApiError ? (cause.data as { error?: string } | null)?.error : undefined;
    switch (code) {
      case "provider_denied":
        return copy("Zernio rejected this API key or its WhatsApp permissions.", "Zernio bu API anahtarını veya WhatsApp izinlerini reddetti.");
      case "sandbox_activation_unknown":
        return copy("Zernio did not confirm delivery. Check the status before trying again.", "Zernio gönderimi doğrulamadı. Tekrar denemeden önce durumu kontrol et.");
      case "sandbox_activation_rejected":
        return copy("Zernio could not send the verification message. Check that the test number uses WhatsApp.", "Zernio doğrulama mesajını gönderemedi. Test numarasının WhatsApp’a kayıtlı olduğunu kontrol et.");
      case "sandbox_other_phone":
        return copy("This Zernio account already has another test phone. Choose the same phone or manage the session in Zernio.", "Bu Zernio hesabında başka bir test telefonu var. Aynı telefonu seç veya oturumu Zernio’da yönet.");
      case "sandbox_phone_invalid":
      case "sandbox_credentials_invalid":
        return copy("Enter a Zernio key and your own test number with its country code.", "Zernio anahtarını ve ülke koduyla birlikte sana ait test numarasını gir.");
      case "sandbox_rate_limited":
        return copy("Wait one minute before trying again.", "Tekrar denemeden önce bir dakika bekle.");
      case "sandbox_setup_required":
        return copy("The setup has changed. Check the current connection.", "Bağlantı ayarları değişti. Güncel bağlantıyı kontrol et.");
      case "sandbox_unavailable":
        return copy("A Zernio sandbox is unavailable for this connection.", "Bu bağlantıda Zernio test hattı kullanılamıyor.");
      default:
        return copy("The sandbox request could not be completed. Try again.", "Test hattı isteği tamamlanamadı. Tekrar dene.");
    }
  }

  async function refresh() {
    setConnection(null);
    setBusy(true);
    setError("");
    try {
      setConnection(await customFetch<ZernioSandboxConnection>(zernioSandboxPath));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await customFetch<ZernioSandboxConnection>(zernioSandboxPath, {
        method: "PUT", body: JSON.stringify({ apiKey: apiKey.trim(), phone: normalizedPhone }),
      });
      setConnection(result);
      setApiKey("");
      setPhone("");
      setEditing(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function verify(action: "check" | "activate") {
    if (!connection?.configured) return;
    setBusy(true);
    setError("");
    try {
      const result = await customFetch<ZernioSandboxConnection>(zernioSandboxPath + "/" + action, {
        method: "POST",
        body: JSON.stringify(action === "activate" ? { setupId: connection.setupId } : {}),
      });
      setConnection(result);
    } catch (cause) {
      setConnection({ ...connection, status: "unchecked", expiresAt: undefined });
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setOpen(false);
    setApiKey("");
    setPhone("");
    setEditing(false);
  }

  const statusCopy = {
    unchecked: copy("Connection saved. Check its current status with Zernio.", "Bağlantı kayıtlı. Güncel durumu Zernio’dan kontrol et."),
    ready: copy("API verified. Send a verification message to connect your test phone.", "API doğrulandı. Test telefonunu bağlamak için doğrulama mesajı gönder."),
    pending: copy("Reply to the Zernio message on your test phone, then check the status.", "Test telefonunda Zernio mesajına yanıt ver, ardından durumu kontrol et."),
    active: copy("WhatsApp test phone verified.", "WhatsApp test telefonu doğrulandı."),
    other_phone: copy("Zernio has another test phone linked to this account.", "Bu Zernio hesabına başka bir test telefonu bağlı."),
  };

  return (
    <>
      <Button size="sm" variant="outline" className="h-7 gap-1 rounded-lg text-xs"
        data-testid="zernio-whatsapp-sandbox" onClick={() => { setOpen(true); void refresh(); }}>
        <MessageCircle className="h-3 w-3" /> {title}
      </Button>
      <Dialog open={open} onOpenChange={value => { if (!value && !busy) close(); }}>
        <DialogContent dir={dir} className="w-[calc(100%-2rem)] max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {copy("Connect a dedicated Zernio key and one WhatsApp number you control.",
                "Ayrı bir Zernio anahtarı ve sana ait bir WhatsApp numarası bağla.")}
            </DialogDescription>
          </DialogHeader>
          {connection === null && (busy
            ? <Loader2 aria-label={copy("Loading", "Yükleniyor")} className="h-4 w-4 animate-spin" />
            : <Button variant="outline" onClick={refresh}>{copy("Retry", "Tekrar dene")}</Button>)}
          {connection && (!connection.configured || editing) && (
            <form className="space-y-4" onSubmit={save}>
              <div className="space-y-1.5">
                <Label htmlFor="zernio-sandbox-key">{copy("Zernio test API key", "Zernio test API anahtarı")}</Label>
                <Input id="zernio-sandbox-key" type="password" autoComplete="off" dir="ltr" maxLength={256}
                  value={apiKey} onChange={event => setApiKey(event.target.value)} required disabled={busy} />
                <a href="https://zernio.com/dashboard/api-keys" target="_blank" rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-primary underline underline-offset-2">
                  {copy("Open Zernio API keys", "Zernio API anahtarlarını aç")} <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="zernio-sandbox-phone">{copy("Your WhatsApp test number", "WhatsApp test numaran")}</Label>
                <Input id="zernio-sandbox-phone" type="tel" autoComplete="off" dir="ltr" maxLength={30}
                  value={phone} onChange={event => setPhone(event.target.value)} required disabled={busy}
                  placeholder={copy("+ Country code and number", "+ Ülke kodu ve numara")} />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {editing && <Button type="button" variant="outline" disabled={busy}
                  onClick={() => { setEditing(false); setApiKey(""); setPhone(""); setError(""); }}>
                  {copy("Cancel", "Vazgeç")}
                </Button>}
                <Button type="submit" disabled={busy || !apiKey.trim() || !/^\+[1-9]\d{6,14}$/.test(normalizedPhone)}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {copy("Verify and save API key", "API anahtarını doğrula ve kaydet")}
                </Button>
              </div>
            </form>
          )}
          {connection?.configured && !editing && (
            <div className="space-y-4">
              <div className="space-y-1 rounded-lg border px-3 py-2 text-sm" role="status">
                <p className="font-medium">{copy("Test number ending in", "Test numarasının sonu")} <bdi>{connection.phoneEnding}</bdi></p>
                <p className={connection.status === "active" ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>
                  {statusCopy[connection.status]}
                </p>
                {connection.expiresAt && <p className="text-xs text-muted-foreground">
                  {copy("Expires", "Bitiş")} {new Date(connection.expiresAt).toLocaleString(lang)}
                </p>}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={() => { setEditing(true); setError(""); }}>
                  {copy("Change setup", "Bağlantıyı değiştir")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => verify("check")}>
                  {copy("Check status", "Durumu kontrol et")}
                </Button>
                {connection.status === "ready" && (
                  <Button disabled={busy} onClick={() => verify("activate")}>
                    {copy("Send verification message", "Doğrulama mesajı gönder")}
                  </Button>
                )}
                {connection.status === "active" && (
                  <Button asChild><a href="/staff/messages">{copy("Open Inbox", "Sohbetleri aç")}</a></Button>
                )}
              </div>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}
