import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  Heart,
  Clock,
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
  Info,
  Send,
  Building2,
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
import { ProgramCard, ProgramInfoDialog, UniversityInfoDialog, ApplyDialog, type Program, type PdfSettings } from "@/pages/staff/CourseFinder";
import { loadWishlistCatalog, wishlistCatalogRow } from "@/lib/wishlistCatalog";
import { resolveProposalBranding } from "@/lib/proposalBranding";
import { collectProposalStudyLevels, loadProposalDocumentRequirements } from "@/lib/proposalDocumentRequirements";
import { useResolveDocMeta } from "@/lib/programDocTypes";
import { translateUi } from "@/lib/ui-localization";
import { useToast } from "@/hooks/use-toast";
import {
  filterWishlist,
  moveWishlist,
  runWishlistBatch,
  wishlistOrder,
  type WishlistProgram,
  type WishlistSort,
} from "@/lib/studentWishlistView";

const BASE_URL = import.meta.env.VITE_API_URL || "";
export default function StudentWishlist() {
  const { user, isLoading } = useAuth();
  const { t } = useI18n();
  if (isLoading || !user) return <p role="status">{t("common.loading")}</p>;
  return <StudentWishlistContent key={user.id} userId={user.id} currentUser={user} />;
}

export function StudentWishlistContent({ userId, currentUser }: { userId: number; currentUser?: ReturnType<typeof useAuth>["user"] }) {
  const { t, lang } = useI18n(),
    user = { id: userId },
    client = useQueryClient();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const resolveDocMeta = useResolveDocMeta();
  const [pdfBusy, setPdfBusy] = useState(false);
  const pdfLock = useRef(false);
  const [infoProgram, setInfoProgram] = useState<Program | null>(null);
  const [universityProgram, setUniversityProgram] = useState<Program | null>(null);
  const [applyProgram, setApplyProgram] = useState<Program | null>(null);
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
  const loadCatalog = (ids: number[]) => loadWishlistCatalog(ids, id =>
    client.fetchQuery({
      queryKey: ["wishlist-catalog-program", userId, lang, id],
      queryFn: async () => (await customFetch<{ data: Program[] }>(`${BASE_URL}/api/course-finder?programId=${id}&limit=1&locale=${encodeURIComponent(lang)}`)).data[0] ?? null,
      staleTime: 60_000, retry: false,
    }).then(row => row ?? undefined),
  );
  const catalog = useQuery({
    queryKey: ["wishlist-catalog-page", userId, lang, visibleIds.join(",")],
    queryFn: () => loadCatalog(visibleIds),
    enabled: visibleIds.length > 0,
    retry: false,
  });
  const richRows = rows.map(p => wishlistCatalogRow(p, catalog.data?.find(row => row.id === p.id), today));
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
  const details = (p: WishlistProgram) => {
    const full = richRows.find(row => row.id === p.id);
    if (full) setInfoProgram(full);
  };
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
  const exportSelected = async () => {
    if (pdfLock.current || !selected.length) return;
    const owner = userId;
    const snapshot = rows.filter(p => selected.includes(p.id));
    pdfLock.current = true;
    setPdfBusy(true);
    try {
      const full = await loadCatalog(snapshot.map(p => p.id));
      if (full.length !== snapshot.length) throw Error(t("common.error"));
      const selectedPrograms = snapshot.map(p => wishlistCatalogRow(p, full.find(row => row.id === p.id), today));
      const settings = await client.fetchQuery<PdfSettings>({
        queryKey: ["wishlist-pdf-branding", owner], retry: false,
        queryFn: () => customFetch(`${BASE_URL}/api/settings/client`),
        staleTime: 60_000,
      });
      const branding = resolveProposalBranding("student", settings, undefined);
      const levels = collectProposalStudyLevels(selectedPrograms);
      if (!levels.length) throw Error(t("common.error"));
      const { documentRequirements } = await loadProposalDocumentRequirements({
        studyLevels: levels,
        fetchRequirements: level => customFetch(`${BASE_URL}/api/degrees/by-value/${encodeURIComponent(level)}/document-requirements`),
        resolveLabel: code => resolveDocMeta(code).label,
      });
      if (actor.current !== owner) return;
      const { generateProposalPdf } = await import("@/lib/generateProposalPdf");
      if (actor.current !== owner) return;
      await generateProposalPdf({
        programs: selectedPrograms, documentRequirements,
        logoDataUrl: `${BASE_URL}/api/settings/branding/logo?variant=pdf`,
        companyName: branding.companyName, companyEmail: branding.companyEmail,
        companyPhone: branding.companyPhone,
        companyWebsite: branding.companyWebsite || window.location.origin,
        showCommission: false, hideServiceFee: true,
        primaryColor: settings.pdfPrimaryColor || settings.themePrimary,
        secondaryColor: settings.themeSecondary || settings.themePrimary,
        accentColor: settings.pdfAccentColor || settings.themeAccent,
        successColor: settings.themeSuccess,
      });
      if (actor.current === owner) toast({ title: t("courseFinderPage.pdfGenerated"), description: t("courseFinderPage.proposalDownloaded", { n: snapshot.length }) });
    } catch {
      if (actor.current === owner) toast({ title: t("courseFinderPage.pdfGenerationFailed"), description: t("common.error"), variant: "destructive" });
    } finally {
      pdfLock.current = false;
      if (actor.current === owner) setPdfBusy(false);
    }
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
                    disabled={busy || pdfBusy}
                    onClick={() => void exportSelected()}
                  >
                    <Download className="size-3.5" />
                    {pdfBusy ? t("common.loading") : `${translateUi(lang, "Download Proposal (")}${selected.length})`}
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
          {catalog.isError && <div role="alert" className="flex items-center gap-2 rounded-xl border p-3 text-sm">{t("common.error")} <Button variant="outline" size="sm" onClick={() => void catalog.refetch()}>{t("common.retry")}</Button></div>}
          {catalog.isFetching && <p role="status" className="text-xs text-muted-foreground">{t("common.loading")}</p>}
          {!rows.length ? (
            <p className="rounded-xl border p-6 text-center text-muted-foreground">
              {t("common.noResults")}
            </p>
          ) : view !== "kanban" ? (
            <div className="overflow-hidden rounded-2xl border bg-card">
              <Table className="min-w-[1100px] text-sm">
                <TableHeader className="bg-muted/30">
                  <TableRow>
                    <TableHead className="w-10 text-end">{t("common.actions")}</TableHead>
                    <TableHead className="min-w-[250px]">{t("nav.programs")}</TableHead>
                    <TableHead className="min-w-[160px]">{t("common.university")}</TableHead>
                    <TableHead>{t("courseFinderPage.degree")}</TableHead>
                    <TableHead>{t("common.country")}</TableHead>
                    <TableHead>{t("courseFinderPage.language")}</TableHead>
                    <TableHead className="text-end">{t("courseFinderPage.tuitionFee")}</TableHead>
                    <TableHead>{t("courseFinderPage.intakes")}</TableHead>
                    <TableHead>{t("common.status")}</TableHead>
                    <TableHead className="text-center">{t("common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {richRows.map(p => <TableRow key={p.id} data-state={selected.includes(p.id) ? "selected" : undefined}>
                    <TableCell className="p-3">{picker(p)}</TableCell>
                    <TableCell className="p-3">
                      <button className="flex items-center gap-3 text-start" onClick={() => setInfoProgram(p)}>
                        <span className="size-9 shrink-0 rounded-xl border border-border/60 bg-background flex items-center justify-center overflow-hidden">
                          {p.universityLogoUrl ? <img src={p.universityLogoUrl} alt="" loading="lazy" className="size-full object-contain p-0.5" /> : <Building2 className="size-4 text-muted-foreground" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block max-w-[220px] truncate font-semibold text-foreground hover:text-primary">{p.name}</span>
                          {p.duration && <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground"><Clock className="size-3" />{p.duration}</span>}
                        </span>
                      </button>
                    </TableCell>
                    <TableCell className="p-3"><button onClick={() => setUniversityProgram(p)} className="block max-w-[150px] truncate text-start hover:text-primary hover:underline">{p.universityName}</button></TableCell>
                    <TableCell className="p-3">{p.degree && <Badge className="rounded-full border-0 bg-primary/10 text-primary text-[10px]">{p.degree}</Badge>}</TableCell>
                    <TableCell className="p-3">{p.universityCountry || "—"}<span className="block text-xs text-muted-foreground">{p.universityCity}</span></TableCell>
                    <TableCell className="p-3">{p.language || "—"}</TableCell>
                    <TableCell className="p-3 text-end">
                      {p.discountedFee != null && p.tuitionFee != null && p.discountedFee < p.tuitionFee && <span className="block text-xs text-muted-foreground line-through">{formatMoney(p.tuitionFee,p.currency ?? "USD")}</span>}
                      <span className="font-semibold tabular-nums">{p.discountedFee != null || p.tuitionFee != null ? formatMoney(p.discountedFee ?? p.tuitionFee!,p.currency ?? "USD") : "—"}</span>
                      {p.enrollmentFee != null && p.enrollmentFee > 0 && <span className="mt-1 block text-[10px] text-muted-foreground">{t("catalogPage.enrollmentFee")}: {formatMoney(p.enrollmentFee,p.currency ?? "USD")}</span>}
                    </TableCell>
                    <TableCell className="p-3"><div className="flex flex-wrap gap-1">{p.intakes ? p.intakes.split(",").map(value => <Badge key={value} variant="outline" className="rounded-full text-[10px]">{value.trim()}</Badge>) : "—"}</div></TableCell>
                    <TableCell className="p-3">{p.universityStatus ? <span className="flex items-center gap-1.5 text-[11px]"><span className={`size-2 rounded-full ${p.universityStatus === "open" ? "bg-emerald-500" : "bg-amber-500"}`} />{p.universityStatus === "open" ? translateUi(lang, "Open") : translateUi(lang, "Closed")}</span> : "—"}</TableCell>
                    <TableCell className="p-3"><div className="flex items-center justify-center gap-1">
                      <Button variant="ghost" size="icon" aria-label={`${t("studentWishlist.viewDetails")}: ${p.name}`} onClick={() => setInfoProgram(p)}><Info className="size-3.5" /></Button>
                      <Button variant="ghost" size="icon" aria-label={`${t("courseFinderPage.apply")}: ${p.name}`} onClick={() => setApplyProgram(p)}><Send className="size-3.5 text-primary" /></Button>
                      {actions(p)}
                    </div></TableCell>
                  </TableRow>)}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5" role="list" aria-label={t("wishlistManage.kanban")}>
              {richRows.map(p => <div key={p.id} role="listitem" className="min-w-0">
                <ProgramCard program={p} showCommission={false} showServiceFee={false} showWishlist={false}
                  isWishlisted={true} onToggleWishlist={() => setRemovePlan(rows.filter(row => row.id === p.id))}
                  isSelected={selected.includes(p.id)} onToggleSelect={() => !busy && toggle(p.id, !selected.includes(p.id))}
                  selectionLabel={`${t("wishlistManage.selectProgram")}: ${p.name}`}
                  onInfo={() => setInfoProgram(p)} onUniversityClick={() => setUniversityProgram(p)}
                  onApply={() => setApplyProgram(p)} extraActions={actions(rows.find(row => row.id === p.id)!)} />
              </div>)}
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
      {infoProgram && <ProgramInfoDialog program={infoProgram} onClose={() => setInfoProgram(null)} showCommission={false} showServiceFee={false} showApplicationFee={false} />}
      {universityProgram && <UniversityInfoDialog program={universityProgram} onClose={() => setUniversityProgram(null)} />}
      {applyProgram && <ApplyDialog program={applyProgram} onClose={() => setApplyProgram(null)} currentUser={currentUser ?? {id: userId, role: "student"}} hideServiceFee={true} showCommission={false} />}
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
