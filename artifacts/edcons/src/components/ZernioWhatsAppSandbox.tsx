import { useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, customFetch } from "@workspace/api-client-react";
import { ExternalLink, Loader2, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/use-i18n";

const path = "/api/integrations/zernio/whatsapp-sandbox";
const settingsPath = "/admin/settings?tab=integrations";
type Connection = { configured: false } | {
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
  const [connection, setConnection] = useState<Connection | null>(null);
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
      setConnection(await customFetch<Connection>(path));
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
      const result = await customFetch<Connection>(path, {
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
      const result = await customFetch<Connection>(path + "/" + action, {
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

type SandboxChat = Extract<Connection, { configured: true }> & {
  senderNumber: string;
  conversation: null | {
    replyAllowed: boolean;
    messages: Array<{ id: string; direction: "incoming" | "outgoing"; text: string | null; sentAt: string }>;
  };
};

export function ZernioWhatsAppSandboxChat() {
  const { lang, dir } = useI18n();
  const copy = (en: string, tr: string) => lang === "tr" ? tr : en;
  const stage = typeof window !== "undefined" && window.location.origin === "https://staging.findandstudy.com";
  const { data: capability } = useQuery({
    queryKey: ["/api/integrations/live-mode", "sandbox-chat"],
    queryFn: () => customFetch<{ zernioWhatsAppSandbox?: boolean }>("/api/integrations/live-mode"),
    enabled: stage,
    staleTime: 60_000,
    retry: false,
  });
  const [open, setOpen] = useState(false);
  const [chat, setChat] = useState<{ configured: false } | SandboxChat | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [started, setStarted] = useState(false);
  const request = useRef<{ setupId: string; text: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const chatPath = path + "/chat";

  if (!stage || !capability?.zernioWhatsAppSandbox) return null;

  async function run(action: "refresh" | "start" | "reply") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      if (action !== "refresh" && chat?.configured) {
        const text = draft.trim();
        if (action === "reply" && !text) return;
        const previous = request.current;
        if (action === "reply") {
          request.current = previous?.setupId === chat.setupId && previous.text === text
            ? previous : { setupId: chat.setupId, text, id: crypto.randomUUID() };
        }
        const payload = {
          action, setupId: chat.setupId,
          ...(action === "reply" ? { message: text, requestId: request.current?.id } : {}),
        };
        await customFetch(chatPath, { method: "POST", body: JSON.stringify(payload) });
        if (action === "start") setStarted(true);
        if (action === "reply") setDraft("");
        request.current = null;
        setNotice(copy("Zernio accepted the test message.", "Zernio test mesajını kabul etti."));
      }
      setChat(await customFetch<{ configured: false } | SandboxChat>(chatPath));
    } catch (cause) {
      const code = cause instanceof ApiError ? (cause.data as { error?: string } | null)?.error : undefined;
      if (code === "sandbox_send_unconfirmed" && action === "start") setStarted(true);
      const errors: Record<string, string> = {
        provider_denied: copy("Check the Zernio key’s WhatsApp and inbox permissions.", "Zernio anahtarının WhatsApp ve gelen kutusu izinlerini kontrol et."),
        sandbox_setup_required: copy("The setup changed. Refresh the conversation.", "Bağlantı değişti. Sohbeti yenile."),
        sandbox_session_inactive: copy("Verify the test phone in Integrations.", "Test telefonunu Entegrasyonlar’da doğrula."),
        sandbox_chat_exists: copy("The test conversation already exists. Refresh to open it.", "Test sohbeti zaten var. Açmak için yenile."),
        sandbox_reply_window_closed: copy("Reply on the test phone to reopen the 24-hour window.", "24 saatlik pencereyi yeniden açmak için test telefonundan yanıt ver."),
        sandbox_rate_limited: copy("Wait a minute, then refresh.", "Bir dakika bekleyip yenile."),
        sandbox_send_unconfirmed: copy("Zernio hasn’t confirmed the send. Refresh or check the test phone.", "Zernio gönderimi doğrulamadı. Sohbeti yenile veya test telefonunu kontrol et."),
      };
      setError(errors[code ?? ""] ?? copy("Could not refresh the test conversation.", "Test sohbeti güncellenemedi."));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const title = copy("WhatsApp Sandbox", "WhatsApp Test Sohbeti");
  const active = chat?.configured && chat.status === "active";
  const conversation = active ? chat.conversation : null;

  return (
    <>
      <Button variant="outline" size="sm" className="mb-2 ms-auto flex w-fit gap-2" data-testid="zernio-sandbox-chat"
        onClick={() => { setOpen(true); void run("refresh"); }}>
        <MessageCircle className="h-4 w-4" /> {title}
      </Button>
      <Dialog open={open} onOpenChange={value => {
        if (!value && !busy) {
          setOpen(false);
          setChat(null);
          setNotice("");
        }
      }}>
        <DialogContent dir={dir} className="w-[calc(100%-2rem)] max-w-lg">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {chat?.configured
                ? <>{copy("Sandbox sender", "Sandbox hattı")} <bdi>{chat.senderNumber}</bdi> · {copy("Test phone", "Test telefonu")} <bdi>•••• {chat.phoneEnding}</bdi></>
                : copy("Use the verified Zernio test phone.", "Zernio’da doğrulanmış test telefonunu kullan.")}
            </DialogDescription>
          </DialogHeader>
          {chat && !active && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">{copy("Connect your Zernio sandbox in Integrations to start.", "Başlamak için Zernio test hattını Entegrasyonlar’dan bağla.")}</p>
              <Button variant="outline" asChild><a href={settingsPath}>{copy("Open Integrations", "Entegrasyonları aç")}</a></Button>
            </div>
          )}
          {active && !conversation && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">{copy("Send Zernio’s test template to the verified phone to start the chat.", "Sohbeti başlatmak için doğrulanmış telefona Zernio’nun test şablonunu gönder.")}</p>
              <Button disabled={busy || started} onClick={() => void run("start")}>{copy("Send test template", "Test şablonunu gönder")}</Button>
            </div>
          )}
          {conversation && (
            <>
              <ol aria-label={copy("Test messages", "Test mesajları")} className="max-h-[42dvh] space-y-2 overflow-y-auto rounded-lg border bg-muted/30 p-3">
                {conversation.messages.map(message => (
                  <li key={message.id} className={message.direction === "outgoing" ? "flex justify-end" : "flex justify-start"}>
                    <div className="max-w-[88%] rounded-lg border bg-card px-3 py-2 text-sm">
                      <p className="whitespace-pre-wrap break-words">{message.text ?? copy("No text", "Metin yok")}</p>
                      <time dateTime={message.sentAt} className="text-xs text-muted-foreground">{new Date(message.sentAt).toLocaleString(lang)}</time>
                    </div>
                  </li>
                ))}
              </ol>
              {conversation.replyAllowed ? (
                <form className="space-y-2" onSubmit={event => { event.preventDefault(); void run("reply"); }}>
                  <Label htmlFor="sandbox-chat-reply">{copy("Test reply", "Test yanıtı")}</Label>
                  <Textarea id="sandbox-chat-reply" rows={2} value={draft} maxLength={4096} disabled={busy}
                    onChange={event => setDraft(event.currentTarget.value)} />
                  <Button disabled={busy || !draft.trim()} type="submit">{copy("Send reply", "Yanıt gönder")}</Button>
                </form>
              ) : (
                <p className="text-sm text-muted-foreground">{copy("Reply on the test phone and refresh to open the 24-hour reply window.", "24 saatlik yanıt penceresini açmak için test telefonundan yanıt verip sohbeti yenile.")}</p>
              )}
            </>
          )}
          {notice && <p role="status" className="text-sm text-primary">{notice}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end">
            <Button variant="outline" disabled={busy} onClick={() => void run("refresh")}>
              {busy && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
              {copy("Refresh", "Yenile")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
