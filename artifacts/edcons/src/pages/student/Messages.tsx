import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { customFetch } from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { MessageSquare, ArrowLeft, Loader2, FileText, Download } from "lucide-react";
import { useLocation } from "wouter";
import { useI18n } from "@/hooks/use-i18n";
import { formatTime } from "@/lib/i18n";
import { InternalMessageComposer, ThreadLoadError, formatFileSize, useInternalMessages, useMessageDrafts } from "@/components/inbox/InternalMessageComposer";

function getInitials(first?: string | null, last?: string | null) {
  return `${(first || "")[0] || ""}${(last || "")[0] || ""}`.toUpperCase() || "?";
}

export default function StudentMessages() {
  const { t, lang } = useI18n();
  const { user } = useAuth(true);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const drafts = useMessageDrafts(user?.id);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState<number>();

  // Measure below the actual portal header/banner, including impersonation.
  // A fixed vh offset either leaves a large gap or pushes the composer offscreen.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const resize = () => setPanelHeight(Math.max(280, Math.floor(
      (window.visualViewport?.height ?? window.innerHeight) - panel.getBoundingClientRect().top - 24,
    )));
    resize();
    const observer = new ResizeObserver(resize);
    const main = panel.closest('main');
    if (main) observer.observe(main);
    if (main?.parentElement) observer.observe(main.parentElement);
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
    };
  }, []);

  const { data: advisor } = useQuery<any>({
    queryKey: ["my-advisor", user?.id],
    placeholderData: undefined,
    queryFn: async () => {
      try { return await customFetch("/api/students/my-advisor"); } catch { return null; }
    },
    enabled: !!user,
  });

  const { data: conversationsResp, isLoading: convsLoading } = useQuery<any>({
    queryKey: ["student-conversations", user?.id],
    placeholderData: undefined,
    queryFn: ({ signal }) => customFetch("/api/student/conversations", { signal }),
    enabled: !!user,
    refetchInterval: 10000,
  });

  const conversations: any[] = conversationsResp?.data || [];

  useEffect(() => {
    if (conversations.length > 0 && !conversationId) {
      setConversationId(conversations[0].id);
    }
  }, [conversations, conversationId]);

  const thread = useInternalMessages("student", user?.id, conversationId);
  const msgs = thread.data?.data ?? [];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversationId, msgs.length]);

  async function startConversation() {
    if (!advisor) return;
    setStarting(true);
    try {
      const conv = await customFetch("/api/student/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setConversationId((conv as any).id);
      await qc.invalidateQueries({ queryKey: ["student-conversations", user?.id] });
    } catch (err: any) {
      toast({ title: t("studentMessages.couldNotStart"), description: err.message, variant: "destructive" });
    } finally {
      setStarting(false);
    }
  }

  const isImageType = (type: string) => type.startsWith("image/");

  const handleDownload = async (fileUrl: string, fileName: string) => {
    try {
      const downloadUrl = new URL(fileUrl, window.location.origin);
      downloadUrl.searchParams.set("download", fileName);
      const res = await fetch(downloadUrl.toString(), { credentials: "include" });
      if (!res.ok) throw new Error(t("studentMessages.downloadFailedShort"));
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch {
      toast({ title: t("studentMessages.downloadFailed"), description: t("studentMessages.couldNotDownload"), variant: "destructive" });
    }
  };

  const selectedConv = conversations.find((c: any) => c.id === conversationId);
  const otherParticipants = selectedConv?.participants?.filter((p: any) => p.userId !== user?.id) || [];
  const convHeader = otherParticipants.map((p: any) => `${p.firstName || ""} ${p.lastName || ""}`.trim()).join(", ") || t("studentMessages.conversation");

  function getConvOtherParticipants(conv: any) {
    return conv.participants?.filter((p: any) => p.userId !== user?.id) || [];
  }

  function getConvDisplayName(conv: any) {
    const others = getConvOtherParticipants(conv);
    if (others.length === 0) return t("studentMessages.conversation");
    return others.map((p: any) => `${p.firstName || ""} ${p.lastName || ""}`.trim()).join(", ");
  }

  const hasAdvisorConversation = advisor && conversations.some((c: any) =>
    c.participants?.some((p: any) => p.userId === advisor.id)
  );

  return (
      <div className="w-full min-w-0 space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" className="rounded-xl" onClick={() => setLocation("/student")}>
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <div>
            <h1 className="font-display font-bold text-2xl">{t("studentMessages.title")}</h1>
          </div>
        </div>

        <Card ref={panelRef} className="min-h-0 border-none shadow-lg shadow-black/5 flex flex-col sm:flex-row overflow-hidden" style={{ height: panelHeight ?? "calc(100dvh - 12rem)" }}>
          <div className="h-36 w-full border-b sm:h-auto sm:w-64 lg:w-72 sm:border-b-0 sm:border-e flex flex-col shrink-0 min-h-0">
            <div className="p-3 border-b">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t("studentMessages.conversations")}</p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {convsLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="w-5 h-5 animate-spin text-primary" />
                </div>
              ) : conversations.length === 0 ? (
                <div className="p-4 text-center text-sm text-muted-foreground">
                  <MessageSquare className="w-8 h-8 mx-auto mb-2 opacity-20" />
                  <p>{t("studentMessages.noConversations")}</p>
                </div>
              ) : (
                conversations.map((conv: any) => {
                  const others = getConvOtherParticipants(conv);
                  const displayName = getConvDisplayName(conv);
                  const firstOther = others[0];
                  const isSelected = conv.id === conversationId;
                  const unread = conv.unreadCount || 0;
                  return (
                    <button
                      key={conv.id}
                      onClick={() => setConversationId(conv.id)}
                      className={`w-full flex items-center gap-3 px-3 py-3 text-left hover:bg-secondary/50 transition-colors ${isSelected ? "bg-secondary" : ""}`}
                    >
                      {firstOther?.avatarUrl ? (
                        <img src={firstOther.avatarUrl} alt="" className="w-10 h-10 rounded-xl object-cover shrink-0" />
                      ) : (
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-primary to-accent flex items-center justify-center text-white font-bold text-sm shrink-0">
                          {getInitials(firstOther?.firstName, firstOther?.lastName)}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <p className="font-semibold text-sm truncate">{displayName}</p>
                          {unread > 0 && (
                            <span className="ml-1 w-5 h-5 rounded-full bg-primary text-primary-foreground text-[10px] font-bold flex items-center justify-center shrink-0">
                              {unread}
                            </span>
                          )}
                        </div>
                        {firstOther?.role && (
                          <p className="text-xs text-muted-foreground capitalize truncate">{firstOther.role.replace(/_/g, " ")}</p>
                        )}
                        {conv.lastMessagePreview && (
                          <p className="text-xs text-muted-foreground truncate mt-0.5">{conv.lastMessagePreview}</p>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
            {advisor && !hasAdvisorConversation && (
              <div className="p-3 border-t">
                <Button
                  size="sm"
                  className="w-full rounded-xl gap-2"
                  onClick={startConversation}
                  disabled={starting}
                >
                  {starting ? <Loader2 className="w-3 h-3 animate-spin" /> : <MessageSquare className="w-3 h-3" />}
                  {t("studentMessages.messageAdvisor")}
                </Button>
              </div>
            )}
          </div>

          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            {!conversationId ? (
              <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8">
                <MessageSquare className="w-16 h-16 mb-4 opacity-20" />
                {conversations.length === 0 ? (
                  <>
                    <p className="font-display font-bold text-lg text-foreground">{t("studentMessages.noMessagesYet")}</p>
                    {advisor ? (
                      <>
                        <p className="text-sm mt-1">{t("studentMessages.startWithAdvisor")}</p>
                        <Button
                          className="mt-4 rounded-xl gap-2 px-8 bg-gradient-to-r from-primary to-accent hover:opacity-90"
                          onClick={startConversation}
                          disabled={starting}
                        >
                          {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageSquare className="w-4 h-4" />}
                          {t("studentMessages.startConversation")}
                        </Button>
                      </>
                    ) : (
                      <p className="text-sm mt-1">{t("studentMessages.advisorWillContact")}</p>
                    )}
                  </>
                ) : (
                  <p className="text-sm">{t("studentMessages.selectConv")}</p>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center gap-3 p-4 border-b">
                  {otherParticipants.length > 0 && (
                    <>
                      {otherParticipants[0]?.avatarUrl ? (
                        <img src={otherParticipants[0].avatarUrl} alt="" className="w-10 h-10 rounded-xl object-cover" />
                      ) : (
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-primary to-accent flex items-center justify-center text-white font-bold text-sm">
                          {getInitials(otherParticipants[0]?.firstName, otherParticipants[0]?.lastName)}
                        </div>
                      )}
                    </>
                  )}
                  <div>
                    <p className="font-semibold text-sm">{convHeader}</p>
                    {otherParticipants[0]?.role && (
                      <p className="text-xs text-muted-foreground capitalize">{otherParticipants[0].role.replace(/_/g, " ")}</p>
                    )}
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-3">
                  {thread.isError ? (
                    <ThreadLoadError retry={() => void thread.refetch()} />
                  ) : !thread.isSuccess || !thread.isFetchedAfterMount ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="w-6 h-6 animate-spin text-primary" />
                    </div>
                  ) : msgs.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground">
                      <MessageSquare className="w-10 h-10 mx-auto mb-3 opacity-20" />
                      <p className="text-sm">{t("studentMessages.sayHello")}</p>
                    </div>
                  ) : (
                    msgs.map((msg: any) => {
                      const isMe = msg.senderId === user?.id;
                      const att = msg.metadata?.attachment;
                      const hasTextContent = msg.content && !msg.content.startsWith("\u{1F4CE}");
                      return (
                        <div key={msg.id} className={`flex ${isMe ? "justify-end" : "justify-start"}`}>
                          <div className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm ${
                            isMe
                              ? "bg-primary text-primary-foreground rounded-br-md"
                              : "bg-secondary text-foreground rounded-bl-md"
                          }`}>
                            {att && isImageType(att.fileType) && (
                              <div className="mb-1 group/att relative">
                                <img src={att.fileUrl} alt={att.fileName} className="max-w-full max-h-48 rounded-lg object-cover" />
                                <button
                                  onClick={() => handleDownload(att.fileUrl, att.fileName)}
                                  className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/50 text-white flex items-center justify-center opacity-0 group-hover/att:opacity-100 transition-opacity hover:bg-black/70"
                                  title={t("studentMessages.download")}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                            {att && !isImageType(att.fileType) && (
                              <button
                                onClick={() => handleDownload(att.fileUrl, att.fileName)}
                                className={`flex items-center gap-2 p-2 rounded-lg mb-1 w-full text-left ${isMe ? "bg-white/10 hover:bg-white/20" : "bg-background hover:bg-background/80"} transition-colors`}
                              >
                                <FileText className="w-5 h-5 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-medium truncate">{att.fileName}</p>
                                  <p className={`text-[10px] ${isMe ? "text-primary-foreground/60" : "text-muted-foreground"}`}>{formatFileSize(att.fileSize)}</p>
                                </div>
                                <Download className={`w-4 h-4 shrink-0 ${isMe ? "text-primary-foreground/60" : "text-muted-foreground"}`} />
                              </button>
                            )}
                            {hasTextContent && <p className="whitespace-pre-wrap break-words">{msg.content}</p>}
                            <p className={`text-[10px] mt-1 ${isMe ? "text-primary-foreground/60" : "text-muted-foreground"}`}>
                              {formatTime(lang, msg.createdAt, { hour: "2-digit", minute: "2-digit" })}
                            </p>
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {user && selectedConv && thread.isSuccess && thread.isFetchedAfterMount && (
                  <InternalMessageComposer portal="student" userId={user.id} conversationId={conversationId} drafts={drafts} />
                )}
              </>
            )}
          </div>
        </Card>
      </div>
  );
}
