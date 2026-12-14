import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { FileText, Loader2, Paperclip, Search, X } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { WhatsAppTemplatePicker } from "./WhatsAppTemplatePicker";

interface ReplyTemplate {
  id: number;
  name: string;
  category?: string;
  content: string;
  language?: string;
  isActive: boolean;
  externalTemplateName?: string | null;
  approvalStatus?: string | null;
}

const library = "/api/message-templates?channel=whatsapp&activeOnly=true";
const approved = (tpl: ReplyTemplate) => tpl.externalTemplateName && tpl.approvalStatus?.toLowerCase() === "approved";

function shortcutAt(text: string, position: number) {
  return /(?:^|\s)\/([^/\n]*)$/.exec(text.slice(0, position))?.[1];
}

function templateSearchText(text: string) {
  return text.toLowerCase().replace(/^\//, "").replace(/[\s_-]+/g, " ").trim();
}

function quickStarts(tr: boolean): ReplyTemplate[] {
  return [
    ["welcome", tr ? "Merhaba, size nasıl yardımcı olabilirim?" : "Hello, how can I help you?"],
    ["program", tr ? "Hangi ülke ve bölümde eğitim almak istiyorsunuz?" : "Which country and subject would you like to study in?"],
    ["follow_up", tr ? "Başvurunuzla ilgili başka bir sorunuz var mı?" : "Do you have any other questions about your application?"],
  ].map(([name, content], index) => ({ id: -1 - index, name, content, isActive: true }));
}

type Props = {
  conversationId: number;
  actorId?: number;
  whatsapp: boolean;
  sandbox: boolean;
  compact: boolean;
  disabled: boolean;
  windowClosed: boolean;
  placeholder: string;
  value: string;
  setValue: (value: string) => void;
  manual: boolean;
  setManual: (open: boolean) => void;
  onFiles: (files: File[]) => void;
  onSend: () => void;
  onApproved: (id: number) => void;
  onMenu: (open: boolean) => void;
};

export function InboxReplyField({
  conversationId, actorId, whatsapp, sandbox, compact, disabled, windowClosed, placeholder,
  value, setValue, manual, setManual, onFiles, onSend, onApproved, onMenu,
}: Props) {
  const { t, lang } = useI18n();
  const tr = lang === "tr";
  const { toast } = useToast();
  const input = useRef<HTMLTextAreaElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const [cursor, setCursor] = useState(0);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [draftTemplate, setDraftTemplate] = useState<number | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const listId = useId();
  const literalDraft = useRef<string | null>(null);
  const shortcut = shortcutAt(value, cursor);
  const open = !disabled && !(sandbox && windowClosed) && (manual || (!dismissed && shortcut !== undefined));
  const search = templateSearchText(manual ? query : shortcut ?? "");
  const local = useQuery({
    queryKey: [library, actorId, "inbox-replies"],
    queryFn: ({ signal }) => customFetch<{ data: ReplyTemplate[] }>(library, { signal }),
    enabled: open && (!windowClosed || sandbox),
    staleTime: 30_000, retry: false,
  });
  const available = useQuery({
    queryKey: ["inbox-line-templates", actorId, conversationId],
    queryFn: ({ signal }) => customFetch<{ data: ReplyTemplate[] }>(
      "/api/inbox/whatsapp-templates/available?conversationId=" + conversationId, { signal }),
    enabled: open && whatsapp && !sandbox, staleTime: 30_000, gcTime: 0, retry: false,
  });
  const rows = local.data?.data ?? [];
  const quick = windowClosed ? [] : rows.filter(tpl => tpl.isActive && !tpl.externalTemplateName);
  const verified = !whatsapp ? [] : (sandbox ? rows : available.data?.data ?? [])
    .filter(tpl => tpl.isActive && approved(tpl));
  const options = [
    ...verified,
    ...(!quick.length && !windowClosed && !local.isFetching ? quickStarts(tr) : quick),
  ].filter(tpl => !search || [tpl.name, tpl.externalTemplateName, tpl.category, tpl.language, tpl.content]
    .some(field => field && templateSearchText(field).includes(search)));
  const selected = index < options.length ? index : 0;
  const loading = local.isFetching || available.isFetching;
  const selectedId = options[selected]?.id;

  function close() {
    setManual(false);
    setDismissed(true);
  }

  useEffect(() => {
    onMenu(open);
    return () => onMenu(false);
  }, [open, onMenu]);
  useEffect(() => { if (!manual) setQuery(""); }, [manual]);
  useEffect(() => { setIndex(0); }, [search, open, manual]);
  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [selectedId, open]);
  useEffect(() => () => previewRequest.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      const node = event.target;
      if (node instanceof Element && !container.current?.contains(node) && !node.closest("[data-inbox-templates]")) close();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (disabled || (sandbox && windowClosed)) {
      previewRequest.current?.abort();
      setDraftTemplate(null);
      close();
    }
  }, [disabled, sandbox, windowClosed]);

  // Restore selection in the commit that installs the preview. A later animation
  // frame could otherwise collapse a new selection just before the next paste.
  const insertion = useRef<{ text: string; caret: number } | null>(null);
  useLayoutEffect(() => {
    const pending = insertion.current;
    if (!pending) return;
    insertion.current = null;
    const field = input.current;
    if (!field || disabled || field.value !== pending.text) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(pending.caret, pending.caret);
    setCursor(pending.caret);
  });

  function insert(content: string) {
    if (!input.current || input.current.value !== value) return;
    const end = Math.min(cursor, value.length);
    const start = shortcut === undefined ? end : end - shortcut.length - 1;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const next = before + content + after;
    insertion.current = { text: next, caret: before.length + content.length };
    setValue(next);
    close();
  }

  async function choose(tpl: ReplyTemplate) {
    close();
    if (tpl.externalTemplateName) {
      if (sandbox) setDraftTemplate(tpl.id);
      else {
        if (shortcut !== undefined) insert("");
        onApproved(tpl.id);
      }
      return;
    }
    if (tpl.id < 0) return insert(tpl.content);
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    try {
      const rendered = await customFetch<{ content: string }>(
        "/api/inbox/conversations/" + conversationId + "/template-preview",
        { method: "POST", signal: controller.signal, body: JSON.stringify({ content: tpl.content }) });
      if (!controller.signal.aborted) insert(rendered.content);
    } catch (err: any) {
      if (!controller.signal.aborted) toast({
        title: t("messagesPage.failedToSendTemplate"), variant: "destructive",
        description: err?.data?.message || err?.data?.missingVariables?.join(", "),
      });
    }
  }

  function onKey(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      if (options.length) setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!manual) literalDraft.current = value;
      close();
      input.current?.focus();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.repeat || disabled || insertion.current) return;
      const field = input.current;
      if (field && event.currentTarget === field) {
        // Selection events and the async template preview can lag behind a paste or keypress.
        // Never send a stale draft, or treat a pending slash command as a message.
        if (field.value !== value) return;
        const live = shortcutAt(value, field.selectionStart);
        if (!manual && live !== shortcut) {
          setCursor(field.selectionStart);
          return;
        }
        if (!open && literalDraft.current !== value &&
            (live !== undefined || shortcutAt(value, value.length) !== undefined)) {
          setDismissed(false);
          return;
        }
      }
      if (open) {
        if (options[selected]) void choose(options[selected]);
      } else if (event.currentTarget === field && !windowClosed && !disabled) onSend();
    }
  }

  const accessibility = {
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open && selectedId != null ? listId + "-" + selectedId : undefined,
    "aria-autocomplete": "list" as const,
  };

  return (
    <div className="relative min-w-0 flex-1" ref={container}>
      {open && (
        <div data-testid="inbox-reply-templates"
          className={cn("absolute bottom-[calc(100%+0.4rem)] start-0 z-30 flex min-h-0 w-full flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl",
            compact ? "max-h-[min(18rem,calc(var(--inbox-visible-height,100dvh)*0.46))] w-[calc(100%+3.125rem)]" : "max-h-[min(20rem,45dvh)]")}>
          {manual && (
            <div className="flex shrink-0 items-center gap-2 border-b p-3">
              <div className={cn(
                "flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-input bg-muted/40 ps-3 pe-1 transition-colors",
                "focus-within:border-primary/60 focus-within:bg-popover focus-within:ring-2 focus-within:ring-primary/15",
                compact ? "h-[42px]" : "h-11",
              )}>
                <label htmlFor={listId + "-search"} className="grid h-full shrink-0 cursor-text place-items-center text-muted-foreground">
                  <Search aria-hidden="true" className="size-5" />
                </label>
                <input ref={searchInput} id={listId + "-search"} autoFocus autoComplete="off" role="combobox" aria-expanded={open}
                  data-testid="inbox-reply-template-search"
                  className={cn("h-full min-w-0 flex-1 bg-transparent text-foreground placeholder:text-muted-foreground focus:!outline-none",
                    compact ? "text-[16px]" : "text-[13px]")}
                  placeholder={t("messagesPage.searchTemplates")} aria-label={t("messagesPage.searchTemplates")}
                  {...accessibility} value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onKey} />
                {query && (
                  <button type="button" className="h-9 shrink-0 rounded-md px-2 text-xs font-semibold text-primary hover:bg-primary/10"
                    onMouseDown={e => e.preventDefault()} onClick={() => {
                      setQuery("");
                      searchInput.current?.focus({ preventScroll: true });
                    }}>
                    {t("phone.clearSearch")}
                  </button>
                )}
              </div>
              <button type="button" aria-label={t("common.close")} title={t("common.close")}
                className={cn("grid shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground",
                  compact ? "size-[42px]" : "size-10")}
                onClick={() => { close(); input.current?.focus({ preventScroll: true }); }}>
                <X aria-hidden="true" className="size-5" />
              </button>
            </div>
          )}
          <div id={listId} role="listbox" aria-label={t("messagesPage.template")} className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
            {options.map((tpl, i) => (
              <button type="button" role="option" key={tpl.id} id={listId + "-" + tpl.id} aria-selected={i === selected}
                ref={i === selected ? active : undefined} tabIndex={-1}
                onMouseDown={e => e.preventDefault()} onClick={() => void choose(tpl)}
                className={cn("flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-start hover:bg-muted", i === selected && "bg-primary/[0.07]")}>
                <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-semibold leading-5">/{tpl.externalTemplateName || tpl.name}</span>
                    <span className={cn("shrink-0 rounded-full px-1.5 text-[10px] font-medium", tpl.externalTemplateName
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-primary/10 text-primary")}>
                      {tpl.externalTemplateName ? tr ? "Onaylı" : "Approved" : tr ? "Hazır yanıt" : "Quick reply"}
                    </span>
                    {tpl.language && <span className="shrink-0 text-[10px] uppercase text-muted-foreground">{tpl.language}</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] leading-5 text-muted-foreground">{tpl.content}</span>
                </span>
              </button>
            ))}
          </div>
          {loading && <Loader2 className="m-1 size-4 shrink-0 animate-spin self-center" aria-label={t("common.loading")} />}
          {!loading && (local.isError || available.isError) && (
            <button type="button" className="px-3 py-1 text-start text-xs text-destructive" onClick={() => {
              if (local.isError) void local.refetch();
              if (available.isError) void available.refetch();
            }}>{t("messagesPage.failedToLoadTemplates")} · {t("common.retry")}</button>
          )}
          {!loading && !options.length && !local.isError && !available.isError && (
            <p role="status" className="px-3 pb-4 pt-1 text-center text-sm text-muted-foreground">{tr ? "Uygun şablon bulunamadı." : "No matching active template"}</p>
          )}
        </div>
      )}
      <Textarea ref={input} data-testid="inbox-reply" value={value} disabled={disabled}
        aria-label={sandbox ? tr ? "Test yanıtı" : "Test reply" : t("messagesPage.replyPlaceholder")}
        {...(!manual && accessibility)} onKeyDown={onKey}
        onSelect={e => setCursor(e.currentTarget.selectionStart)}
        onChange={e => {
          previewRequest.current?.abort();
          insertion.current = null;
          literalDraft.current = null;
          setValue(e.target.value);
          setCursor(e.target.selectionStart);
          setDismissed(false);
          setManual(false);
        }}
        onPaste={e => {
          const files = Array.from(e.clipboardData.files);
          if (files.length) {
            e.preventDefault();
            if (!windowClosed) onFiles(files);
          }
        }}
        maxLength={sandbox ? 4096 : undefined} placeholder={placeholder} rows={compact ? 1 : 2}
        className={cn("w-full rounded-lg", compact ? "min-h-11 resize-none" : "text-sm")} />
      {sandbox && draftTemplate != null && (
        <WhatsAppTemplatePicker open initialTemplateId={draftTemplate} onClose={() => setDraftTemplate(null)}
          onInsertDraft={text => { insert(text); setDraftTemplate(null); }} />
      )}
    </div>
  );
}

