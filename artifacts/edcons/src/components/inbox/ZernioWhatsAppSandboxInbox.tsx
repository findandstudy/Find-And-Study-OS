import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, customFetch } from "@workspace/api-client-react";
import { ArrowLeft, Files, Loader2, MessageCircle, RefreshCw, Send } from "lucide-react";
import { zernioSandboxPath, type ZernioSandboxConnection } from "@/components/ZernioWhatsAppSandbox";
import { useDocumentPreview } from "@/components/DocumentPreviewDialog";
import { getPreviewKind } from "@/components/documentPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { SandboxAddDocumentDialog, SandboxDocumentCard, type SandboxAttachment } from "./ZernioSandboxDocuments";

type SandboxChat = Extract<ZernioSandboxConnection, { configured: true }> & {
  senderNumber: string;
  conversation: null | {
    replyAllowed: boolean;
    messages: Array<{
      id: string;
      direction: "incoming" | "outgoing";
      text: string | null;
      sentAt: string;
      attachments?: SandboxAttachment[];
    }>;
  };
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
    queryFn: ({ signal }) => customFetch<SandboxChatSnapshot>(chatPath, { signal }),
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
  const lastMessage = conversation?.messages.at(-1);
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
    title, available, chat, active, conversation, lastMessage, copy, busy, notice,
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
  const { t } = useI18n();
  const preview = sandbox.lastMessage?.text?.trim() || (sandbox.lastMessage?.attachments?.length ? t("inbox.studentTab.chatAttachments") : null)
    || (sandbox.chat?.configured
    ? sandbox.copy("Test phone", "Test telefonu") + " · •••• " + sandbox.chat.phoneEnding
    : sandbox.copy("Verified test phone", "Doğrulanmış test telefonu"));
  return (
    <button type="button" onClick={onOpen} aria-pressed={selected}
      data-testid="inbox-sandbox-conversation"
      className={cn("flex w-full min-w-0 items-center gap-3 border-b border-s-4 px-4 py-3 text-start transition-colors",
        selected ? "border-b-primary/20 border-s-primary bg-primary/5" : "border-b-border/30 border-s-transparent hover:bg-secondary/50")}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-green-500/10 text-green-600">
        <MessageCircle aria-hidden="true" className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{sandbox.title}</span>
          <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[9px]">Test</Badge>
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground" data-testid="inbox-sandbox-preview">{preview}</span>
      </span>
    </button>
  );
}

