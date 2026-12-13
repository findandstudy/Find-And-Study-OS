import { useAppDialogs } from "@/components/AppDialogsProvider";
import { translateUi } from "@/lib/ui-localization";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ArrowDown, ArrowUp, Braces, Database, Eye, EyeOff, LayoutTemplate, Lightbulb, LockKeyhole, Search, Sparkles } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { parseDetailContent, type DetailContent } from "@/lib/website/detailContentContract";
import { DETAIL_TEMPLATE_VARIABLES, parseDetailLayout, type DetailLayout } from "@/lib/website/detailLayoutContract";
import { LANGUAGE_META, SUPPORTED_LANGUAGES, type Language } from "@/lib/i18n";
import { detailTemplateLabel } from "./detailTemplateLabels";
import { DetailSectionAppearanceFields } from "./DetailSectionAppearanceFields";
import DetailFullPreview from "./DetailFullPreview";
import { installPageEditorNavigationGuard, supportsPageEditorHistoryGuard } from "./pageEditorNavigationGuard";
import { DETAIL_VARIABLE_GROUP_TR, detailVariableGroup, detailVariableHelp, detailVariableLabel } from "./detailVariableLabels";
import { translateStructuredDraft } from "./adminAiTranslation";
import { AiWritingAssistant } from "./AiWritingAssistant";
type Entry = { pageId: number | null; digest: string | null; updatedAt: string | null; status: string; layout: DetailLayout };
type Edit = { layout: DetailLayout; expectedUpdatedAt: string | null };
type PreviewItem = { kind: "country" | "city" | "university" | "program"; sourceId: number; title: string; canonicalPath: string | null; sourceEditPath: string; locale: string; visible: boolean };
type PreviewInventory = { items: PreviewItem[]; pagination: { total: number } };
type PreviewContent = { content: DetailContent; published: DetailContent | null };
export type DetailTemplatesHandle = { requestLeave: (action: () => void) => void };

const linesToList = (value: string) => [...new Set(value.split(/\r?\n/).map(item => item.trim()).filter(Boolean))].slice(0, 80);
const listToLines = (value: string[]) => value.join("\n");
const replacementsToText = (value: Record<string, string>) => Object.entries(value).map(([source, target]) => `${source} => ${target}`).join("\n");
const textToReplacements = (value: string) => Object.fromEntries(value.split(/\r?\n/).flatMap(line => {
  const [source, ...targetParts] = line.split("=>");
  const target = targetParts.join("=>").trim();
  return source?.trim() && target ? [[source.trim(), target]] : [];
}).slice(0, 80));

