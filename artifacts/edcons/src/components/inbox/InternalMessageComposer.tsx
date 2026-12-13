import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Loader2, Paperclip, Send, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { uploadAndFinalizeObject } from "@/lib/finalizeObjectUpload";

type Portal = "staff" | "agent" | "student";
type Thread<T> = {
  data: T[];
  readReceiptsEnabled?: boolean;
  botEnabled?: boolean;
  needsHuman?: boolean;
};

function messageUrl(portal: Portal, id: number) {
  return `/api${portal === "staff" ? "" : "/" + portal}/conversations/${id}/messages`;
}

// Keep text only while the current account's message page is mounted. Files never enter this map.
export function useMessageDrafts(userId: number | undefined) {
  return useMemo(() => new Map<number, string>(), [userId]);
}

export function useInternalMessages<T extends { conversationId: number }>(
  portal: Portal, userId: number | undefined, conversationId: number | null,
) {
  const client = useQueryClient();
  const thread = useQuery({
    queryKey: [portal + "-messages", userId, conversationId],
    enabled: !!userId && !!conversationId,
    // Override the app's keep-previous-data default for sensitive conversations.
    placeholderData: undefined,
    gcTime: 0,
    refetchInterval: 5000,
    refetchOnMount: "always",
    retry: false,
    queryFn: async ({ signal }) => {
      if (!conversationId) throw new Error("Missing conversation");
      const url = messageUrl(portal, conversationId) + (portal === "staff" ? "?limit=100" : "");
      const result = await customFetch<Thread<T>>(url, { signal });
      if (!Array.isArray(result?.data) || result.data.some(row => row.conversationId !== conversationId)) {
        throw new Error("Unexpected conversation response");
      }
      return result;
    },
  });
  // Reading the thread moves the server's read marker. Refresh once on open,
  // without generating an extra count request on every five-second poll.
  useEffect(() => {
    if (portal !== "agent" && userId && conversationId && thread.isSuccess) {
      void client.invalidateQueries({ queryKey: ["unread-messages-count", userId] });
    }
  }, [client, portal, userId, conversationId, thread.isSuccess]);
  return thread;
}

export function ThreadLoadError({ retry }: { retry: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="flex flex-col items-center gap-3 py-8 text-sm text-muted-foreground">
      {t("common.error")}
      <Button type="button" size="sm" variant="outline" onClick={retry}>{t("common.retry")}</Button>
    </div>
  );
}

type ComposerProps = {
  portal: Portal;
  userId: number;
  conversationId: number;
  drafts: Map<number, string>;
};

export function InternalMessageComposer(props: ComposerProps) {
  // A new native file input, send lock and upload lifetime for every conversation.
  return <Composer key={`${props.portal}:${props.userId}:${props.conversationId}`} {...props} />;
}

function Composer({ portal, userId, conversationId, drafts }: ComposerProps) {
  const { t } = useI18n();
  const { toast } = useToast();
  const client = useQueryClient();
  const [message, setMessage] = useState(() => drafts.get(conversationId) ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController | null>(null);

  useLayoutEffect(() => () => operation.current?.abort(), []);

  function edit(text: string) {
    setMessage(text);
    if (text) drafts.set(conversationId, text);
    else drafts.delete(conversationId);
  }

  async function send() {
    const content = message.trim();
    if (operation.current || (!content && !file)) return;
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setSending(true);
    let uploading = !!file;
    try {
      let metadata;
      if (file) {
        const { uploadURL, objectPath } = await customFetch<{ uploadURL: string; objectPath: string }>(
          "/api/storage/uploads/request-url", {
            method: "POST", signal, headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
          },
        );
        const response = await uploadAndFinalizeObject(uploadURL, objectPath, {
          signal, body: file, headers: { "Content-Type": file.type },
        });
        if (!response.ok) throw new Error("Upload failed");
        metadata = { attachment: {
          fileName: file.name, fileUrl: "/api/storage" + objectPath, fileType: file.type, fileSize: file.size,
        } };
      }
      // Finalization may finish after a switch, even if the upload itself was aborted.
      if (signal.aborted) return;
      uploading = false;
      drafts.delete(conversationId);
      // An already submitted message belongs to the original thread, even if we navigate away.
      await customFetch(messageUrl(portal, conversationId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, metadata, channel: portal === "staff" ? "internal" : undefined }),
      });
      void client.invalidateQueries({ queryKey: [portal + "-messages", userId, conversationId] });
      if (portal !== "staff") void client.invalidateQueries({ queryKey: [portal + "-conversations", userId] });
      if (!signal.aborted) {
        edit("");
        setFile(null);
      }
    } catch {
      if (!signal.aborted) {
        if (message) drafts.set(conversationId, message);
        toast({ title: uploading ? t("common.uploadFailed") : t("common.failedToSend"), variant: "destructive" });
      }
    } finally {
      operation.current = null;
      if (!signal.aborted) setSending(false);
    }
  }

  return (
    <div className="p-4 border-t shrink-0" data-testid="internal-composer">
      {file && (
        <div className="flex items-center gap-2 mb-2 p-2 rounded-lg bg-secondary/50 text-sm">
          <Paperclip className="w-4 h-4 text-muted-foreground shrink-0" />
          <span className="truncate flex-1">{file.name}</span>
          <span className="text-xs text-muted-foreground shrink-0">{formatFileSize(file.size)}</span>
          <button type="button" aria-label={t("common.remove")} disabled={sending} onClick={() => setFile(null)}
            className="text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void send(); }}>
        <input ref={input} type="file" className="hidden" disabled={sending}
          accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.rar"
          onChange={event => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (!selected) return;
            if (selected.size > 25 * 1024 * 1024) {
              toast({ title: t("common.fileTooLarge"), description: t("common.maxFileSize"), variant: "destructive" });
              return;
            }
            setFile(selected);
          }}
        />
        <Button type="button" variant="ghost" size="icon" className="rounded-xl shrink-0"
          aria-label={t("inbox.compose.attach")} disabled={sending} onClick={() => input.current?.click()}>
          <Paperclip className="w-4 h-4" />
        </Button>
        <Input value={message} onChange={event => edit(event.target.value)} placeholder={t("common.typeMessage")}
          autoComplete="off" className="flex-1 rounded-xl" disabled={sending} />
        <Button type="submit" aria-label={t("common.send")} size={portal === "staff" ? "default" : "icon"}
          className="rounded-xl shrink-0 gap-1.5" disabled={sending || (!message.trim() && !file)}>
          {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          {portal === "staff" && t("common.send")}
        </Button>
      </form>
    </div>
  );
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
