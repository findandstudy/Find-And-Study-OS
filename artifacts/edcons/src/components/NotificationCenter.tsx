import { useEffect, useRef, useState, useCallback } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocation } from "wouter";
import { customFetch } from "@workspace/api-client-react";
import { notificationActionUrl } from "@workspace/api-zod";
import {
  Bell,
  CheckCheck,
  Settings2,
  History,
  ArrowLeft,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToastAction } from "@/components/ui/toast";
import { PersonalNotificationPreferences } from "./notifications/PersonalNotificationPreferences";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { formatTimeAgo } from "@/lib/i18n";
import { translateUi } from "@/lib/ui-localization";
import { localizeNotification } from "@/lib/notificationLocalization";
import { NotificationToastQueue } from "@/lib/notificationToastQueue";
import { whilePageVisible } from "@/lib/visibleSubscription";

type Item = {
  id: number;
  type: string;
  title: string;
  body: string | null;
  actionUrl: string | null;
  isRead: boolean;
  createdAt: string;
  priority?: "normal" | "high" | "critical";
  popup?: boolean;
  data?: Record<string, unknown>;
};
type Page = { data: Item[]; nextCursor: string | null };
type Delivery = {
  title?: string | null;
  data?: Record<string, unknown>;
  id: number;
  type: string;
  channel: string;
  status: string;
  createdAt: string;
  operationId: string;
};
export function NotificationCenter() {
  const { user } = useAuth(true),
    { lang, t } = useI18n(),
    { toast } = useToast(),
    client = useQueryClient(),
    [, navigate] = useLocation();
  const [open, setOpen] = useState(false),
    [view, setView] = useState<"important" | "all">("important"),
    [panel, setPanel] = useState<"list" | "preferences" | "history">("list");
  const countsKey = ["notification-section-counts", user?.id, user?.role];
  const counts = useQuery({
    queryKey: countsKey,
    queryFn: () =>
      customFetch<Record<string, number>>("/api/notifications/section-counts"),
    enabled: Boolean(user?.id),
    refetchInterval: 60000,
    staleTime: 10000,
    refetchOnWindowFocus: true,
  });
  const list = useInfiniteQuery({
    queryKey: ["notifications", user?.id, view],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      customFetch<Page>(
        "/api/notifications?limit=20&view=" +
          view +
          (pageParam ? "&cursor=" + encodeURIComponent(pageParam) : ""),
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: open && panel === "list" && Boolean(user?.id),
  });
  const history = useQuery({
    queryKey: ["notification-delivery", user?.id],
    queryFn: () =>
      customFetch<{ data: Delivery[] }>("/api/notifications/delivery-history", {
        cache: "no-store",
      }),
    enabled: open && panel === "history" && Boolean(user?.id),
  });
  const preferences = useQuery({
    queryKey: ["notification-preferences", user?.id],
    queryFn: () =>
      customFetch<{ preferences: Record<string, boolean> }>(
        "/api/notification-preferences",
        { cache: "no-store" },
      ),
    enabled: Boolean(user?.id),
  });
  const refresh = useCallback(() => {
    void client.invalidateQueries({
      queryKey: ["notification-section-counts"],
    });
    void client.invalidateQueries({ queryKey: ["notifications"] });
    void client.invalidateQueries({ queryKey: ["notification-delivery"] });
  }, [client]);
  async function read(item: Item) {
    try {
      await customFetch("/api/notifications/" + item.id + "/read", {
        method: "PATCH",
      });
      refresh();
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
      return;
    }
    const url = notificationActionUrl(
      item.actionUrl,
      user?.role ?? "",
      item.type,
      item.data,
    );
    if (url) {
      setOpen(false);
      navigate(url);
    }
  }
  const current = useRef({ lang, t, toast, read, popup: true });
  current.current = {
    lang,
    t,
    toast,
    read,
    popup: preferences.data?.preferences.popup !== false,
  };
  useEffect(() => {
    if (!user?.id) return;
    const queue = new NotificationToastQueue<Item>(
      (item) => {
        const c = current.current;
        if (!c.popup) return;
        const copy = localizeNotification(item, c.lang);
        c.toast({
          title: copy.title,
          description: copy.body ?? undefined,
          duration: 6000,
          action: (
            <ToastAction
              altText={c.t("common.viewDetails")}
              onClick={() => void c.read(item)}
            >
              {c.t("common.view")}
            </ToastAction>
          ),
        });
      },
      (count) => {
        const c = current.current;
        if (c.popup)
          c.toast({
            title: translateUi(c.lang, "Notifications") + " · " + count,
            duration: 6000,
          });
      },
    );
    let connected = false;
    const stop = whilePageVisible(() => {
      if (connected) refresh();
      connected = true;
      let stream: EventSource | null = null,
        timer: ReturnType<typeof setTimeout> | undefined;
      const connect = () => {
        stream = new EventSource("/api/notifications/events", {
          withCredentials: true,
        });
        stream.addEventListener("notification", (event) => {
          refresh();
          try {
            const item = JSON.parse((event as MessageEvent).data) as Item;
            if (
              item.popup !== false &&
              (item.priority === "high" || item.priority === "critical")
            )
              queue.enqueue(item);
          } catch {}
        });
        stream.onerror = () => {
          stream?.close();
          timer = setTimeout(connect, 5000);
        };
      };
      connect();
      return () => {
        if (timer) clearTimeout(timer);
        stream?.close();
        queue.clear();
      };
    });
    return () => {
      stop();
      queue.clear();
    };
  }, [user?.id, refresh]);
  useEffect(() => {
    setOpen(false);
    setPanel("list");
  }, [user?.id]);
  const important = counts.data?.importantTotal ?? 0,
    total = counts.data?.total ?? 0;
  const rows = [
    ...new Map(
      (list.data?.pages.flatMap((page) => page.data) ?? []).map((item) => [
        item.id,
        item,
      ]),
    ).values(),
  ];
  const statusKey: Record<string, string> = {
    recorded: "recorded",
    attempting: "attempting",
    sent: "sent",
    queued: "queued",
    blocked: "blocked",
    failed: "failed",
    unknown: "unknown",
    simulated: "simulated",
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative rounded-xl p-2 hover:bg-secondary"
          aria-label={
            translateUi(lang, "Notifications") +
            (important ? " · " + important : "")
          }
        >
          <Bell className="h-5 w-5" />
          {important > 0 && (
            <span
              aria-hidden="true"
              className="absolute -end-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] text-white"
            >
              {important > 99 ? "99+" : important}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(24rem,calc(100vw-1rem))] overflow-hidden rounded-2xl p-0"
        aria-label={translateUi(lang, "Notifications")}
      >
        <header className="flex items-center justify-between gap-2 border-b p-3">
          <h2 className="text-sm font-semibold">
            {translateUi(lang, "Notifications")}
          </h2>
          <div className="flex gap-1">
            {panel !== "list" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("common.back")}
                onClick={() => setPanel("list")}
              >
                <ArrowLeft className="h-4 w-4" />
              </Button>
            )}
            {panel === "list" && total > 0 && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={translateUi(lang, "Mark all read")}
                onClick={async () => {
                  try {
                    await customFetch("/api/notifications/mark-all-read", {
                      method: "POST",
                    });
                    refresh();
                  } catch {
                    toast({ title: t("common.error"), variant: "destructive" });
                  }
                }}
              >
                <CheckCheck className="h-4 w-4" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("notificationRules.personalPreferences")}
              onClick={() => setPanel("preferences")}
            >
              <Settings2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("notificationDelivery.history")}
              onClick={() => setPanel("history")}
            >
              <History className="h-4 w-4" />
            </Button>
          </div>
        </header>
        {panel === "preferences" ? (
          <div className="p-4">
            <PersonalNotificationPreferences />
          </div>
        ) : panel === "history" ? (
          <div className="max-h-96 overflow-y-auto p-3">
            <h3 className="mb-3 text-sm font-semibold">
              {t("notificationDelivery.history")}
            </h3>
            {history.isLoading ? (
              <p role="status">{t("common.loading")}</p>
            ) : history.isError ? (
              <Button onClick={() => void history.refetch()}>
                {t("common.retry")}
              </Button>
            ) : !history.data?.data.length ? (
              <p>{t("common.noResults")}</p>
            ) : (
              history.data.data.map((item) => (
                <div key={item.id} className="border-b py-2 text-xs">
                  <p className="font-medium">
                    {
                      localizeNotification(
                        {
                          type: item.type,
                          title:
                            item.title ?? t("notificationRules.notification"),
                          body: null,
                          data: item.data,
                        },
                        lang,
                      ).title
                    }
                  </p>
                  <p>
                    {t(`notificationRules.ch_${item.channel}`)} ·{" "}
                    {t(
                      "notificationDelivery." +
                        (statusKey[item.status] ?? "unknown"),
                    )}
                  </p>
                  <time dateTime={item.createdAt}>
                    {formatTimeAgo(lang, item.createdAt)}
                  </time>
                </div>
              ))
            )}
          </div>
        ) : (
          <>
            <div
              className="flex gap-1 border-b p-2"
              role="group"
              aria-label={translateUi(lang, "Notifications")}
            >
              {(["important", "all"] as const).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={view === value ? "default" : "ghost"}
                  aria-pressed={view === value}
                  onClick={() => setView(value)}
                >
                  {translateUi(lang, value === "all" ? "All" : "Important")} ·{" "}
                  {value === "all" ? total : important}
                </Button>
              ))}
            </div>
            <div className="max-h-96 overflow-y-auto" aria-live="polite">
              {list.isLoading ? (
                <p role="status" className="p-5">
                  {t("common.loading")}
                </p>
              ) : list.isError ? (
                <Button onClick={() => void list.refetch()}>
                  {t("common.retry")}
                </Button>
              ) : (
                <>
                  {!rows.length && (
                    <p className="p-5 text-center text-sm text-muted-foreground">
                      {translateUi(
                        lang,
                        view === "all"
                          ? "No notifications yet"
                          : "No important notifications",
                      )}
                    </p>
                  )}
                  {rows.map((item) => {
                    const copy = localizeNotification(item, lang);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void read(item)}
                        className={
                          "block w-full border-b p-3 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary " +
                          (!item.isRead ? "bg-primary/5" : "")
                        }
                      >
                        <span
                          className={
                            "block text-sm " +
                            (!item.isRead ? "font-semibold" : "")
                          }
                        >
                          {copy.title}
                        </span>
                        {copy.body && (
                          <span className="mt-1 line-clamp-2 block text-xs text-muted-foreground">
                            {copy.body}
                          </span>
                        )}
                        <time
                          className="mt-1 block text-[10px] text-muted-foreground"
                          dateTime={item.createdAt}
                        >
                          {formatTimeAgo(lang, item.createdAt)}
                        </time>
                      </button>
                    );
                  })}
                  {list.hasNextPage && (
                    <Button
                      className="m-2"
                      variant="outline"
                      disabled={list.isFetchingNextPage}
                      onClick={() => void list.fetchNextPage()}
                    >
                      {list.isFetchingNextPage ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        t("common.readMore")
                      )}
                    </Button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
