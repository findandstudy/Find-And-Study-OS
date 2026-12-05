import { TemplateLibraryTools, TemplateRowSelection, useTemplateLibraryTools } from "@/components/TemplateLibraryTools";
import { smtpDiagnosticCode, smtpDiagnosticMessage } from "@/lib/smtpDiagnostics";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/hooks/use-i18n";
import { useAuth } from "@/hooks/use-auth";
import { SUPPORTED_LANGUAGES } from "@/lib/i18n";
import DOMPurify from "isomorphic-dompurify";
import { StageEmailReadiness } from "./StageEmailReadiness";
import { SmtpTestEmail } from "./SmtpTestEmail";
import { emailLibraryKey, useEmailLibrary } from "./useEmailLibrary";
import { canApproveEmail, canVerifyEmailSender, emailAutomationCopy, emailStatusLabel, emailTemplateVariables, safeEmailPreview, type EmailTemplate, type EmailTemplateVersion, type EmailSender, type EmailHistoryItem } from "./emailAutomationModel";

type TemplateDraft = { templateId?: number; name: string; category: string; language: string; subject: string; content: string };
type SenderDraft = { id?: number; expectedRevision?: number; displayName: string; fromEmail: string; fromName: string; replyTo: string; host: string; port: number; username: string; password: string; isActive: boolean };
type Confirmation = { path: string; body?: object; note: string };
const blankTemplate = (): TemplateDraft => ({ name: "", category: "applications", language: "en", subject: "", content: "" });
const blankSender = (): SenderDraft => ({ displayName: "", fromEmail: "", fromName: "", replyTo: "", host: "", port: 587, username: "", password: "", isActive: false });