export function InboxAttachmentPreview({ file, remove, disabled }: { file: File; remove: () => void; disabled: boolean }) {
  const { lang } = useI18n();
  const [url, setUrl] = useState("");
  const audio = file.type.startsWith("audio/");
  const image = file.type.startsWith("image/");
  useEffect(() => {
    if (!audio && !image) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file, image, audio]);
  return (
    <div className={cn("flex min-w-0 max-w-full items-center gap-2 rounded-xl border bg-muted/50 px-2 py-1", audio && "w-full max-w-sm")}>
      {audio ? <audio aria-label={lang === "tr" ? "Ses önizlemesi" : "Voice preview"} controls src={url || undefined} className="h-10 min-w-0 flex-1" />
        : <>
          {image ? <img alt="" className="size-10 shrink-0 rounded-md object-cover" src={url || undefined} />
            : <Paperclip className="size-4 shrink-0 text-muted-foreground" />}
          <span className="min-w-0">
            <span className="block truncate text-xs font-medium">{file.name}</span>
            <span className="block text-[10px] text-muted-foreground">{Math.ceil(file.size / 1024)} KB</span>
          </span>
        </>}
      <button type="button" className="shrink-0 rounded-full p-1.5 hover:bg-background hover:text-destructive"
        aria-label={(lang === "tr" ? "Eki kaldır " : "Remove attachment ") + file.name} onClick={remove} disabled={disabled}>
        <X className="size-4" />
      </button>
    </div>
  );
}
