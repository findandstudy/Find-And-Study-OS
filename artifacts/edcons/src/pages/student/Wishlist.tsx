import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  Heart,
  GraduationCap,
  MapPin,
  Clock,
  Globe,
  Trash2,
  ExternalLink,
  LayoutGrid,
  List,
  MoreHorizontal,
  ArrowUp,
  ArrowDown,
  Download,
  Undo2,
  X,
} from "lucide-react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TablePagination } from "@/components/TablePagination";
import { useI18n } from "@/hooks/use-i18n";
import { useAuth } from "@/hooks/use-auth";
import { usePersistedFilterValue } from "@/hooks/use-table-prefs";
import { formatMoney } from "@/lib/currency";
import {
  filterWishlist,
  moveWishlist,
  runWishlistBatch,
  wishlistCsv,
  wishlistFee,
  wishlistOrder,
  type WishlistProgram,
  type WishlistSort,
} from "@/lib/studentWishlistView";

const BASE_URL = import.meta.env.VITE_API_URL || "";
export default function StudentWishlist() {
  const { user, isLoading } = useAuth();
  const { t } = useI18n();
  if (isLoading || !user) return <p role="status">{t("common.loading")}</p>;
  return <StudentWishlistContent key={user.id} userId={user.id} />;
}

export function StudentWishlistContent({ userId }: { userId: number }) {
  const { t, lang } = useI18n(),
    user = { id: userId },
    client = useQueryClient();
  const [, navigate] = useLocation();
  const [storedView, setView] = usePersistedFilterValue(
    "student-wishlist",
    "view",
    "list",
    user?.id,
  );
  const view = storedView === "kanban" ? "kanban" : "list";
  const [sortValue, setSort] = usePersistedFilterValue(
    "student-wishlist",
    "sort",
    "manual",
    user?.id,
  );
  const [storedOrder, setOrder] = usePersistedFilterValue(
    "student-wishlist",
    "order",
    "[]",
    user?.id,
  );
  const sort: WishlistSort = [
    "manual",
    "name",
    "university",
    "country",
    "feeAsc",
    "feeDesc",
  ].includes(sortValue)
    ? (sortValue as WishlistSort)
    : "manual";
  const [search, setSearch] = useState(""),
    [country, setCountry] = useState("all"),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(10);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [removePlan, setRemovePlan] = useState<WishlistProgram[] | null>(null);
  const [busy, setBusy] = useState(false),
    lock = useRef(false),
    actor = useRef<number | undefined>(user.id);
  actor.current = user?.id;
  useEffect(() => {
    actor.current = userId;
    return () => {
      actor.current = undefined;
    };
  }, [userId]);
  const [undo, setUndo] = useState<WishlistProgram[]>([]);
  const [result, setResult] = useState<{
    done: number;
    failed?: number;
    pending: number;
  } | null>(null);
  const [actionError, setActionError] = useState(false);
  const query = useQuery<WishlistProgram[]>({
    queryKey: ["wishlist-details", user?.id],
    queryFn: () =>
      customFetch<WishlistProgram[]>(`${BASE_URL}/api/wishlists/details`),
    enabled: Boolean(user?.id),
    retry: false,
  });
  const programs = query.data ?? [],
    today = new Date().toISOString().slice(0, 10);
  const order = wishlistOrder(
    [
      ...programs,
      ...undo.filter((row) => !programs.some((p) => p.id === row.id)),
    ],
    storedOrder,
  );
  const filtered = filterWishlist(
    programs,
    search,
    country,
    sort,
    order,
    lang,
    today,
  );
  const safePage = Math.min(
    page,
    Math.max(1, Math.ceil(filtered.length / pageSize)),
  );
  const rows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const visibleIds = rows.map((row) => row.id),
    selected = visibleIds.filter((id) => selection.has(id));
  const fingerprint = JSON.stringify([
    user?.id,
    search,
    country,
    sort,
    view,
    storedOrder,
    safePage,
    pageSize,
    programs.map((row) => row.id),
  ]);
  useEffect(() => setSelection(new Set()), [fingerprint]);
  useEffect(() => setPage(1), [search, country, sort, view, pageSize]);
  useEffect(() => {
    setUndo([]);
    setResult(null);
    setRemovePlan(null);
    setActionError(false);
  }, [user?.id]);
  const toggle = (id: number, checked: boolean) =>
    setSelection((old) => {
      const next = new Set(old);
      checked ? next.add(id) : next.delete(id);
      return next;
    });
  const selectAll =
    selected.length === rows.length && rows.length > 0
      ? true
      : selected.length
        ? "indeterminate"
        : false;
  const details = (p: WishlistProgram) =>
    navigate(`/student/course-finder?programId=${encodeURIComponent(p.id)}`);
  const move = (p: WishlistProgram, direction: -1 | 1) => {
    const displayed = filterWishlist(
      programs,
      search,
      country,
      "manual",
      order,
      lang,
      today,
    ).map((row) => row.id);
    setOrder(JSON.stringify(moveWishlist(order, displayed, p.id, direction)));
    setSort("manual");
  };
  const perform = async (restore = false) => {
    if (lock.current || !user?.id) return;
    const owner = user.id,
      snapshot = restore ? [...undo] : [...(removePlan ?? [])];
    if (!snapshot.length) return;
    lock.current = true;
    setBusy(true);
    setActionError(false);
    setResult(null);
    try {
      const outcome = await runWishlistBatch(
        snapshot.map((row) => row.id),
        async (id) => {
          if (actor.current !== owner) throw Error("account_changed");
          try {
            await customFetch(
              `${BASE_URL}/api/wishlists${restore ? "" : "/" + id}`,
              {
                method: restore ? "POST" : "DELETE",
                ...(restore
                  ? {
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ programId: id }),
                    }
                  : {}),
              },
            );
          } catch (error) {
            // An earlier Undo or another tab may have restored the bookmark.
            // The legacy endpoint also uses 409 for other failures: verify ownership
            // through the self-scoped read before calling this a successful restore.
            if (
              restore &&
              (error as { status?: number }).status === 409 &&
              actor.current === owner
            ) {
              const saved = await customFetch<number[]>(
                `${BASE_URL}/api/wishlists`,
              );
              if (saved.includes(id)) return;
            }
            throw error;
          }
        },
      );
      if (actor.current !== owner) return;
      const succeeded = snapshot.filter((row) => outcome.done.includes(row.id));
      client.setQueryData<WishlistProgram[]>(
        ["wishlist-details", owner],
        (old) =>
          restore
            ? [
                ...(old ?? []),
                ...succeeded.filter(
                  (p) => !old?.some((row) => row.id === p.id),
                ),
              ]
            : (old ?? []).filter((row) => !outcome.done.includes(row.id)),
      );
      setUndo(
        restore
          ? snapshot.filter((row) => !outcome.done.includes(row.id))
          : succeeded,
      );
      setResult({
        done: outcome.done.length,
        failed: outcome.failed,
        pending: outcome.pending.length,
      });
      setRemovePlan(null);
      setSelection(new Set());
      await Promise.all([
        client.invalidateQueries({ queryKey: ["wishlist-details", owner] }),
        client.invalidateQueries({ queryKey: ["wishlists"] }),
      ]);
    } catch {
      if (actor.current === owner) setActionError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const exportSelected = () => {
    const url = URL.createObjectURL(
      new Blob(
        [
          wishlistCsv(
            rows.filter((p) => selected.includes(p.id)),
            today,
          ),
        ],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `wishlist-${today}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const actions = (p: WishlistProgram) => {
    const ids = filterWishlist(
        programs,
        search,
        country,
        "manual",
        order,
        lang,
        today,
      ).map((row) => row.id),
      index = ids.indexOf(p.id);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={busy}
            aria-label={`${t("common.actions")}: ${p.name}`}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => details(p)}>
            <ExternalLink className="me-2 size-4" />
            {t("studentWishlist.viewDetails")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index <= 0} onClick={() => move(p, -1)}>
            <ArrowUp className="me-2 size-4" />
            {t("columnSettings.moveUp")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index < 0 || index === ids.length - 1}
            onClick={() => move(p, 1)}
          >
            <ArrowDown className="me-2 size-4" />
            {t("columnSettings.moveDown")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive"
            onClick={() => setRemovePlan([p])}
          >
            <Trash2 className="me-2 size-4" />
            {t("studentWishlist.removeFromWishlist")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  const fee = (p: WishlistProgram) => {
    const amount = wishlistFee(p, today);
    return amount === null ? (
      <span className="text-xs text-muted-foreground">
        {t("studentWishlist.feeNotSpecified")}
      </span>
    ) : (
      <span className="font-semibold tabular-nums text-primary">
        {formatMoney(amount, p.currency ?? "USD")}
      </span>
    );
  };
  const picker = (p: WishlistProgram) => (
    <Checkbox
      checked={selected.includes(p.id)}
      disabled={busy}
      aria-label={`${t("wishlistManage.selectProgram")}: ${p.name}`}
      onCheckedChange={(value) => toggle(p.id, value === true)}
    />
  );
  return (
    <div className="w-full min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{t("studentWishlist.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              programs.length === 1
                ? "studentWishlist.subtitle"
                : "studentWishlist.subtitlePlural",
              { count: programs.length },
            )}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => navigate("/student/course-finder")}
        >
          {t("studentWishlist.browsePrograms")}
        </Button>
      </div>
      {query.isPending ? (
        <p role="status">{t("common.loading")}</p>
      ) : query.isError ? (
        <div role="alert" className="rounded-xl border p-4">
          {t("common.error")}{" "}
          <Button variant="outline" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : !programs.length ? (
        <div className="rounded-xl border bg-card p-10 text-center">
          <Heart className="mx-auto mb-3 size-10 text-muted-foreground" />
          <h2 className="font-semibold">{t("studentWishlist.empty")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("studentWishlist.emptyDesc")}
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-3 rounded-xl border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="min-w-40 flex-1 sm:max-w-sm"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t("common.search")}
                placeholder={t("common.search")}
                disabled={busy}
              />
              <select
                className="h-9 max-w-full rounded-md border bg-background px-3 text-sm"
                aria-label={t("common.country")}
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                disabled={busy}
              >
                <option value="all">{t("common.all")}</option>
                {[
                  ...new Set(
                    programs.map((p) => p.universityCountry).filter(Boolean),
                  ),
                ]
                  .sort()
                  .map((c) => (
                    <option key={c} value={c!}>
                      {c}
                    </option>
                  ))}
              </select>
              <select
                className="h-9 max-w-full rounded-md border bg-background px-3 text-sm"
                aria-label={t("staffCards.filters.sortBy")}
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                disabled={busy}
              >
                {(
                  [
                    "manual",
                    "name",
                    "university",
                    "country",
                    "feeAsc",
                    "feeDesc",
                  ] as const
                ).map((value) => (
                  <option key={value} value={value}>
                    {t(
                      value === "manual"
                        ? "wishlistManage.myOrder"
                        : value === "name"
                          ? "common.name"
                          : value === "university"
                            ? "common.university"
                            : value === "country"
                              ? "common.country"
                              : value === "feeAsc"
                                ? "wishlistManage.feeAsc"
                                : "wishlistManage.feeDesc",
                    )}
                  </option>
                ))}
              </select>
              <div
                className="inline-flex rounded-lg border p-0.5"
                role="group"
                aria-label={t("wishlistManage.view")}
              >
                <Button
                  size="icon"
                  variant={view === "list" ? "default" : "ghost"}
                  disabled={busy}
                  aria-label={t("wishlistManage.list")}
                  aria-pressed={view === "list"}
                  onClick={() => setView("list")}
                >
                  <List className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant={view === "kanban" ? "default" : "ghost"}
                  disabled={busy}
                  aria-label={t("wishlistManage.kanban")}
                  aria-pressed={view === "kanban"}
                  onClick={() => setView("kanban")}
                >
                  <LayoutGrid className="size-4" />
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("wishlistManage.orderHint")}
            </p>
            <div className="flex flex-wrap items-center gap-2 border-t pt-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={selectAll}
                  disabled={busy || !rows.length}
                  onCheckedChange={(value) =>
                    setSelection(new Set(value === true ? visibleIds : []))
                  }
                />
                {t("wishlistManage.selectPage")}
              </label>
              <span className="text-sm text-muted-foreground" role="status">
                {filtered.length} / {programs.length}
                {selected.length
                  ? ` · ${t("common.selectedCount", { n: selected.length })}`
                  : ""}
              </span>
              {!!selected.length && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={exportSelected}
                  >
                    <Download className="size-3.5" />
                    {t("wishlistManage.export")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() =>
                      setRemovePlan(rows.filter((p) => selected.includes(p.id)))
                    }
                  >
                    <Trash2 className="size-3.5" />
                    {t("studentWishlist.removeFromWishlist")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setSelection(new Set())}
                  >
                    <X className="size-3.5" />
                    {t("agentStudents.clearSelection")}
                  </Button>
                </>
              )}
            </div>
          </div>
          {!rows.length ? (
            <p className="rounded-xl border p-6 text-center text-muted-foreground">
              {t("common.noResults")}
            </p>
          ) : view !== "kanban" ? (
            <div className="overflow-hidden rounded-xl border bg-card">
              <Table className="min-w-[780px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10" />
                    <TableHead>{t("nav.programs")}</TableHead>
                    <TableHead>{t("common.university")}</TableHead>
                    <TableHead>{t("common.country")}</TableHead>
                    <TableHead>{t("courseFinderPage.language")}</TableHead>
                    <TableHead>{t("courseFinderPage.tuitionFee")}</TableHead>
                    <TableHead>{t("common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((p) => (
                    <TableRow
                      key={p.id}
                      data-state={
                        selected.includes(p.id) ? "selected" : undefined
                      }
                    >
                      <TableCell>{picker(p)}</TableCell>
                      <TableCell>
                        <button
                          className="text-start text-sm font-semibold hover:text-primary hover:underline"
                          onClick={() => details(p)}
                        >
                          {p.name}
                        </button>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {p.degree} {p.duration ? `· ${p.duration}` : ""}
                        </p>
                      </TableCell>
                      <TableCell className="max-w-60 text-sm">
                        {p.universityName}
                      </TableCell>
                      <TableCell>
                        {p.universityCountry}
                        <p className="text-xs text-muted-foreground">
                          {p.universityCity}
                        </p>
                      </TableCell>
                      <TableCell>{p.language}</TableCell>
                      <TableCell>{fee(p)}</TableCell>
                      <TableCell>{actions(p)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div
              className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-3"
              role="list"
              aria-label={t("wishlistManage.kanban")}
            >
              {rows.map((p) => (
                <article
                  role="listitem"
                  key={p.id}
                  className={`min-w-0 rounded-xl border bg-card p-4 shadow-sm ${selected.includes(p.id) ? "border-primary bg-primary/5" : ""}`}
                >
                  <div className="mb-3 flex items-start gap-3">
                    {picker(p)}
                    {p.universityLogo ? (
                      <img
                        src={p.universityLogo}
                        alt=""
                        className="size-9 shrink-0 rounded-lg border bg-white object-contain"
                      />
                    ) : (
                      <GraduationCap className="size-8 shrink-0 text-primary" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-muted-foreground">
                        {p.universityName}
                      </p>
                      <h2 className="mt-1 text-sm font-semibold">{p.name}</h2>
                    </div>
                    {actions(p)}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {p.degree && <Badge variant="secondary">{p.degree}</Badge>}
                    {p.language && (
                      <Badge variant="outline">
                        <Globe className="me-1 size-3" />
                        {p.language}
                      </Badge>
                    )}
                    {p.duration && (
                      <Badge variant="outline">
                        <Clock className="me-1 size-3" />
                        {p.duration}
                      </Badge>
                    )}
                    {p.universityCountry && (
                      <Badge variant="outline">
                        <MapPin className="me-1 size-3" />
                        {p.universityCountry}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                    {fee(p)}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => details(p)}
                    >
                      <ExternalLink className="size-3.5" />
                      {t("studentWishlist.viewDetails")}
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
          <TablePagination
            currentPage={safePage}
            totalItems={filtered.length}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            pageSizeOptions={[10, 25, 50, 100]}
          />
        </>
      )}
      {(result || actionError) && (
        <div
          role={actionError || result?.failed ? "alert" : "status"}
          className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/30 p-3 text-sm"
        >
          {actionError ? (
            t("common.error")
          ) : (
            <>
              <span>
                {t("common.done")}: {result!.done}
                {result?.failed
                  ? ` · ${t("common.error")}: ${programs.find((p) => p.id === result.failed)?.name ?? result.failed}`
                  : ""}
                {result?.pending
                  ? ` · ${t("common.pending")}: ${result.pending}`
                  : ""}
              </span>
            </>
          )}
          {!!undo.length && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void perform(true)}
            >
              <Undo2 className="size-3.5" />
              {t("wishlistManage.undo")} ({undo.length})
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={Boolean(removePlan)}
        onOpenChange={(open) => {
          if (!open && !busy) setRemovePlan(null);
        }}
      >
        <DialogContent
          className="sm:max-w-lg"
          onEscapeKeyDown={(event) => busy && event.preventDefault()}
          onInteractOutside={(event) => busy && event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{t("studentWishlist.removeFromWishlist")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("wishlistManage.removeConfirm", { n: removePlan?.length ?? 0 })}
          </p>
          <ul className="max-h-52 list-disc space-y-1 overflow-auto ps-5 text-sm">
            {removePlan?.map((p) => (
              <li key={p.id}>
                {p.name} · {p.universityName}
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setRemovePlan(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void perform()}
            >
              {t(busy ? "common.loading" : "common.remove")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