export function EmailAutomationManager({ view = "all" }: { view?: "all" | "senders" | "templates" | "history" } = {}) {
  const { lang: uiLanguage } = useUiLanguage();
  const { lang, dir, t } = useI18n();
  const copy = emailAutomationCopy(lang);
  const { user } = useAuth();
  const client = useQueryClient();
  const library = useEmailLibrary();
  const [tab, setTab] = useState<"templates" | "senders" | "history">(view === "senders" ? "senders" : view === "history" ? "history" : "templates");
  const [historySource, setHistorySource] = useState<"stage" | "system" | "pipeline">("pipeline");
  const [historyCursors, setHistoryCursors] = useState<Array<number | undefined>>([undefined]);
  const historyCursor = historyCursors.at(-1);
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [senderDraft, setSenderDraft] = useState<SenderDraft | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [error, setError] = useState(false);
  const [connectionResult, setConnectionResult] = useState<{ id: number; revision: number | null; ok: boolean; code?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (["#notification-email", "#email-templates", "#system-email-templates"].includes(window.location.hash)) document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "start" }); }, []);
  const history = useQuery({ queryKey: [...emailLibraryKey, "history", historySource, historyCursor], queryFn: ({ signal }) => customFetch(`/api/notification-email/history?source=${historySource}${historyCursor ? `&cursor=${historyCursor}` : ""}`, { signal, cache: "no-store" }) as Promise<{ items: EmailHistoryItem[]; nextCursor?: number | null }>, enabled: tab === "history", retry: false, staleTime: 0, gcTime: 0 });
  const smtpIntegration = useQuery({ queryKey: [...emailLibraryKey, "smtp-integration"], enabled: view === "senders", retry: false, gcTime: 0, queryFn: ({signal}) => customFetch("/api/notification-email/smtp-integration", {signal, cache:"no-store"}) as Promise<{configured:boolean; available:boolean}> });
  useEffect(() => { setConnectionResult(null); }, [library.senders.data]);
  const capability = library.capabilities.data;
  const templates = library.templates.data?.templates ?? [];
  const senders = library.senders.data?.senders ?? [];
  const tools = useTemplateLibraryTools(templates);
  const [expandedTemplate,setExpandedTemplate] = useState<number|null>(null);
  const [bulkDrafts,setBulkDrafts] = useState<number[]|null>(null);
  const [bulkError,setBulkError] = useState(false);
  const [bulkBusy,setBulkBusy]=useState(false);
  const mutationBusy=busy||bulkBusy;
  const bulkInFlight=useRef(false);
  async function submitDraftSelection() {
    if(!bulkDrafts||bulkInFlight.current)return;
    bulkInFlight.current=true;setBulkBusy(true);setBulkError(false);
    const failed:number[]=[];
    try {for(const id of bulkDrafts) if(!await action(`/versions/${id}/submit`))failed.push(id);
      if(failed.length){setBulkDrafts(failed);setBulkError(true);}else{setBulkDrafts(null);tools.clear();}
    } finally {bulkInFlight.current=false;setBulkBusy(false);}
  }
  const activeQuery = tab === "templates" ? library.templates : tab === "senders" ? library.senders : history;
  const statusLabel = (status: string) => emailStatusLabel(status, lang);

  async function action(path: string, body: object = {}, method = "POST"): Promise<unknown | null> {
    if (inFlight.current) return null;
    inFlight.current = true; setBusy(true); setError(false);
    try {
      const result = await customFetch(`/api/notification-email${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      await client.invalidateQueries({ queryKey: emailLibraryKey });
      return result;
    } catch { if (mounted.current) setError(true); return null; }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  async function testConnection(sender: EmailSender) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setConnectionResult(null);
    try {
      const result = await customFetch<{ success: boolean; verificationExecuted: boolean; senderActivated: boolean }>(`/api/notification-email/senders/${sender.id}/test-connection`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: sender.revision }),
      });
      if (result.success !== true || result.verificationExecuted !== true || result.senderActivated !== false) throw new Error("SMTP_CONNECTION_FAILED");
      if (mounted.current) setConnectionResult({ id: sender.id, revision: sender.revision, ok: true });
    } catch (cause) {
      if (mounted.current) setConnectionResult({ id: sender.id, revision: sender.revision, ok: false, code: smtpDiagnosticCode(cause) });
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  function newVersion(template: EmailTemplate, version: EmailTemplateVersion) {
    setError(false); setDraft({ templateId: template.id, name: template.name, category: template.category, language: version.language, subject: version.subject, content: version.content });
  }
  function editSender(sender: EmailSender) {
    setError(false); setSenderDraft({ id: sender.id, expectedRevision: sender.revision, displayName: sender.displayName, fromEmail: sender.fromEmail, fromName: sender.fromName, replyTo: sender.replyTo ?? "", host: sender.config.host, port: sender.config.port, username: sender.config.username, password: "", isActive: false });
  }
  async function saveTemplate(event: React.FormEvent) {
    event.preventDefault(); if (!draft) return;
    const { templateId, ...fields } = draft;
    const body = templateId ? { language: fields.language, subject: fields.subject, content: fields.content } : fields;
    if (await action(templateId ? `/templates/${templateId}/versions` : "/templates", body)) setDraft(null);
  }
  async function saveSender(event: React.FormEvent) {
    event.preventDefault(); if (!senderDraft) return;
    const { id, password, ...fields } = senderDraft;
    if (await action(id ? `/senders/${id}` : "/senders", { ...fields, ...(password ? { password } : {}) }, id ? "PATCH" : "POST")) setSenderDraft(null);
  }
  async function showPreview(version: EmailTemplateVersion) {
    const variables = Object.fromEntries(version.variables.map(variable => [variable, `Sample ${variable}`]));
    const result = await action(`/versions/${version.id}/preview`, { variables }) as { subject: string; html: string } | null;
    if (result && mounted.current) setPreview(result);
  }
  const errorNotice = error ? <p role="alert" className="text-sm text-destructive">{copy.error}</p> : null;
  return <><Dialog open={bulkDrafts!==null} onOpenChange={open=>{if(!open&&!bulkInFlight.current)setBulkDrafts(null);}}><DialogContent><DialogHeader><DialogTitle>{copy.copy("Submit drafts for review", "Taslakları incelemeye gönder")}</DialogTitle></DialogHeader><p>{bulkDrafts?.length} · {copy.makerChecker}</p>{bulkError&&<p role="alert" className="text-destructive">{copy.copy("Some items failed; only those remain for retry.", "Bazı işlemler başarısız; yalnız bunlar yeniden denenecek.")}</p>}<div className="flex justify-end gap-2"><Button variant="outline" disabled={mutationBusy} onClick={()=>setBulkDrafts(null)}>{copy.copy("Cancel", "İptal")}</Button><Button disabled={mutationBusy} onClick={()=>void submitDraftSelection()}>{copy.submit}</Button></div></DialogContent></Dialog>
  <Card id={view === "templates" ? "email-templates" : "notification-email"} className="p-4 sm:p-6 space-y-4 min-w-0 scroll-mt-6" data-testid="email-automation-manager" dir={dir}>
    <header className="space-y-2"><h2 className="font-semibold text-lg">{view === "templates" ? copy.templates : view === "senders" ? copy.senders : copy.title}</h2><p className="text-sm text-muted-foreground">{copy.intro}</p>
      {view !== "templates" && <a href="/staff/messages?tab=templates#email-templates" className="block text-sm text-primary underline">{t("stageEmail.manageTemplates")}</a>}
      {library.capabilities.isError ? <p role="alert" className="text-sm text-destructive">{copy.loadError} <Button variant="outline" size="sm" onClick={() => void library.capabilities.refetch()}>{copy.refresh}</Button></p> : capability ? <p className="rounded-md border bg-secondary/40 p-3 text-sm" data-testid="email-runtime-status">{capability.enabled ? copy.enabled : t("pipelineNotice.inactive")}</p> : <p role="status">{copy.loading}</p>}
    </header>
    {(view === "all" || view === "history") && <StageEmailReadiness />}
    <div className="flex flex-wrap gap-2" role="group" aria-label={copy.title}>
      {(view === "all" ? ["templates", "senders", "history"] as const : [view] as const).map(key => <Button key={key} type="button" size="sm" variant={tab === key ? "default" : "outline"} aria-pressed={tab === key} onClick={() => { setTab(key); setError(false); }}>{copy[key]}</Button>)}
      <Button type="button" variant="ghost" size="sm" className="ms-auto" disabled={activeQuery.isFetching || busy} onClick={() => { void activeQuery.refetch(); void library.capabilities.refetch(); }}>{copy.refresh}</Button>
    </div>
    {errorNotice}
    {activeQuery.isLoading && <p role="status" className="py-6 text-sm">{copy.loading}</p>}
    {activeQuery.isError && <p role="alert" className="text-sm text-destructive">{copy.loadError}</p>}
    {(library.templates.data?.truncated || library.senders.data?.truncated) && <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">{copy.copy("The catalogue exceeds the current retrieval limit; some versions or senders are not shown.", "Katalog mevcut sorgu sınırını aşıyor; bazı sürümler veya göndericiler gösterilmiyor.")}</p>}
    {tab === "templates" && <div className="space-y-4" data-testid="email-template-library">
      <p className="text-xs text-muted-foreground">{copy.makerChecker}</p>
      <Button disabled={mutationBusy || !capability?.canManage} onClick={() => { setError(false); setDraft(blankTemplate()); }}>{copy.newTemplate}</Button>
      {!library.templates.isLoading && !library.templates.isError && templates.length === 0 && <p className="text-sm text-muted-foreground">{copy.empty}</p>}
      <TemplateLibraryTools tools={tools} versioned>{capability?.canManage&&<Button variant="outline" size="sm" title={copy.copy("Up to 200 draft versions per action", "İşlem başına en fazla 200 taslak sürüm")} disabled={mutationBusy||!tools.selectedRows.some(r=>r.versions.some(v=>v.status==="draft"))||tools.selectedRows.flatMap(r=>r.versions.filter(v=>v.status==="draft")).length>200} onClick={()=>{setBulkError(false);setBulkDrafts(tools.selectedRows.flatMap(r=>r.versions.filter(v=>v.status==="draft").map(v=>v.id)).slice(0,200));}}>{copy.copy("Submit selected drafts", "Seçili taslakları incelemeye gönder")}</Button>}</TemplateLibraryTools>
      {!tools.filtered.length && templates.length>0 && <p role="status">{copy.empty}</p>}
      {tools.visible.map(template => <article key={template.id} className="rounded-lg border p-3 sm:p-4 space-y-3 min-w-0">
        <div className="flex flex-wrap gap-2 items-center"><TemplateRowSelection tools={tools} id={template.id} name={template.name}/><h3 className="font-semibold break-words">{template.name}</h3><Badge variant="outline">{template.category}</Badge>{!template.isActive && <Badge variant="outline">{copy.inactive}</Badge>}</div>
        {template.versions.length === 0 && <Button size="sm" variant="outline" disabled={mutationBusy || !capability?.canManage} onClick={() => { setError(false); setDraft({ ...blankTemplate(), templateId: template.id, name: template.name, category: template.category, language: template.language || "en" }); }}>{copy.newVersion}</Button>}
        {template.versions.length > 0 && <Button variant="ghost" size="sm" aria-expanded={expandedTemplate===template.id} onClick={()=>setExpandedTemplate(expandedTemplate===template.id?null:template.id)}>{copy.copy("Versions", "Sürümler")} ({template.versions.length})</Button>}
        {expandedTemplate===template.id && template.versions.map(version => <div key={version.id} className="border-t pt-3 space-y-2">
          <div className="flex flex-wrap gap-2 text-sm items-center"><span>v{version.version} · {version.language.toUpperCase()}</span><Badge variant={version.status === "approved" ? "default" : "secondary"}>{statusLabel(version.status)}</Badge></div>
          <p className="text-sm break-words">{version.subject}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={mutationBusy} onClick={() => void showPreview(version)}>{copy.preview}</Button>
            <Button size="sm" variant="outline" disabled={mutationBusy || !capability?.canManage} onClick={() => newVersion(template, version)}>{copy.newVersion}</Button>
            {version.status === "draft" && <Button size="sm" disabled={mutationBusy || !capability?.canManage} onClick={() => void action(`/versions/${version.id}/submit`)}>{copy.submit}</Button>}
            {version.status === "review" && <Button size="sm" disabled={mutationBusy || !canApproveEmail(version, user?.id) || !capability?.canManage} title={copy.makerChecker} onClick={() => setConfirmation({ path: `/versions/${version.id}/approve`, note: copy.approvalNote })}>{copy.approve}</Button>}
            {version.status === "approved" && <Button size="sm" variant="outline" disabled={mutationBusy || !capability?.canManage} onClick={() => setConfirmation({ path: `/versions/${version.id}/retire`, note: copy.retireNote })}>{copy.retire}</Button>}
          </div>
        </div>)}
      </article>)}
    </div>}
    {tab === "senders" && <div className="space-y-4" data-testid="email-sender-library">
      <p className="text-xs text-muted-foreground">{copy.senderHint}</p><p className="text-xs text-muted-foreground">{copy.verifyNote}</p>
      <div className="flex flex-wrap gap-2">
      <Button disabled={mutationBusy || !capability?.canManage || !smtpIntegration.data?.available} onClick={() => void action("/senders/use-smtp-integration")}>{t("stageEmail.reuseSmtp")}</Button>
      <a className="text-primary underline self-center" href="/admin/settings?tab=integrations">{t("stageEmail.configureSmtp")}</a>
      <Button variant="outline" disabled={mutationBusy || !capability?.canManage} onClick={() => { setError(false); setSenderDraft(blankSender()); }}>{copy.newSender}</Button>
      </div>
      {!library.senders.isLoading && !library.senders.isError && senders.length === 0 && <p className="text-sm text-muted-foreground">{copy.empty}</p>}
      {senders.map(sender => <article key={sender.id} className="rounded-lg border p-3 space-y-3 min-w-0">
        <h3 className="font-semibold break-words">{sender.displayName}</h3><p className="text-sm break-all" dir="ltr">{sender.fromEmail}</p>
        <div className="flex flex-wrap gap-2"><Badge variant={sender.verified ? "default" : "secondary"}>{sender.verified ? copy.verified : copy.notVerified}</Badge><Badge variant="outline">{sender.isActive ? copy.active : copy.inactive}</Badge><span className="text-xs text-muted-foreground">r{sender.revision}</span></div>
        <div className="flex flex-wrap gap-2">{sender.sourceIntegrationKey ? <a className="text-primary underline" href="/admin/settings?tab=integrations">{t("stageEmail.configureSmtp")}</a> : <Button size="sm" variant="outline" disabled={mutationBusy || !capability?.canManage} onClick={() => editSender(sender)}>{copy.edit}</Button>}
          <Button size="sm" variant="outline" disabled={mutationBusy || !capability?.connectionTestAllowed} title={!capability?.connectionTestAllowed ? t("smtpDiagnostics.disabled") : undefined} onClick={() => void testConnection(sender)}>{t("smtpDiagnostics.testConnection")}</Button>
          <SmtpTestEmail senderAccountId={sender.id} />
          <Button size="sm" variant="outline" disabled={mutationBusy || !capability?.verificationAllowed || !canVerifyEmailSender(sender, user?.id)} onClick={() => setConfirmation({ path: `/senders/${sender.id}/verify`, body: { expectedRevision: sender.revision }, note: copy.verifyNote })}> {copy.verify}</Button></div>
        {connectionResult?.id === sender.id && connectionResult.revision === sender.revision && <p role="status" className={`text-sm ${connectionResult.ok ? "text-emerald-700" : "text-destructive"}`}>{connectionResult.ok ? t("smtpDiagnostics.success") : smtpDiagnosticMessage(connectionResult.code || "SMTP_CONNECTION_FAILED", t)}</p>}
      </article>)}
    </div>}
    {tab === "history" && <div className="space-y-3" data-testid="email-delivery-history">
      <p className="text-xs text-muted-foreground">{copy.historyNote}</p>
      <label className="block space-y-1 text-sm"><span>{copy.copy("Source", "Kaynak")}</span><select aria-label={copy.copy("Source", "Kaynak")} className="w-full sm:w-auto h-10 rounded-md border bg-background px-2" value={historySource} onChange={e => { setHistorySource(e.target.value as "stage" | "system" | "pipeline"); setHistoryCursors([undefined]); }}><option value="pipeline">{t("pipelineNotice.title")}</option><option value="stage">{copy.copy("Application stages", "Başvuru aşamaları")}</option><option value="system">{copy.copy("System notification rules", "Sistem bildirim kuralları")}</option></select></label>
      {!history.isLoading && !history.isError && !history.data?.items.length && <p className="text-sm text-muted-foreground">{copy.empty}</p>}
      {history.data?.items.map(item => <article key={item.id} className="rounded-lg border p-3 grid sm:grid-cols-2 gap-2 text-sm">
        {historySource === "pipeline" ? <><div>{t("pipelineNotice.title")}: {item.entityKind==='lead'?t('common.lead'):item.entityKind==='student'?t('common.student'):item.entityKind==='application'?t('inbox.sidebar.tabs.application'):t('pipelineNotice.title')} #{item.entityId}</div><div>{copy.stage}: {item.stageKey} · {t(item.channel==='email'?'inbox.channels.email':'inbox.channels.whatsapp')}</div></> : historySource === "stage" ? <><div>{copy.application}: {Number.isSafeInteger(item.applicationId) && Number(item.applicationId) > 0 ? <a className="text-primary underline" href={`/admin/applications/${item.applicationId}`}>#{item.applicationId}</a> : "—"}</div><div>{copy.stage}: <span className="break-all">{item.stageKey}</span></div></> : <><div>{copy.version}: #{item.templateVersionId}</div><div>{copy.sender}: #{item.senderAccountId}</div></>}
        <div>{copy.status}: {item.channel==='whatsapp'&&item.status==='sent'?t('inbox.sent'):statusLabel(item.status)}{item.queueStatus && item.queueStatus !== item.status ? ` · ${statusLabel(item.queueStatus)}` : ""}</div>
        <div>{copy.date}: {Number.isFinite(Date.parse(item.createdAt)) ? new Date(item.createdAt).toLocaleString(lang) : "—"}</div>
        {(item.deliveryErrorCode || item.errorCode) && <div className="sm:col-span-2 break-all text-muted-foreground">{copy.reason}: {[item.errorCode, item.deliveryErrorCode].filter((code, index, all) => code && all.indexOf(code) === index).join(" · ")}</div>}
      </article>)}
      <nav className="flex gap-2" aria-label={copy.history}>
        <Button type="button" variant="outline" size="sm" disabled={history.isFetching || historyCursors.length < 2} onClick={() => setHistoryCursors(cursors => cursors.slice(0, -1))}>{t("common.previous")}</Button>
        <Button type="button" variant="outline" size="sm" disabled={history.isFetching || history.isError || !Number.isSafeInteger(history.data?.nextCursor) || Number(history.data?.nextCursor) <= 0 || historyCursors.includes(history.data?.nextCursor ?? undefined)} onClick={() => { const cursor = history.data?.nextCursor; if (cursor && Number.isSafeInteger(cursor) && cursor > 0) setHistoryCursors(cursors => [...cursors, cursor]); }}>{t("common.next")}</Button>
      </nav>
    </div>}

    <Dialog open={Boolean(draft)} onOpenChange={open => { if (!open && !busy) setDraft(null); }}><DialogContent dir={dir} className="max-w-2xl max-h-[90vh] overflow-y-auto w-[calc(100%-2rem)]"><DialogHeader><DialogTitle>{draft?.templateId ? copy.newVersion : copy.newTemplate}</DialogTitle></DialogHeader>
      {draft && <form onSubmit={saveTemplate} className="space-y-3" data-testid="email-template-form">
        {errorNotice}<p className="text-xs text-muted-foreground">{copy.makerChecker}</p>
        {!draft.templateId && <label className="block text-sm space-y-1"><span>{copy.name}</span><Input required maxLength={120} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>}
        <div className="grid sm:grid-cols-2 gap-3">
          {!draft.templateId && <label className="block text-sm space-y-1"><span>{copy.category}</span><select className="w-full h-10 rounded-md border bg-background px-2" value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })}>{(capability?.categories ?? ["applications"]).map(category => <option key={category} value={category}>{category}</option>)}</select></label>}
          <label className="block text-sm space-y-1"><span>{copy.language}</span><select className="w-full h-10 rounded-md border bg-background px-2" value={draft.language} onChange={e => setDraft({ ...draft, language: e.target.value })}>{SUPPORTED_LANGUAGES.map(language => <option key={language} value={language}>{language.toUpperCase()}</option>)}</select></label>
        </div>
        <label className="block text-sm space-y-1"><span>{copy.subject}</span><Input required maxLength={240} value={draft.subject} onChange={e => setDraft({ ...draft, subject: e.target.value })} /></label>
        <label className="block text-sm space-y-1"><span>{copy.content}</span><Textarea required rows={9} maxLength={100000} value={draft.content} onChange={e => setDraft({ ...draft, content: e.target.value })} /></label>
        <p className="text-xs text-muted-foreground">{copy.variablesHint}</p>
        <p className="text-xs break-words">{copy.variables}: {emailTemplateVariables(draft.subject, draft.content).join(", ") || "—"}</p>
        <details className="text-xs"><summary>{copy.copy("Supported variables", "Desteklenen değişkenler")}</summary><p className="mt-2 break-words">{capability?.variables.map(variable => `{{${variable}}}`).join(" · ")}</p></details>
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={mutationBusy} onClick={() => setDraft(null)}>{copy.cancel}</Button><Button type="submit" disabled={mutationBusy || !capability?.canManage}>{busy ? copy.loading : copy.saveDraft}</Button></div>
      </form>}
    </DialogContent></Dialog>
    <Dialog open={Boolean(senderDraft)} onOpenChange={open => { if (!open && !busy) setSenderDraft(null); }}><DialogContent dir={dir} className="max-w-2xl max-h-[90vh] overflow-y-auto w-[calc(100%-2rem)]"><DialogHeader><DialogTitle>{senderDraft?.id ? copy.edit : copy.newSender}</DialogTitle></DialogHeader>
      {senderDraft && <form onSubmit={saveSender} className="space-y-3" autoComplete="off" data-testid="email-sender-form">
        {errorNotice}<p className="text-xs text-muted-foreground">{copy.senderHint}</p>
        <div className="grid sm:grid-cols-2 gap-3">
          {(["displayName", "fromEmail", "fromName", "replyTo", "host", "username"] as const).map(field => <label key={field} className="block text-sm space-y-1 min-w-0"><span>{field === "displayName" ? copy.name : copy[field]}</span><Input required={field !== "replyTo"} maxLength={254} type={field === "fromEmail" || field === "replyTo" ? "email" : "text"} value={senderDraft[field]} onChange={e => setSenderDraft({ ...senderDraft, [field]: e.target.value })} /></label>)}
          <label className="block text-sm space-y-1"><span>{copy.port}</span><Input required type="number" min={1} max={65535} value={senderDraft.port} onChange={e => setSenderDraft({ ...senderDraft, port: Number(e.target.value) })} /></label>
          <label className="block text-sm space-y-1"><span>{copy.password}</span><Input required={!senderDraft.id} type="password" autoComplete="new-password" maxLength={4096} value={senderDraft.password} onChange={e => setSenderDraft({ ...senderDraft, password: e.target.value })} /></label>
        </div>
        <p className="text-xs text-muted-foreground">{copy.passwordHint}</p>
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={mutationBusy} onClick={() => setSenderDraft(null)}>{copy.cancel}</Button><Button type="submit" disabled={mutationBusy || !capability?.canManage}>{busy ? copy.loading : copy.save}</Button></div>
      </form>}
    </DialogContent></Dialog>
    <Dialog open={Boolean(confirmation)} onOpenChange={open => { if (!open && !busy) setConfirmation(null); }}><DialogContent dir={dir} className="w-[calc(100%-2rem)]"><DialogHeader><DialogTitle>{copy.confirmation}</DialogTitle></DialogHeader>
      <p className="text-sm">{confirmation?.note}</p>{errorNotice}<div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={mutationBusy} onClick={() => setConfirmation(null)}>{copy.cancel}</Button><Button disabled={mutationBusy} onClick={async () => { if (confirmation && await action(confirmation.path, confirmation.body)) setConfirmation(null); }}>{busy ? copy.loading : copy.continue}</Button></div>
    </DialogContent></Dialog>
    <Dialog open={Boolean(preview)} onOpenChange={open => { if (!open) setPreview(null); }}><DialogContent dir={dir} className="max-w-3xl w-[calc(100%-2rem)]"><DialogHeader><DialogTitle>{copy.preview}</DialogTitle></DialogHeader>
      <p className="text-xs text-muted-foreground">{copy.previewNote}</p><p className="font-semibold break-words">{preview?.subject}</p>
      {preview && <iframe title={copy.preview} sandbox="" referrerPolicy="no-referrer" srcDoc={safeEmailPreview(DOMPurify.sanitize(preview.html, { FORBID_TAGS: ["meta", "link", "form", "script", "iframe", "object", "embed"], FORBID_ATTR: ["href", "target", "action", "formaction"] }))} className="w-full h-[50vh] rounded border bg-white" />}
    </DialogContent></Dialog>
  </Card></>;
}