export function ZernioSandboxInboxThread({ sandbox, onBack }: { sandbox: SandboxInbox; onBack: () => void }) {
  const { lang, dir, t } = useI18n();
  const { toast } = useToast();
  const preview = useDocumentPreview();
  const { chat, active, conversation, copy, title } = sandbox;
  const [draft, setDraft] = useState("");
  const [documentsOpen, setDocumentsOpen] = useState(false);
  const [saveTarget, setSaveTarget] = useState<SandboxAttachment | null>(null);
  const [reading, setReading] = useState(false);
  const readRequest = useRef<AbortController | null>(null);
  const previewObjectUrl = useRef<string | null>(null);
  const history = useRef<HTMLOListElement>(null);
  const nearBottom = useRef(true);
  const setupId = chat?.configured ? chat.setupId : undefined;
  const closePreview = preview.closePreview;
  useEffect(() => {
    setDraft("");
    setDocumentsOpen(false);
    setSaveTarget(null);
    setReading(false);
    closePreview();
    return () => {
      readRequest.current?.abort();
      readRequest.current = null;
      if (previewObjectUrl.current) {
        URL.revokeObjectURL(previewObjectUrl.current);
        previewObjectUrl.current = null;
      }
    };
  }, [setupId, closePreview]);
  useEffect(() => {
    if (nearBottom.current && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [sandbox.lastMessage?.id]);

  const attachments = (conversation?.messages ?? []).flatMap(message => message.attachments ?? []);
  const attachmentPath = (attachment: SandboxAttachment) => chatPath + "/attachments/" + attachment.id;

  async function readAttachment(attachment: SandboxAttachment, openPreview: boolean) {
    if (readRequest.current) return;
    const request = new AbortController();
    readRequest.current = request;
    setReading(true);
    try {
      const file = await customFetch<Blob>(attachmentPath(attachment), { responseType: "blob", signal: request.signal });
      if (request.signal.aborted) return;
      const kind = getPreviewKind(file.type);
      const name = attachment.name || t("inbox.attachment.document");
      if (openPreview && kind !== "other") {
        const pdfData = kind === "pdf" ? await file.arrayBuffer() : undefined;
        if (request.signal.aborted) return;
        if (previewObjectUrl.current) URL.revokeObjectURL(previewObjectUrl.current);
        const href = URL.createObjectURL(file);
        previewObjectUrl.current = href;
        preview.openPreview({ href, name, kind, revokeOnClose: true, canvasPdf: !!pdfData, pdfData });
      } else {
        const href = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = href;
        link.download = name;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(href), 1_000);
      }
    } catch {
      if (!request.signal.aborted) toast({ title: t("common.error"), variant: "destructive" });
    } finally {
      if (readRequest.current === request) readRequest.current = null;
      if (!request.signal.aborted) setReading(false);
    }
  }

  const documentCard = (attachment: SandboxAttachment) =>
    <SandboxDocumentCard key={attachment.id} attachment={attachment} busy={reading} onRead={readAttachment} onAdd={item => {
      setDocumentsOpen(false);
      setSaveTarget(item);
    }} />;
  const attachmentList = attachments.length ? (
    <div className="space-y-2">{attachments.map(documentCard)}</div>
  ) : <p className="text-sm text-muted-foreground">{t("inbox.studentTab.noAttachments")}</p>;

  return (
    <section dir={dir} aria-label={title} data-testid="inbox-sandbox-thread" className="flex h-full min-h-0 w-full flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-background/95 px-3 py-2.5 sm:px-4">
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 min-[1180px]:hidden"
          aria-label={copy("Back to conversations", "Sohbetlere dön")} onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="h-4 w-4 rtl:rotate-180" />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{title}</h2>
          {chat?.configured && <p className="text-xs text-muted-foreground">
            <bdi>{chat.senderNumber}</bdi> · {copy("Test phone", "Test telefonu")} <bdi>•••• {chat.phoneEnding}</bdi>
          </p>}
        </div>
        {conversation && (
          <Button type="button" size="icon" variant="ghost" className="shrink-0 min-[1180px]:hidden"
            aria-label={t("inbox.sidebar.tabs.documents")} onClick={() => setDocumentsOpen(true)}>
            <Files aria-hidden="true" className="h-4 w-4" />
          </Button>
        )}
        <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={sandbox.refresh}
          disabled={sandbox.busy} aria-label={copy("Refresh test conversation", "Test sohbetini yenile")}>
          <RefreshCw aria-hidden="true" className={cn("h-4 w-4", sandbox.busy && "animate-spin")} />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {conversation ? (
            <ol aria-label={copy("Test messages", "Test mesajları")} ref={history}
              onScroll={event => {
                const view = event.currentTarget;
                nearBottom.current = view.scrollHeight - view.scrollTop - view.clientHeight < 96;
              }}
              className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-muted/20 px-3 py-4 sm:px-5">
              {conversation.messages.map(message => (
                <li key={message.id} className={message.direction === "outgoing" ? "flex justify-end" : "flex justify-start"}>
                  <div className={cn("max-w-[85%] rounded-xl border px-3 py-2 text-sm sm:max-w-[70%]",
                    message.direction === "outgoing" ? "border-primary/10 bg-primary/10" : "bg-card")}>
                    {message.text?.trim() && <p className="whitespace-pre-wrap break-words">{message.text}</p>}
                    {!!message.attachments?.length && <div className="my-1 space-y-1.5">{message.attachments.map(documentCard)}</div>}
                    {!message.text?.trim() && !message.attachments?.length && (
                      <p className="text-xs text-muted-foreground">{t("inbox.attachment.document")}</p>
                    )}
                    <time dateTime={message.sentAt} className="text-xs text-muted-foreground">{new Date(message.sentAt).toLocaleString(lang)}</time>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm text-muted-foreground">
              {chat && !active ? (
                <>
                  <p>{copy("Connect the verified test phone in Integrations.", "Doğrulanmış test telefonunu Entegrasyonlar’dan bağla.")}</p>
                  <Button variant="outline" asChild>
                    <a href="/admin/settings?tab=integrations">{copy("Open Integrations", "Entegrasyonları aç")}</a>
                  </Button>
                </>
              ) : active ? (
                <>
                  <p>{copy("Send the test template to start this conversation.", "Sohbeti başlatmak için test şablonunu gönder.")}</p>
                  <Button disabled={sandbox.busy || !sandbox.canStart} onClick={() => void sandbox.send("start")}>
                    {copy("Send test template", "Test şablonunu gönder")}
                  </Button>
                </>
              ) : sandbox.busy ? <Loader2 aria-label={copy("Loading", "Yükleniyor")} className="h-5 w-5 animate-spin" /> : null}
            </div>
          )}
          <div className="shrink-0 space-y-2 border-t border-border/60 px-3 py-3 sm:px-4">
            {sandbox.notice && <p role="status" className="text-xs text-primary">{sandbox.notice}</p>}
            {sandbox.error && <p role="alert" className="text-xs text-destructive">{sandbox.error}</p>}
            {conversation && (conversation.replyAllowed ? (
              <form className="flex items-end gap-2" onSubmit={async event => {
                event.preventDefault();
                if (await sandbox.send("reply", draft)) setDraft("");
              }}>
                <Label htmlFor="inbox-sandbox-reply" className="sr-only">{copy("Test reply", "Test yanıtı")}</Label>
                <Textarea id="inbox-sandbox-reply" rows={2} value={draft} maxLength={4096} disabled={sandbox.busy || !sandbox.canReply}
                  className="min-h-10 flex-1 resize-none" placeholder={copy("Write a reply", "Yanıt yaz")}
                  onChange={event => setDraft(event.currentTarget.value)} />
                <Button disabled={sandbox.busy || !sandbox.canReply || !draft.trim()} type="submit" className="shrink-0 gap-1.5">
                  <Send aria-hidden="true" className="h-3.5 w-3.5" /> {copy("Send reply", "Yanıt gönder")}
                </Button>
              </form>
            ) : <p className="text-xs text-muted-foreground">
              {copy("Reply on the test phone to open the 24-hour reply window.", "24 saatlik yanıt penceresini açmak için test telefonundan yanıt ver.")}
            </p>)}
          </div>
        </div>
        {conversation && (
          <aside aria-label={t("inbox.sidebar.tabs.documents")} className="hidden w-64 shrink-0 flex-col border-s bg-background min-[1180px]:flex xl:w-72">
            <h2 className="border-b px-4 py-3 text-sm font-semibold">{t("inbox.sidebar.tabs.documents")}</h2>
            <div className="min-h-0 space-y-2 overflow-y-auto p-3">
              <h3 className="text-xs font-medium text-muted-foreground">{t("inbox.studentTab.chatAttachments")}</h3>
              {attachmentList}
            </div>
          </aside>
        )}
      </div>
      <Sheet open={documentsOpen} onOpenChange={setDocumentsOpen}>
        <SheetContent side={dir === "rtl" ? "left" : "right"} className="overflow-y-auto">
          <SheetHeader><SheetTitle>{t("inbox.studentTab.chatAttachments")}</SheetTitle></SheetHeader>
          <div className="mt-4">{attachmentList}</div>
        </SheetContent>
      </Sheet>
      {preview.dialog}
      {saveTarget && setupId && (
        <SandboxAddDocumentDialog key={setupId + ":" + saveTarget.id} attachment={saveTarget} setupId={setupId}
          attachmentPath={attachmentPath(saveTarget)} onClose={() => setSaveTarget(null)} />
      )}
    </section>
  );
}