const DetailTemplates = forwardRef<DetailTemplatesHandle>(function DetailTemplates(_props, ref) {
  const { confirmAction } = useAppDialogs();
  const { lang, t } = useI18n();
  const copy = (en: string, tr: string) => translateUi(lang, en, tr);
  const label = (key: string) => detailTemplateLabel(key, lang);
  const client = useQueryClient();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [selected, setSelected] = useState<number[]>([]);
  const [approved, setApproved] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ run: () => void } | null>(null);
  const [notice, setNotice] = useState("");
  const [reloadError, setReloadError] = useState(false);
  const [editingKind, setEditingKind] = useState<DetailLayout["kind"] | null>(null);
  const [selectedSection, setSelectedSection] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"sections" | "editor" | "preview">("sections");
  const [previewLocale, setPreviewLocale] = useState<Language>(() => SUPPORTED_LANGUAGES.includes(lang as Language) ? lang as Language : "en");
  const [previewSearchInput, setPreviewSearchInput] = useState("");
  const [previewSearch, setPreviewSearch] = useState("");
  const [previewSourceId, setPreviewSourceId] = useState("");
  const [, setTemplatePreviewReady] = useState(false);
  const [selectedVariable, setSelectedVariable] = useState("");
  const [variableSearch, setVariableSearch] = useState("");
  const [translationBusy, setTranslationBusy] = useState(false);
  const [replacementDraft, setReplacementDraft] = useState("");
  const titleCopyRef = useRef<HTMLInputElement | null>(null);
  const bodyCopyRef = useRef<HTMLTextAreaElement | null>(null);
  const confirmationOpener = useRef<HTMLElement | null>(null);
  const query = useQuery<Entry[]>({
    queryKey: ["detail-layouts"],
    queryFn: async ({ signal }) => {
      const entries = await customFetch<Entry[]>("/api/website/detail-layouts", { signal });
      return entries.map(entry => {
        const layout = parseDetailLayout(entry.layout);
        if (!layout) throw new Error("Invalid shared detail template");
        return { ...entry, layout };
      });
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const inventoryKind = editingKind === "destination" ? "country" : editingKind;
  const previewInventory = useQuery<PreviewInventory>({
    queryKey: ["detail-template-preview-inventory", inventoryKind, previewLocale, previewSearch],
    enabled: !!inventoryKind,
    queryFn: ({ signal }) => customFetch(`/api/website/catalog-pages?${new URLSearchParams({ kind: inventoryKind!, locale: previewLocale, q: previewSearch, sort: "title_asc", page: "1", pageSize: "25" })}`, { signal, cache: "no-store" }),
    refetchOnWindowFocus: false,
  });
  const previewItems = useMemo(() => (previewInventory.data?.items ?? []).filter(item => item.visible && !!item.canonicalPath), [previewInventory.data]);
  const previewItem = previewItems.find(item => String(item.sourceId) === previewSourceId) ?? null;
  const previewContent = useQuery<PreviewContent>({
    queryKey: ["detail-template-preview-content", editingKind, previewSourceId, previewLocale],
    enabled: !!editingKind && !!previewItem,
    queryFn: ({ signal }) => customFetch(`/api/website/detail-content?${new URLSearchParams({ kind: editingKind!, entityId: previewSourceId, locale: previewLocale })}`, { signal, cache: "no-store" }),
    refetchOnWindowFocus: false,
  });
  useEffect(() => { const timer = setTimeout(() => setPreviewSearch(previewSearchInput.trim()), 250); return () => clearTimeout(timer); }, [previewSearchInput]);
  useEffect(() => {
    if (!editingKind) return;
    setPreviewSourceId(current => previewItems.some(item => String(item.sourceId) === current) ? current : previewItems[0] ? String(previewItems[0].sourceId) : "");
  }, [editingKind, previewLocale, previewSearch, previewItems]);
  const save = useMutation({ mutationFn: ({ entry, edit }: { entry: Entry; edit?: Edit }) => customFetch("/api/website/detail-layouts/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedUpdatedAt: edit ? edit.expectedUpdatedAt : entry.updatedAt, layout: edit?.layout ?? entry.layout }) }), onSuccess: async (_result, { entry }) => {
    setApproved(false); setSelected([]);
    setEdits(old => { const next = { ...old }; delete next[entry.layout.kind]; return next; });
    await client.invalidateQueries({ queryKey: ["detail-layouts"] });
  } });
  const publish = useMutation({ mutationFn: () => customFetch("/api/website/detail-layouts/publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved, selections: query.data?.filter(e => e.pageId && selected.includes(e.pageId)).map(e => ({ pageId: e.pageId, digest: e.digest })) }) }), onSuccess: async () => {
    setApproved(false); setSelected([]);
    await client.invalidateQueries({ queryKey: ["detail-layouts"] });
  } });
  const busy = save.isPending || publish.isPending || translationBusy;
  const dirty = Object.keys(edits).length > 0;
  const navigationState = useRef({ dirty, busy, message: "" });
  navigationState.current = { dirty, busy, message: copy("Discard unsaved layout changes and leave this page?", "Kaydedilmemiş şablon değişikliklerini silip bu sayfadan ayrılmak istiyor musunuz?") };
  useEffect(() => installPageEditorNavigationGuard(window,
    () => navigationState.current.dirty,
    () => confirmAction(navigationState.current.message, { destructive: true }),
    () => navigationState.current.busy,
  ), [confirmAction]);
  const requestAction = (run: () => void) => {
    if (busy || query.isFetching) {
      setNotice(copy("Wait until the current operation finishes before leaving or reloading.", "Ayrılmadan veya yenilemeden önce devam eden işlemin tamamlanmasını bekleyin."));
      return;
    }
    if (pendingAction) return;
    if (!dirty) { run(); return; }
    confirmationOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPendingAction({ run });
  };
  useImperativeHandle(ref, () => ({ requestLeave: action => requestAction(() => {
    navigationState.current.dirty = false;
    setEdits({}); setSelected([]); setApproved(false); action();
  }) }));
  const reload = async () => {
    setReloadError(false); setNotice("");
    const result = await query.refetch();
    if (result.isError) { setReloadError(true); return; }
    setEdits({}); setSelected([]); setApproved(false); save.reset(); publish.reset();
  };
  const change = (entry: Entry, layout: DetailLayout) => {
    if (busy || query.isFetching) return;
    setApproved(false); setSelected([]); setNotice(""); save.reset(); publish.reset();
    setEdits(old => {
      const next = { ...old };
      const unchanged = layout.sections.join() === entry.layout.sections.join()
        && [...layout.hidden].sort().join() === [...entry.layout.hidden].sort().join()
        && JSON.stringify(layout.presentation) === JSON.stringify(entry.layout.presentation)
        && JSON.stringify(layout.copy) === JSON.stringify(entry.layout.copy)
        && JSON.stringify(layout.generation) === JSON.stringify(entry.layout.generation)
        && JSON.stringify(layout.contentPolicy) === JSON.stringify(entry.layout.contentPolicy);
      if (unchanged) delete next[layout.kind];
      else next[layout.kind] = { layout, expectedUpdatedAt: old[layout.kind] ? old[layout.kind].expectedUpdatedAt : entry.updatedAt };
      return next;
    });
  };
  const openEditor = (entry: Entry) => {
    const layout = edits[entry.layout.kind]?.layout ?? entry.layout;
    setReplacementDraft(replacementsToText(layout.contentPolicy.preferredReplacements));
    setEditingKind(layout.kind); setSelectedSection(layout.sections[0] ?? null); setMobilePane("sections");
  };
  const closeEditor = () => setEditingKind(null);
  const editingEntry = query.data?.find(entry => entry.layout.kind === editingKind) ?? null;
  const editingLayout = editingEntry ? edits[editingEntry.layout.kind]?.layout ?? editingEntry.layout : null;
  const editingLayoutValid = editingLayout ? !!parseDetailLayout(editingLayout) : false;
  const selectedIndex = editingLayout && selectedSection ? editingLayout.sections.indexOf(selectedSection) : -1;
  const selectedLocked = selectedSection ? ["hero", "navigation", "overview"].includes(selectedSection) : false;
  const availableVariables = editingLayout ? DETAIL_TEMPLATE_VARIABLES[editingLayout.kind] : [];
  const visibleVariables = availableVariables.filter(item => {
    const query = variableSearch.trim().toLocaleLowerCase(lang);
    if (!query) return true;
    return [detailVariableLabel(item, lang), detailVariableGroup(item, lang), item.key].some(value => value.toLocaleLowerCase(lang).includes(query));
  });
  const variableGroups = [...new Set(visibleVariables.map(item => item.group))];
  const selectedVariableMeta = availableVariables.find(item => item.key === selectedVariable) ?? null;
  useEffect(() => {
    setSelectedVariable(current => availableVariables.some(item => item.key === current) ? current : availableVariables[0]?.key ?? "");
    setVariableSearch("");
  }, [editingKind]);
  const updateSelectedCopy = (field: "title" | "body", value: string) => {
    if (!editingEntry || !editingLayout || !selectedSection) return;
    const localeCopy = { ...(editingLayout.copy[previewLocale] ?? {}) };
    const sectionCopy = { ...(localeCopy[selectedSection] ?? {}) };
    if (value.trim()) sectionCopy[field] = value; else delete sectionCopy[field];
    if (Object.keys(sectionCopy).length) localeCopy[selectedSection] = sectionCopy; else delete localeCopy[selectedSection];
    const nextCopy = { ...editingLayout.copy };
    if (Object.keys(localeCopy).length) nextCopy[previewLocale] = localeCopy; else delete nextCopy[previewLocale];
    change(editingEntry, { ...editingLayout, copy: nextCopy });
  };
  const updateSelectedGeneration = (next: Partial<{ enabled: boolean; instruction: string }>) => {
    if (!editingEntry || !editingLayout || !selectedSection) return;
    const current = editingLayout.generation[selectedSection];
    change(editingEntry, { ...editingLayout, generation: { ...editingLayout.generation, [selectedSection]: { ...current, ...next } } });
  };
  const updateContentPolicy = (next: Partial<DetailLayout["contentPolicy"]>) => {
    if (!editingEntry || !editingLayout) return;
    change(editingEntry, { ...editingLayout, contentPolicy: { ...editingLayout.contentPolicy, ...next } });
  };
  const insertSelectedVariable = (field: "title" | "body") => {
    if (!editingLayout || !selectedSection || !selectedVariable) return;
    const element = field === "title" ? titleCopyRef.current : bodyCopyRef.current;
    const current = editingLayout.copy[previewLocale]?.[selectedSection]?.[field] ?? "";
    const start = element?.selectionStart ?? current.length;
    const end = element?.selectionEnd ?? start;
    const token = `{{${selectedVariable}}}`;
    updateSelectedCopy(field, `${current.slice(0, start)}${token}${current.slice(end)}`);
    requestAnimationFrame(() => {
      const next = field === "title" ? titleCopyRef.current : bodyCopyRef.current;
      next?.focus();
      next?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const generateTemplateTranslation = async () => {
    if (!editingEntry || !editingLayout || previewLocale === "en" || translationBusy) return;
    const englishCopy = editingLayout.copy.en ?? {};
    if (!Object.keys(englishCopy).length) {
      setNotice(copy("Add the English shared section text before generating another language.", "Başka bir dil oluşturmadan önce İngilizce ortak bölüm metinlerini ekleyin."));
      return;
    }
    if (Object.keys(editingLayout.copy[previewLocale] ?? {}).length && !(await confirmAction(copy("Replace this language's current template text with a new AI draft?", "Bu dildeki mevcut şablon metinleri yeni AI taslağıyla değiştirilsin mi?")))) return;
    setTranslationBusy(true);
    setNotice("");
    try {
      const translated = await translateStructuredDraft(englishCopy, previewLocale, "en", JSON.stringify({
        direction: editingLayout.contentPolicy.direction,
        tone: editingLayout.contentPolicy.tone,
        style: editingLayout.contentPolicy.style,
        phrasesToAvoid: editingLayout.contentPolicy.prohibitedPhrases,
        preferredWording: editingLayout.contentPolicy.preferredReplacements,
        preferredOrganizations: editingLayout.contentPolicy.preferredOrganizations,
        translationInstruction: editingLayout.contentPolicy.translationInstruction,
      }));
      change(editingEntry, { ...editingLayout, copy: { ...editingLayout.copy, [previewLocale]: translated } });
      setNotice(copy("AI translation draft created. Review it in the real-page preview, then save the template draft.", "AI çeviri taslağı oluşturuldu. Gerçek sayfa önizlemesinde kontrol edip şablon taslağını kaydedin."));
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : copy("Translation could not be created; existing template text was preserved.", "Çeviri oluşturulamadı; mevcut şablon metinleri korundu."));
    } finally {
      setTranslationBusy(false);
    }
  };
  const moveSelected = (by: -1 | 1) => {
    if (!editingEntry || !editingLayout || selectedIndex < 0) return;
    const target = selectedIndex + by;
    const fixedPrefix = editingLayout.sections.includes("navigation") ? 3 : 2;
    if (target < fixedPrefix || target >= editingLayout.sections.length) return;
    const sections = [...editingLayout.sections];
    [sections[selectedIndex], sections[target]] = [sections[target], sections[selectedIndex]];
    change(editingEntry, { ...editingLayout, sections });
  };
  const checkedPreviewContent = useMemo(() => {
    const parsed = previewContent.data ? parseDetailContent(previewContent.data.content) : null;
    return parsed && parsed.kind === editingKind && String(parsed.entityId) === previewSourceId && parsed.locale === previewLocale ? parsed : null;
  }, [previewContent.data, editingKind, previewSourceId, previewLocale]);
  const onTemplatePreviewReady = useCallback((ready: boolean) => setTemplatePreviewReady(ready), []);
  return <section className="space-y-4 rounded-xl border p-4" aria-labelledby="detail-templates-title" aria-busy={busy}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="detail-templates-title" className="text-xl font-semibold">{copy("Shared detail templates", "Ortak detay şablonları")}</h2>
      <Button variant="outline" disabled={busy || query.isFetching} onClick={() => requestAction(() => void reload())}>{copy("Reload drafts", "Taslakları yenile")}</Button>
    </div>
    <p className="text-sm text-muted-foreground">{copy("Layouts reuse current catalogue data, SEO and Apply. Save a draft, then publish the exact saved version when it is ready. No catalogue records are published by this action.", "Şablonlar mevcut katalog verilerini, SEO ve başvuru akışını kullanır. Taslağı kaydedin; hazır olduğunda kaydedilmiş sürümü doğrudan yayınlayın. Bu işlem katalog kayıtlarını yayınlamaz.")}</p>
    <p className="text-sm text-muted-foreground">{copy("Hero, page navigation and overview are required. Other sections can be hidden, reordered and given shared presentation defaults; they appear on public pages only when content is available.", "Üst bölüm, bölüm gezinmesi ve genel bakış zorunludur. Diğer bölümler gizlenebilir, sıralanabilir ve ortak görünüm varsayılanları alabilir; halka açık sayfalarda yalnız içerik varsa görünür.")}</p>
    {busy ? <p role="status">{save.isPending ? copy("Saving layout draft…", "Şablon taslağı kaydediliyor…") : copy("Publishing approved layouts…", "Onaylanan şablonlar yayınlanıyor…")}</p>
      : dirty && <p role="status">{copy("You have unsaved layout changes.", "Kaydedilmemiş şablon değişiklikleriniz var.")}</p>}
    {(dirty || busy) && typeof window !== "undefined" && !supportsPageEditorHistoryGuard(window) && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{copy("This browser cannot reliably protect unsaved changes when using Back or Forward. Save your changes before using browser history.", "Bu tarayıcıda Geri/İleri düğmeleri kaydedilmemiş değişiklikleri güvenilir biçimde koruyamaz. Tarayıcı geçmişini kullanmadan önce değişikliklerinizi kaydedin.")}</p>}
    {notice && <p role="status">{notice}</p>}
    {query.isLoading && <p role="status">{copy("Loading templates…", "Şablonlar yükleniyor…")}</p>}
    {(query.isError || reloadError) && <p role="alert">{copy("Could not load templates. Your local edits are preserved.", "Şablonlar yüklenemedi. Yerel düzenlemeleriniz korunuyor.")} <Button variant="outline" disabled={busy || query.isFetching} onClick={() => requestAction(() => void reload())}>{t("common.retry")}</Button></p>}
    <div className="grid gap-4 md:grid-cols-2">{query.data?.map(entry => {
      const layout = edits[entry.layout.kind]?.layout ?? entry.layout;
      const visible = layout.sections.filter(section => !layout.hidden.includes(section));
      return <fieldset key={layout.kind} disabled={busy || query.isFetching} className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
        <legend className="px-2 font-semibold">{label(layout.kind)}</legend>
        <div className="flex items-center justify-between gap-3"><div><Badge variant={entry.status === "published" ? "default" : "secondary"}>{label(entry.status)}</Badge><p className="mt-2 text-sm text-muted-foreground">{visible.length}/{layout.sections.length} {copy("sections visible", "bölüm görünür")}</p></div><LayoutTemplate className="h-8 w-8 text-primary" /></div>
        <div className="flex flex-wrap gap-1">{visible.slice(0, 6).map(section => <Badge variant="outline" key={section}>{label(section)}</Badge>)}{visible.length > 6 && <Badge variant="outline">+{visible.length - 6}</Badge>}</div>
        <Button className="w-full" onClick={() => openEditor(entry)}>{copy("Edit template", "Şablonu düzenle")}</Button>
        {entry.pageId && entry.status === "draft" && !dirty && <label className="flex gap-2 text-sm"><input type="checkbox" checked={selected.includes(entry.pageId)} onChange={e => { setApproved(false); setSelected(old => e.target.checked ? [...old, entry.pageId!] : old.filter(id => id !== entry.pageId)); }} />{copy("Include saved draft in publication", "Kaydedilmiş taslağı yayına dahil et")}</label>}
      </fieldset>;
    })}</div>
    <Dialog open={!!editingEntry && !!editingLayout} onOpenChange={open => { if (!open) closeEditor(); }}>
      <DialogContent className="flex h-[96dvh] max-h-[96dvh] w-[calc(100%_-_1rem)] max-w-[1500px] flex-col gap-0 overflow-hidden p-0">
        {editingEntry && editingLayout && <>
          <DialogHeader className="shrink-0 border-b bg-card px-4 py-3 pe-12 text-start"><div className="flex flex-wrap items-center justify-between gap-3"><div><DialogTitle>{copy("Shared detail template", "Ortak detay şablonu")} · {label(editingLayout.kind)}</DialogTitle><p className="mt-1 text-xs text-muted-foreground">{copy("Controls shared section order, visibility, presentation and language defaults. Record-specific content stays in each page editor.", "Ortak bölüm sırasını, görünürlüğünü, görünümünü ve dil varsayılanlarını yönetir. Kayda özel içerik her sayfanın kendi editöründe kalır.")}</p></div><div className="flex gap-2"><Button variant="outline" onClick={closeEditor}>{copy("Back", "Geri")}</Button><Button disabled={!edits[editingLayout.kind] || !editingLayoutValid || busy || query.isFetching} onClick={() => { setNotice(""); setReloadError(false); save.mutate({ entry: editingEntry, edit: edits[editingLayout.kind] }); }}>{copy("Save template draft", "Şablon taslağını kaydet")}</Button></div></div></DialogHeader>
          <div className="grid w-full shrink-0 grid-cols-3 gap-2 border-b p-2 lg:hidden">{(["sections", "editor", "preview"] as const).map(pane => <Button key={pane} className="min-w-0 px-2" size="sm" variant={mobilePane === pane ? "default" : "outline"} onClick={() => setMobilePane(pane)}>{pane === "sections" ? copy("Sections", "Bölümler") : pane === "editor" ? copy("Edit section", "Bölümü düzenle") : copy("Preview", "Önizleme")}</Button>)}</div>
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <aside className={`${mobilePane === "sections" ? "flex" : "hidden"} w-full shrink-0 flex-col border-e bg-card lg:flex lg:w-72`}><div className="border-b p-3"><h3 className="text-xs font-bold uppercase text-muted-foreground">{copy("Template sections", "Şablon bölümleri")}</h3><p className="mt-1 text-xs text-muted-foreground">{copy("Select a section to configure it.", "Ayarlamak için bir bölüm seçin.")}</p></div><div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">{editingLayout.sections.map((section, index) => {
              const hidden = editingLayout.hidden.includes(section); const locked = ["hero", "navigation", "overview"].includes(section);
              return <button type="button" key={section} onClick={() => { setSelectedSection(section); setMobilePane("editor"); }} className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-start ${selectedSection === section ? "border-primary bg-primary/10" : "border-transparent hover:bg-muted"}`}><span className="w-5 text-xs text-muted-foreground">{index + 1}.</span>{locked ? <LockKeyhole className="h-4 w-4 text-muted-foreground" /> : hidden ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4 text-emerald-600" />}<span className="min-w-0 flex-1 truncate text-sm font-medium">{label(section)}</span></button>;
            })}</div></aside>
            <section className={`${mobilePane === "editor" ? "flex" : "hidden"} w-full shrink-0 flex-col border-e bg-background lg:flex lg:w-[440px]`}>
              <div className="border-b p-3"><h3 className="text-xs font-bold uppercase text-muted-foreground">{copy("Edit section", "Bölümü düzenle")}</h3></div>
              <div className="min-h-0 flex-1 overflow-y-auto p-5">{selectedSection && selectedIndex >= 0 ? <div className="space-y-5">
                <div><p className="text-xs text-muted-foreground">{copy("Selected section", "Seçili bölüm")}</p><h4 className="mt-1 text-xl font-semibold">{label(selectedSection)}</h4></div>
                <div className="space-y-4 rounded-xl border border-violet-200 bg-violet-50/40 p-4 dark:border-violet-900 dark:bg-violet-950/20">
                  <div><h5 className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-violet-600" />{copy("Template-wide content direction", "Şablon geneli içerik yönü")}</h5><p className="mt-1 text-xs text-muted-foreground">{copy("These preferences guide AI writing and translation for every section and language generated from this template. They do not block publication or replace verified catalogue facts.", "Bu tercihler, bu şablondan üretilen tüm bölüm ve dillerde AI yazımını ve çeviriyi yönlendirir. Yayını engellemez ve doğrulanmış katalog bilgilerinin yerini almaz.")}</p></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-direction">{copy("Overall direction", "Genel metin yönü")}</Label><Textarea id="template-policy-direction" rows={4} maxLength={3000} value={editingLayout.contentPolicy.direction} onChange={event => updateContentPolicy({ direction: event.target.value })} placeholder={copy("Example: Keep the country guide destination-first and decision-oriented.", "Örnek: Ülke rehberini destinasyon odaklı ve karar vermeye yardımcı tut.")} /></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-tone">{copy("Tone", "Metin tonu")}</Label><Input id="template-policy-tone" maxLength={600} value={editingLayout.contentPolicy.tone} onChange={event => updateContentPolicy({ tone: event.target.value })} placeholder={copy("Clear, expert and reassuring", "Açık, uzman ve güven veren")} /></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-style">{copy("Writing style", "Yazım tarzı")}</Label><Textarea id="template-policy-style" rows={3} maxLength={1200} value={editingLayout.contentPolicy.style} onChange={event => updateContentPolicy({ style: event.target.value })} placeholder={copy("Example: Use short paragraphs, practical comparisons and natural headings.", "Örnek: Kısa paragraflar, pratik karşılaştırmalar ve doğal başlıklar kullan.")} /></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-prohibited">{copy("Phrases to avoid", "Kaçınılacak ifadeler")}</Label><Textarea id="template-policy-prohibited" rows={4} maxLength={12880} value={listToLines(editingLayout.contentPolicy.prohibitedPhrases)} onChange={event => updateContentPolicy({ prohibitedPhrases: linesToList(event.target.value) })} placeholder={copy("One phrase per line", "Her satıra bir ifade")} /><p className="text-xs text-muted-foreground">{copy("Prompt guidance only; no publication audit is added.", "Yalnız AI yönlendirmesidir; yayın denetimi eklenmez.")}</p></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-replacements">{copy("Preferred wording", "Tercih edilen karşılıklar")}</Label><Textarea id="template-policy-replacements" rows={4} maxLength={25800} value={replacementDraft} onChange={event => setReplacementDraft(event.target.value)} onBlur={() => updateContentPolicy({ preferredReplacements: textToReplacements(replacementDraft) })} placeholder={copy("Study in Türkiye => official study information resources", "Study in Türkiye => resmî eğitim bilgi kaynakları")} /><p className="text-xs text-muted-foreground">{copy("Write one source => preferred form per line.", "Her satıra eski ifade => tercih edilen ifade yazın.")}</p></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-organizations">{copy("Preferred organisations or companies", "Adı tercih edilen kurum veya firmalar")}</Label><Textarea id="template-policy-organizations" rows={4} maxLength={12880} value={listToLines(editingLayout.contentPolicy.preferredOrganizations)} onChange={event => updateContentPolicy({ preferredOrganizations: linesToList(event.target.value) })} placeholder={copy("One verified organisation per line", "Her satıra doğrulanmış bir kurum veya firma")} /><p className="text-xs text-muted-foreground">{copy("AI may name these only when the page's verified sources support them.", "AI bu adları yalnız sayfanın doğrulanmış kaynakları destekliyorsa kullanabilir.")}</p></div>
                  <div className="space-y-1.5"><Label htmlFor="template-policy-translation">{copy("Translation direction", "Çeviri yönlendirmesi")}</Label><Textarea id="template-policy-translation" rows={3} maxLength={1600} value={editingLayout.contentPolicy.translationInstruction} onChange={event => updateContentPolicy({ translationInstruction: event.target.value })} placeholder={copy("Example: Localise generic institution and programme terms naturally; preserve verified brand identity.", "Örnek: Genel kurum ve program terimlerini doğal biçimde yerelleştir; doğrulanmış marka kimliğini koru.")} /></div>
                </div>
                <div className="rounded-xl border p-4"><label className="flex items-start gap-3"><input type="checkbox" className="mt-1" checked={!editingLayout.hidden.includes(selectedSection)} disabled={selectedLocked} onChange={event => change(editingEntry, { ...editingLayout, hidden: event.target.checked ? editingLayout.hidden.filter(key => key !== selectedSection) : [...editingLayout.hidden, selectedSection] })} /><span><strong className="block text-sm">{copy("Visible on public pages", "Halka açık sayfalarda görünür")}</strong><span className="text-xs text-muted-foreground">{selectedLocked ? copy("This structural section is required.", "Bu yapısal bölüm zorunludur.") : copy("Hidden sections keep their content but are not rendered.", "Gizlenen bölümlerin içeriği korunur fakat gösterilmez.")}</span></span></label></div>
                <DetailSectionAppearanceFields value={editingLayout.presentation[selectedSection] ?? {}} copy={copy} onChange={next => {
                  const presentation = { ...editingLayout.presentation };
                  if (Object.keys(next).length) presentation[selectedSection] = next;
                  else delete presentation[selectedSection];
                  change(editingEntry, { ...editingLayout, presentation });
                }} />
                <div className="space-y-4 rounded-xl border p-4">
                  <div>
                    <h5 className="text-sm font-semibold">{copy("Shared section text", "Ortak bölüm metni")}</h5>
                    <p className="mt-1 text-xs text-muted-foreground">{copy(
                      `Default text for ${LANGUAGE_META[previewLocale].name}. A page-specific text overrides it; catalogue facts remain live.`,
                      `${LANGUAGE_META[previewLocale].name} için varsayılan metin. Sayfaya özel metin bunun üzerine yazılır; katalog gerçekleri canlı kalır.`,
                    )}</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label>{copy("Text language", "Metin dili")}</Label>
                    <Select value={previewLocale} onValueChange={value => { setPreviewLocale(value as Language); setPreviewSourceId(""); }}><SelectTrigger aria-label={copy("Text language", "Metin dili")}><SelectValue /></SelectTrigger><SelectContent>{SUPPORTED_LANGUAGES.map(value => <SelectItem key={value} value={value}>{LANGUAGE_META[value].name}</SelectItem>)}</SelectContent></Select>
                    {previewLocale !== "en" && <Button type="button" className="w-full gap-2" variant="outline" disabled={translationBusy} onClick={() => void generateTemplateTranslation()}><Sparkles className="h-4 w-4" />{translationBusy ? copy("Translating from English…", "İngilizceden çevriliyor…") : copy("Create this language from English", "Bu dili İngilizceden oluştur")}</Button>}
                  </div>
                  <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/[0.04] p-4">
                    <div className="flex items-start gap-3">
                      <span className="rounded-lg bg-primary/10 p-2 text-primary"><Braces className="h-4 w-4" /></span>
                      <div><h6 className="text-sm font-semibold">{copy("Insert live page data", "Canlı sayfa verisi ekle")}</h6><p className="mt-1 text-xs text-muted-foreground">{copy("Choose what should change automatically from one catalogue page to another. No code knowledge is required.", "Katalog sayfasına göre otomatik değişmesini istediğiniz bilgiyi seçin. Teknik kod bilmeniz gerekmez.")}</p></div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="template-variable-search">{copy("Find a field", "Alan ara")}</Label>
                      <div className="relative"><Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input id="template-variable-search" className="ps-9" value={variableSearch} onChange={event => setVariableSearch(event.target.value)} placeholder={copy("For example: city, tuition, climate…", "Örneğin: şehir, ücret, iklim…")} /></div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>{copy("Information to insert", "Eklenecek bilgi")}</Label>
                      <Select value={selectedVariable} onValueChange={setSelectedVariable}><SelectTrigger aria-label={copy("Information to insert", "Eklenecek bilgi")}><SelectValue /></SelectTrigger><SelectContent>
                        {variableGroups.map((group, groupIndex) => <SelectGroup key={group}>{groupIndex > 0 && <SelectSeparator />}<SelectLabel>{translateUi(lang, group, DETAIL_VARIABLE_GROUP_TR[group])}</SelectLabel>{visibleVariables.filter(item => item.group === group).map(item => <SelectItem key={item.key} value={item.key}>{detailVariableLabel(item, lang)}</SelectItem>)}</SelectGroup>)}
                      </SelectContent></Select>
                      {variableSearch && visibleVariables.length === 0 && <p role="status" className="text-xs text-amber-700">{copy("No field matches this search. Clear the search to see every available field.", "Bu aramayla eşleşen alan yok. Tüm alanları görmek için aramayı temizleyin.")}</p>}
                    </div>
                    {selectedVariableMeta && <div className="space-y-2 rounded-lg border bg-background p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm">{detailVariableLabel(selectedVariableMeta, lang)}</strong><Badge variant="secondary">{detailVariableGroup(selectedVariableMeta, lang)}</Badge></div>
                      <p className="text-xs text-muted-foreground">{detailVariableHelp(selectedVariableMeta, lang)}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs"><span className="text-muted-foreground">{copy("Inserted marker:", "Eklenecek işaret:")}</span><code className="rounded bg-muted px-2 py-1 font-mono">{`{{${selectedVariableMeta.key}}}`}</code></div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {selectedSection !== "hero" && <Button type="button" size="sm" variant="outline" onClick={() => insertSelectedVariable("title")}><Braces className="me-2 h-4 w-4" />{copy("Add to title", "Başlığa ekle")}</Button>}
                        <Button type="button" size="sm" onClick={() => insertSelectedVariable("body")}><Braces className="me-2 h-4 w-4" />{copy("Add to text", "Metne ekle")}</Button>
                      </div>
                    </div>}
                    <div className="flex items-start gap-2 rounded-lg bg-muted/70 p-3 text-xs text-muted-foreground"><Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" /><p>{copy("If a value may be empty, add fallback text after the marker: {{city.climateSummary|Climate information will be added soon}}.", "Bilgi bazı kayıtlarda boş kalabiliyorsa işaretin sonuna yedek metin ekleyin: {{city.climateSummary|İklim bilgisi yakında eklenecek}}.")}</p></div>
                  </div>
                  {!editingLayoutValid && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{copy("A text contains an incomplete or unsupported variable. Use the picker or correct the {{variable}} syntax before saving.", "Bir metinde eksik veya desteklenmeyen değişken var. Kaydetmeden önce seçiciyi kullanın veya {{variable}} yazımını düzeltin.")}</p>}
                  {selectedSection !== "hero" && <div className="space-y-1.5">
                    <Label htmlFor="template-section-title">{copy("Default section title", "Varsayılan bölüm başlığı")}</Label>
                    <Input ref={titleCopyRef} id="template-section-title" maxLength={160} value={editingLayout.copy[previewLocale]?.[selectedSection]?.title ?? ""} onChange={event => updateSelectedCopy("title", event.target.value)} />
                  </div>}
                  <div className="space-y-1.5">
                    <Label htmlFor="template-section-body">{selectedSection === "hero" ? copy("Default supporting text", "Varsayılan destek metni") : copy("Default introduction", "Varsayılan giriş metni")}</Label>
                    <Textarea ref={bodyCopyRef} id="template-section-body" rows={5} maxLength={6000} value={editingLayout.copy[previewLocale]?.[selectedSection]?.body ?? ""} onChange={event => updateSelectedCopy("body", event.target.value)} />
                  </div>
                  <div className="space-y-3 rounded-xl border border-violet-200 bg-violet-50/40 p-4 dark:border-violet-900 dark:bg-violet-950/20">
                    <div className="flex items-start justify-between gap-3"><div><h5 className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-violet-600" />{copy("AI regeneration brief", "AI yeniden üretim yönlendirmesi")}</h5><p className="mt-1 text-xs text-muted-foreground">{copy("Used when an administrator chooses Regenerate with AI. The page planner assigns one search intent to every section, keeps catalogue facts data-driven and skips optional sections that have no topic-relevant evidence.", "Yönetici AI ile yeniden üret seçtiğinde kullanılır. Sayfa planlayıcı her bölüme tek arama niyeti atar, katalog gerçeklerini veriye bağlı tutar ve konuyla ilgili kanıtı bulunmayan isteğe bağlı bölümleri atlar.")}</p></div><label className="flex shrink-0 items-center gap-2 text-xs font-medium"><input type="checkbox" checked={editingLayout.generation[selectedSection]?.enabled ?? false} onChange={event => updateSelectedGeneration({ enabled: event.target.checked })} />{copy("AI writes this section", "Bu bölümü AI yazsın")}</label></div>
                    <div className="space-y-1.5"><Label htmlFor="template-section-ai-prompt">{copy("Section instruction", "Bölüm yönlendirmesi")}</Label><Textarea id="template-section-ai-prompt" rows={4} minLength={10} maxLength={2000} value={editingLayout.generation[selectedSection]?.instruction ?? ""} onChange={event => updateSelectedGeneration({ instruction: event.target.value })} /><p className="text-xs text-muted-foreground">{copy("This controls purpose, audience and emphasis. The server also enforces the page-type content contract, evidence sufficiency, repetition limits, language purity and SEO checks. Those safeguards cannot be overridden here, and sections are never merged automatically.", "Burada amaç, hedef kitle ve vurgu belirlenir. Sunucu ayrıca sayfa türü içerik sözleşmesini, kanıt yeterliliğini, tekrar sınırını, dil saflığını ve SEO kontrollerini uygular. Bu korumalar buradan geçersiz kılınamaz ve bölümler hiçbir zaman otomatik birleştirilmez.")}</p></div>
                  </div>
                  <AiWritingAssistant
                    locale={previewLocale}
                    context={`${label(editingLayout.kind)} template\nSection: ${label(selectedSection)}\nThis copy is shared by every matching detail page and may use approved template variables.\nTemplate-wide content direction: ${JSON.stringify(editingLayout.contentPolicy)}`}
                    fields={[
                      ...(selectedSection === "hero" ? [] : [{ path: "root.title", label: copy("Default section title", "Varsayılan bölüm başlığı"), value: editingLayout.copy[previewLocale]?.[selectedSection]?.title ?? "", maxLength: 160, format: "plain" as const }]),
                      { path: "root.body", label: selectedSection === "hero" ? copy("Default supporting text", "Varsayılan destek metni") : copy("Default introduction", "Varsayılan giriş metni"), value: editingLayout.copy[previewLocale]?.[selectedSection]?.body ?? "", maxLength: 6000, format: "plain" as const },
                    ]}
                    allowedVariables={availableVariables.map(variable => variable.key)}
                    copy={copy}
                    onApply={(path, value) => updateSelectedCopy(path.endsWith("title") ? "title" : "body", value)}
                  />
                  {selectedSection === "hero" && <p className="text-xs text-muted-foreground">{copy("The page/entity name remains catalogue-authoritative, so the shared template changes only the hero supporting text.", "Sayfa/kayıt adı katalog kaynağı olarak kalır; bu nedenle ortak şablon yalnız hero destek metnini değiştirir.")}</p>}
                </div>
                <div className="grid grid-cols-2 gap-2"><Button variant="outline" disabled={selectedLocked || selectedIndex <= (editingLayout.sections.includes("navigation") ? 3 : 2)} onClick={() => moveSelected(-1)}><ArrowUp className="me-2 h-4 w-4" />{copy("Move up", "Yukarı taşı")}</Button><Button variant="outline" disabled={selectedLocked || selectedIndex >= editingLayout.sections.length - 1} onClick={() => moveSelected(1)}><ArrowDown className="me-2 h-4 w-4" />{copy("Move down", "Aşağı taşı")}</Button></div>
                <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">{copy("Shared titles and introductions are defaults for this page type and language. Media and record-specific fields remain in each dynamic page editor; catalogue facts are never duplicated here.", "Ortak başlıklar ve giriş metinleri bu sayfa türü ve dil için varsayılandır. Medya ve kayda özel alanlar her dinamik sayfanın editöründe kalır; katalog gerçekleri burada yinelenmez.")}</p>
              </div> : <p className="text-sm text-muted-foreground">{copy("Select a section.", "Bir bölüm seçin.")}</p>}</div>
            </section>
            <section className={`${mobilePane === "preview" ? "flex" : "hidden"} min-w-0 flex-1 flex-col overflow-y-auto bg-muted/30 p-3 sm:p-5 lg:flex`}>
              <div className="mb-4 space-y-4">
                <div><h3 className="font-semibold">{copy("Template structure preview", "Şablon yapı önizlemesi")}</h3><p className="mt-1 text-sm text-muted-foreground">{copy("Choose a real catalogue page. The unsaved template structure and presentation settings are applied immediately without changing that page.", "Gerçek bir katalog sayfası seçin. Kaydedilmemiş şablon yapısı ve görünüm ayarları, sayfayı değiştirmeden anında uygulanır.")}</p></div>
                <div className="grid gap-3 rounded-xl border bg-background p-3 md:grid-cols-3">
                  <div className="space-y-1"><Label>{copy("Preview language", "Önizleme dili")}</Label><Select value={previewLocale} onValueChange={value => { setPreviewLocale(value as Language); setPreviewSourceId(""); }}><SelectTrigger aria-label={copy("Preview language", "Önizleme dili")}><SelectValue /></SelectTrigger><SelectContent>{SUPPORTED_LANGUAGES.map(value => <SelectItem key={value} value={value}>{LANGUAGE_META[value].name}</SelectItem>)}</SelectContent></Select></div>
                  <div className="space-y-1"><Label htmlFor="template-preview-search">{copy("Find a sample page", "Örnek sayfa bul")}</Label><div className="relative"><Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input id="template-preview-search" className="ps-9" value={previewSearchInput} maxLength={120} onChange={event => setPreviewSearchInput(event.target.value)} /></div></div>
                  <div className="space-y-1"><Label>{copy("Representative record", "Temsilî kayıt")}</Label><Select value={previewSourceId} onValueChange={setPreviewSourceId} disabled={!previewItems.length}><SelectTrigger aria-label={copy("Representative record", "Temsilî kayıt")}><SelectValue placeholder={copy("Choose a record", "Kayıt seçin")} /></SelectTrigger><SelectContent>{previewItems.map(item => <SelectItem key={item.sourceId} value={String(item.sourceId)}>{item.title}</SelectItem>)}</SelectContent></Select></div>
                </div>
                {previewItem && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-3 text-sm"><span className="flex min-w-0 items-center gap-2"><Database className="h-4 w-4 shrink-0 text-primary" /><span className="truncate">{previewItem.title} · #{previewItem.sourceId}</span></span><div className="flex flex-wrap gap-2"><Button asChild size="sm" variant="outline"><a href={previewItem.sourceEditPath} target="_blank" rel="noopener noreferrer">{copy("Source record", "Kaynak kaydı")}</a></Button>{previewItem.canonicalPath && <Button asChild size="sm" variant="outline"><a href={previewItem.canonicalPath} target="_blank" rel="noopener noreferrer">{copy("Open page", "Sayfayı aç")}</a></Button>}</div></div>}
              </div>
              {previewInventory.isLoading || previewContent.isLoading ? <p role="status" className="rounded-xl border bg-background p-6 text-center text-muted-foreground">{copy("Loading real page values…", "Gerçek sayfa değerleri yükleniyor…")}</p>
                : previewInventory.isError || previewContent.isError ? <div role="alert" className="rounded-xl border bg-background p-5"><p>{copy("The representative page could not be loaded. Template edits are preserved.", "Temsilî sayfa yüklenemedi. Şablon değişiklikleri korunuyor.")}</p><Button className="mt-3" variant="outline" onClick={() => { void previewInventory.refetch(); void previewContent.refetch(); }}>{copy("Retry preview", "Önizlemeyi yeniden dene")}</Button></div>
                : checkedPreviewContent && previewItem?.canonicalPath ? <DetailFullPreview target={{ kind: editingLayout.kind, entityId: previewItem.sourceId, locale: previewLocale, canonicalPath: previewItem.canonicalPath }} content={checkedPreviewContent} layoutOverride={editingLayout} copy={copy} onReady={onTemplatePreviewReady} />
                  : <p className="rounded-xl border bg-background p-6 text-center text-muted-foreground">{previewSearch ? copy("No visible matching page is available for this preview.", "Bu önizleme için eşleşen görünür sayfa bulunamadı.") : copy("Choose a visible catalogue page to preview this template with real values.", "Bu şablonu gerçek değerlerle önizlemek için görünür bir katalog sayfası seçin.")}</p>}
            </section>
          </div>
        </>}
      </DialogContent>
    </Dialog>
    {!!selected.length && <div className="space-y-3 rounded-lg border p-4">
      <h3 className="font-semibold">{copy(`Publish ${selected.length} saved templates`, `${selected.length} kaydedilmiş şablonu yayınla`)}</h3>
      <p className="text-sm">{copy("This affects every public detail page of the selected types. Confirm the exact saved versions before publication.", "Bu işlem seçilen türlerdeki tüm halka açık detay sayfalarını etkiler. Yayınlamadan önce kaydedilmiş sürümleri doğrulayın.")}</p>
      {query.data?.filter(e => e.pageId && selected.includes(e.pageId)).map(e => <p key={e.pageId} className="break-words text-sm">{label(e.layout.kind)}: {e.layout.sections.filter(s => !e.layout.hidden.includes(s)).map(label).join(" → ")}; {copy("hidden", "gizli")}: {e.layout.hidden.map(label).join(", ") || copy("none", "yok")}</p>)}
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={approved} disabled={busy || query.isFetching} onChange={e => setApproved(e.target.checked)} />{copy("I reviewed these exact saved layouts and approve publication.", "Bu kaydedilmiş şablonları inceledim ve yayınlanmalarını onaylıyorum.")}</label>
      <Button disabled={!approved || busy || query.isFetching} onClick={() => publish.mutate()}>{copy("Publish selected templates", "Seçilen şablonları yayınla")}</Button>
    </div>}
    {(save.isError || publish.isError) && <p role="alert" className="text-destructive">{copy("Not completed. Your local edits are preserved. Reload the saved state before retrying an unconfirmed operation.", "İşlem tamamlanamadı. Yerel düzenlemeleriniz korunuyor. Sonucu doğrulanamayan işlemi tekrarlamadan önce kaydedilmiş durumu yenileyin.")}</p>}
    {save.isSuccess && !busy && <p role="status">{copy("Layout draft saved. It has not been published.", "Şablon taslağı kaydedildi. Yayınlanmadı.")}</p>}
    {publish.isSuccess && <p role="status">{copy("Approved layouts published.", "Onaylanan şablonlar yayınlandı.")}</p>}
    <AlertDialog open={pendingAction !== null} onOpenChange={open => { if (!open) setPendingAction(null); }}>
      <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); confirmationOpener.current?.focus(); }}>
        <AlertDialogHeader className="text-start"><AlertDialogTitle>{copy("Discard unsaved layout changes?", "Kaydedilmemiş şablon değişiklikleri silinsin mi?")}</AlertDialogTitle>
          <AlertDialogDescription>{copy("Continue to discard your local layout edits. Saved drafts and published layouts will not change.", "Devam ederseniz yerel şablon düzenlemeleriniz silinir. Kaydedilmiş taslaklar ve yayınlanmış şablonlar değişmez.")}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{copy("Keep editing", "Düzenlemeye devam et")}</AlertDialogCancel><AlertDialogAction disabled={busy || query.isFetching} onClick={() => { const action = pendingAction; setPendingAction(null); action?.run(); }}>{copy("Discard and continue", "Değişiklikleri sil ve devam et")}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
});

export default DetailTemplates;
