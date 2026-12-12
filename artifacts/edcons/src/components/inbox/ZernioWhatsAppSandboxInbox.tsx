import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, customFetch } from "@workspace/api-client-react";
import { ArrowLeft, Loader2, MessageCircle, RefreshCw, Send } from "lucide-react";
import { zernioSandboxPath, type ZernioSandboxConnection } from "@/components/ZernioWhatsAppSandbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/use-i18n";
import { cn } from "@/lib/utils";

type SandboxChat = Extract<ZernioSandboxConnection, { configured: true }> & {
  senderNumber: string;
  inbox: { id: number; revision: string } | null;
  conversation: { replyAllowed: boolean } | null;
};
type SandboxChatSnapshot = { configured: false } | SandboxChat;

const chatPath = zernioSandboxPath + "/chat";

export function useZernioWhatsAppSandboxInbox(userId: number | undefined) {
  const { lang } = useI18n();
  const copy = (en: string, tr: string) => lang === "tr" ? tr : en;
  const canCheck = userId !== undefined && typeof window !== "undefined"
    && window.location.origin === "https://staging.findandstudy.com";
  const { data: capability } = useQuery({
    queryKey: ["/api/integrations/live-mode", "sandbox-chat", userId],
    queryFn: ({ signal }) => customFetch<{ zernioWhatsAppSandbox?: boolean }>("/api/integrations/live-mode", { signal }),
    enabled: canCheck,
    staleTime: 60_000,
    retry: false,
  });
  const available = canCheck && capability?.zernioWhatsAppSandbox === true;
  const chatQuery = useQuery({
    queryKey: [chatPath, userId],
    queryFn: ({ signal }) => customFetch<SandboxChatSnapshot>(chatPath + "/sync", { signal, method: "POST" }),
    enabled: available,
    staleTime: 20_000,
    gcTime: 0,
    retry: false,
    refetchInterval: query => query.state.data?.configured === false ? false : 30_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [notice, setNotice] = useState("");
  const [startedSetup, setStartedSetup] = useState<string>();
  const inFlight = useRef(false);
  const request = useRef<{ setupId: string; text: string; id: string } | null>(null);

  const chat = available ? chatQuery.data : undefined;
  const active = chat?.configured && chat.status === "active";
  const conversation = active ? chat.conversation : null;
  const title = copy("WhatsApp Sandbox", "WhatsApp Test Sohbeti");
  const busy = sending || chatQuery.isFetching;
  const readError = chatQuery.isError
    ? copy("The test conversation could not be refreshed.", "Test sohbeti yenilenemedi.") : "";

  async function send(action: "start" | "reply", draft = "") {
    if (inFlight.current || !chat?.configured || !active || chatQuery.isError) return false;
    const text = draft.trim();
    if (action === "reply" && (!text || !conversation?.replyAllowed)) return false;
    if (action === "start" && (conversation || startedSetup === chat.setupId)) return false;
    inFlight.current = true;
    setSending(true);
    setSendError("");
    setNotice("");
    try {
      const previous = request.current;
      if (action === "reply") {
        request.current = previous?.setupId === chat.setupId && previous.text === text
          ? previous : { setupId: chat.setupId, text, id: crypto.randomUUID() };
      }
      await customFetch(chatPath, { method: "POST", body: JSON.stringify({
        action, setupId: chat.setupId,
        ...(action === "reply" ? { message: text, requestId: request.current?.id } : {}),
      }) });
      if (action === "start") setStartedSetup(chat.setupId);
      request.current = null;
      setNotice(copy("Zernio accepted the test message.", "Zernio test mesajını kabul etti."));
      await chatQuery.refetch();
      return true;
    } catch (cause) {
      const code = cause instanceof ApiError ? (cause.data as { error?: string } | null)?.error : undefined;
      if (code === "sandbox_send_unconfirmed" && action === "start") setStartedSetup(chat.setupId);
      const errors: Record<string, string> = {
        provider_denied: copy("Check the Zernio key’s WhatsApp and inbox permissions.", "Zernio anahtarının WhatsApp ve gelen kutusu izinlerini kontrol et."),
        sandbox_setup_required: copy("The setup changed. Refresh the conversation.", "Bağlantı değişti. Sohbeti yenile."),
        sandbox_session_inactive: copy("Verify the test phone in Integrations.", "Test telefonunu Entegrasyonlar’da doğrula."),
        sandbox_chat_exists: copy("The test conversation already exists. Refresh to open it.", "Test sohbeti zaten var. Açmak için yenile."),
        sandbox_reply_window_closed: copy("Reply on the test phone to reopen the 24-hour window.", "24 saatlik pencereyi yeniden açmak için test telefonundan yanıt ver."),
        sandbox_rate_limited: copy("Wait a minute, then refresh.", "Bir dakika bekleyip yenile."),
        sandbox_send_unconfirmed: copy("Zernio hasn’t confirmed the send. Refresh or check the test phone.", "Zernio gönderimi doğrulamadı. Sohbeti yenile veya test telefonunu kontrol et."),
      };
      setSendError(errors[code ?? ""] ?? copy("The test message could not be sent.", "Test mesajı gönderilemedi."));
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return {
    title, available, chat, active, conversation, inbox: chat?.configured ? chat.inbox : null, copy, busy, notice,
    error: sendError || readError,
    canStart: !!active && !conversation && !chatQuery.isError && startedSetup !== chat.setupId,
    canReply: !!conversation?.replyAllowed && !chatQuery.isError,
    refresh: () => { setSendError(""); void chatQuery.refetch({ cancelRefetch: false }); },
    send,
  };
}

type SandboxInbox = ReturnType<typeof useZernioWhatsAppSandboxInbox>;

export function ZernioSandboxInboxRow({ sandbox, selected, onOpen }: {
  sandbox: SandboxInbox;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <button type="button" onClick={onOpen} aria-pressed={selected}
      data-testid="inbox-sandbox-start-row"
      className={cn("flex w-full items-center gap-3 border-b px-4 py-3 text-start",
        selected ? "border-primary/20 bg-primary/5" : "hover:bg-secondary/50")}>
      <MessageCircle aria-hidden="true" className="h-4 w-4 text-green-600" />
      <span className="flex-1 text-sm font-medium">{sandbox.title}</span>
      <Badge variant="outline">{sandbox.copy("Test", "Test")}</Badge>
    </button>
  );
}

export function ZernioSandboxInboxStarter({ sandbox, onBack }: { sandbox: SandboxInbox; onBack: () => void }) {
  const { t, dir } = useI18n();
  const { copy } = sandbox;
  return (
    <section dir={dir} aria-label={sandbox.title} className="flex h-full min-h-0 w-full flex-col">
      <header className="flex items-center gap-2 border-b p-3">
        <Button type="button" variant="ghost" size="icon" aria-label={copy("Back to conversations", "Sohbetlere dön")} onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="h-4 w-4 rtl:rotate-180" />
        </Button>
        <h2 className="flex-1 text-sm font-semibold">{sandbox.title}</h2>
        <Button type="button" size="icon" variant="ghost" disabled={sandbox.busy}
          aria-label={t("common.retry")} onClick={sandbox.refresh}>
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
        </Button>
      </header>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-sm">
        {sandbox.error && <p role="alert" className="text-destructive">{sandbox.error}</p>}
        {sandbox.notice && <p role="status">{sandbox.notice}</p>}
        {sandbox.canStart ? (
          <Button disabled={sandbox.busy} onClick={() => void sandbox.send("start")}>
            {copy("Send test template", "Test şablonunu gönder")}
          </Button>
        ) : !sandbox.active && !sandbox.busy ? (
          <Button variant="outline" asChild>
            <a href="/admin/settings?tab=integrations">{copy("Open Integrations", "Entegrasyonları aç")}</a>
          </Button>
        ) : sandbox.busy ? <Loader2 aria-label={t("common.loading")} className="h-5 w-5 animate-spin" /> : null}
      </div>
    </section>
  );
}

export function ZernioSandboxReply({ sandbox, conversationId, blocked }: {
  sandbox: SandboxInbox;
  conversationId: number;
  blocked: boolean;
}) {
  const { copy } = sandbox;
  const [draft, setDraft] = useState("");
  const active = sandbox.inbox?.id === conversationId;
  const canReply = active && !blocked && sandbox.canReply;
  return (
    <div className="space-y-2 p-3" data-testid="inbox-sandbox-reply">
      {active && sandbox.notice && <p role="status" className="text-xs text-primary">{sandbox.notice}</p>}
      {sandbox.error && <p role="alert" className="text-xs text-destructive">{sandbox.error}</p>}
      {canReply ? (
        <form className="flex items-end gap-2" onSubmit={async event => {
          event.preventDefault();
          if (await sandbox.send("reply", draft)) setDraft("");
        }}>
          <Label htmlFor="inbox-sandbox-reply" className="sr-only">{copy("Test reply", "Test yanıtı")}</Label>
          <Textarea id="inbox-sandbox-reply" rows={2} value={draft} maxLength={4096}
            className="min-h-10 flex-1 resize-none" placeholder={copy("Write a reply", "Yanıt yaz")}
            onChange={event => setDraft(event.currentTarget.value)} />
          <Button disabled={sandbox.busy || !draft.trim()} type="submit" className="shrink-0 gap-1.5">
            <Send aria-hidden="true" className="h-3.5 w-3.5" /> {copy("Send reply", "Yanıt gönder")}
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">
          {active && !blocked
            ? copy("Reply on the test phone to open the 24-hour reply window.", "24 saatlik yanıt penceresini açmak için test telefonundan yanıt ver.")
            : copy("Verify the test phone in Integrations.", "Test telefonunu Entegrasyonlar’da doğrula.")}
        </p>
      )}
    </div>
  );
}
