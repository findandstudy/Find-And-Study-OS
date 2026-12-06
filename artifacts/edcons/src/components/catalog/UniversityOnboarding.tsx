import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, CircleCheck, FileSpreadsheet, FileText, GraduationCap, Link2, Save, Sparkles, Upload } from "lucide-react";
import { apiFetch } from "@/lib/apiFetch";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox, pageSelectionState } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { OnboardingRuleInputs, ruleSummary, type RuleKind, type OnboardingChoices } from "./OnboardingRuleInputs";

type FieldKind = "deadline" | "tuitionFee" | "discountedFee" | "applicationFee" | "refundProcess" | RuleKind;
type Status = "draft" | "pending" | "conflict" | "approved" | "missing" | "confirmed";
type BaseField = { key: string; type: FieldKind; scope: string; currency: string | null; boundary: string | null; timezone?: string };
type InternalField = BaseField & { current: string | null; source: string | null; status: Status; canApprove: boolean; proposal: null | { value: string; source: string; actor: "staff" | "partner"; document: null | { name: string } } };
type Answer = { key: string; value: string; source: string };
type PublicField = BaseField & Answer & { document?: string };
type InternalData = { university: { name: string }; academicYear: number; revision: number; canManage: boolean; fields: InternalField[]; choices: OnboardingChoices; requested: string[]; activeLink: boolean; expiresAt?: string; publishedAt?: string; submittedAt?: string };
type PublicData = { university: { name: string }; academicYear: number; revision: number; expiresAt: string; submittedAt: string | null; fields: PublicField[]; choices: OnboardingChoices };
type WorkbookPreview = { revision: number; changes: { key: string; scope: string; current: string | null; answer: Answer }[] };
type AiPolicy = { hash: string; providers: { provider: string; model: string }[] };
type Translate = (key: string, vars?: Record<string, string | number>) => string;

const fieldLabel: Record<FieldKind, string> = { deadline: "universityOnboarding.deadline", tuitionFee: "courseFinderPage.tuitionFee", discountedFee: "catalogPage.discountedFee", applicationFee: "catalogPage.applicationFee", refundProcess: "catalogPage.refundProcess",
  academicAdmission: "universityOnboarding.academicAdmission", sat: "universityOnboarding.sat", nationalityExclusions: "universityOnboarding.nationalityExclusions", commission: "universityOnboarding.commission" };
const isRule = (kind: FieldKind): kind is RuleKind => kind === "academicAdmission" || kind === "sat" || kind === "nationalityExclusions" || kind === "commission";
const statusLabel: Record<Status, string> = { draft: "universityOnboarding.draft", pending: "common.pending", conflict: "universityOnboarding.conflict", approved: "common.approved", missing: "universityOnboarding.missing", confirmed: "common.confirmed" };
const statusClass: Record<Status, string> = { draft: "", pending: "border-amber-100 bg-amber-50 text-amber-900", conflict: "border-rose-100 bg-rose-50 text-rose-800", approved: "border-emerald-100 bg-emerald-50 text-emerald-800", missing: "", confirmed: "border-emerald-100 bg-emerald-50 text-emerald-800" };
const requestPath = "/api/public/university-onboarding";
const perPage = 20;

function* answerBatches(answers: Answer[]) {
  const encoder = new TextEncoder();
  // Leave room for the revision and JSON envelope under the API's 1 MiB body limit.
  const maxBytes = 768 * 1024;
  let batch: Answer[] = [];
  let bytes = 0;
  for (const answer of answers) {
    const size = encoder.encode(JSON.stringify(answer)).byteLength + 1;
    if (batch.length && bytes + size > maxBytes) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(answer);
    bytes += size;
  }
  if (batch.length) yield batch;
}

class RequestError extends Error {
  constructor(readonly code: string) { super(code); }
}

async function result<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: string } | null;
    throw new RequestError(body?.code ?? String(response.status));
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

function problem(error: unknown, t: Translate) {
  const code = error instanceof RequestError ? error.code : "";
  if (code === "ONBOARDING_CHANGED") return t("universityOnboarding.changed");
  if (code === "ONBOARDING_LINK_UNAVAILABLE") return t("universityOnboarding.linkUnavailable");
  if (code === "ONBOARDING_DECISION_UNAVAILABLE") return t("universityOnboarding.independentReview");
  if (code === "ONBOARDING_DEADLINE_SOURCE_REQUIRED") return t("universityOnboarding.deadlineSource");
  if (code === "ONBOARDING_INCOMPLETE") return t("universityOnboarding.incomplete");
  if (code === "ONBOARDING_WORKBOOK_INVALID" || code === "ONBOARDING_WORKBOOK_SCOPE") return t("universityOnboarding.workbookInvalid");
  if (code === "ONBOARDING_AI_DISABLED") return t("universityOnboarding.aiUnavailable");
  if (code === "ONBOARDING_INVALID_VALUE") return t("universityOnboarding.invalidValue");
  if (code === "ONBOARDING_INVALID_DOCUMENT" || code === "413") return t("common.documentProcessingFailed");
  return t("common.error");
}

function StatusBadge({ status, t }: { status: Status; t: Translate }) {
  return <Badge variant="secondary" className={statusClass[status]}>{t(statusLabel[status])}</Badge>;
}

function displayValue(value: string | null | undefined, field: BaseField, t: Translate, choices: OnboardingChoices = {}) {
  if (!value) return "—";
  if (isRule(field.type)) return ruleSummary(field.type, value, choices, t);
  if (value === "none" && field.type === "discountedFee") return t("universityOnboarding.noDiscount");
  return field.currency && field.type !== "refundProcess" ? `${value} ${field.currency}` : value;
}

function AnswerFields({ field, value, onChange, t, choices, sourceOptional = false }: {
  field: BaseField; value: Answer; onChange: (value: Answer) => void; t: Translate; choices: OnboardingChoices; sourceOptional?: boolean;
}) {
  const id = field.key;
  const none = field.type === "discountedFee" && value.value === "none";
  const title = `${t(fieldLabel[field.type])}${field.currency && field.type !== "refundProcess" ? ` (${field.currency})` : ""}`;
  const official = field.type === "deadline" || isRule(field.type) && field.type !== "commission";
  return <div className="grid gap-3 sm:grid-cols-2">
    {isRule(field.type) ? <div className="sm:col-span-2"><OnboardingRuleInputs kind={field.type} value={value.value} choices={choices} update={next => onChange({ ...value, value: next })} t={t} /></div>
      : <div className={field.type === "refundProcess" ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}>
      <Label htmlFor={`${id}-value`}>{title}</Label>
      {field.type === "refundProcess" ? <Textarea id={`${id}-value`} maxLength={3000} rows={3} value={value.value} onChange={e => onChange({ ...value, value: e.target.value })} />
        : <Input id={`${id}-value`} type={field.type === "deadline" ? "date" : "number"} min={field.type === "deadline" ? field.boundary ?? undefined : 0} max={field.type === "discountedFee" ? field.boundary ?? undefined : undefined} step={field.type === "deadline" ? undefined : .01} disabled={none} value={none ? "" : value.value} onChange={e => onChange({ ...value, value: e.target.value })} />}
      {field.type === "discountedFee" && <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={none} onChange={e => onChange({ ...value, value: e.target.checked ? "none" : "" })} />{t("universityOnboarding.noDiscount")}</label>}
      {field.type === "deadline" && field.timezone && <p className="text-xs text-muted-foreground">{field.timezone}</p>}
    </div>}
    <div className="space-y-1.5"><Label htmlFor={`${id}-source`}>{t("common.source")} {sourceOptional && !official && <span className="text-muted-foreground">({t("common.optional")})</span>}</Label>
      <Input id={`${id}-source`} type={official ? "url" : "text"} maxLength={1000} placeholder={official ? "https://…" : undefined} value={value.source} onChange={e => onChange({ ...value, source: e.target.value })} />
    </div>
  </div>;
}

export function UniversityOnboarding({ universityId, year, onBack }: { universityId: number; year: string; onBack: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const queryKey = ["university-onboarding", universityId, year];
  const path = `/api/universities/${universityId}/onboarding/${year}`;
  const query = useQuery({ queryKey, queryFn: async () => result<InternalData>(await apiFetch(path)), refetchOnWindowFocus: false });
  const [modal, setModal] = useState<"request" | "publish" | "excel" | "import" | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [requestSearch, setRequestSearch] = useState("");
  const [requestPage, setRequestPage] = useState(0);
  const [filter, setFilter] = useState<Status | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<string>();
  const [draft, setDraft] = useState<Answer>();
  const [invitation, setInvitation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [workbook, setWorkbook] = useState<WorkbookPreview>();
  const [aiPolicy, setAiPolicy] = useState<AiPolicy>();
  const [aiReference, setAiReference] = useState("");
  const data = query.data;
  const fields = data?.fields ?? [];
  const ready = fields.filter(field => field.status === "confirmed" || field.status === "approved").length;
  const pending = fields.filter(field => field.status === "pending");
  const approvable = pending.filter(field => field.canApprove);
  const requestable = fields.filter(field => field.type !== "commission" && (!field.proposal || field.status === "draft" && field.proposal.actor === "partner"));
  const requestTerm = requestSearch.trim().toLocaleLowerCase();
  const requestResults = requestable.filter(field => !requestTerm || `${field.scope} ${t(fieldLabel[field.type])}`.toLocaleLowerCase().includes(requestTerm));
  const requestResultKeys = new Set(requestResults.map(field => field.key));
  const chosenKeys = new Set(chosen);
  const requestSelection = pageSelectionState([...requestResultKeys], key => chosenKeys.has(key));
  const missing = fields.filter(field => field.status === "missing").length;
  const conflicts = fields.filter(field => field.status === "conflict").length;
  const packageFields = fields.filter(field => field.proposal || data?.requested.includes(field.key));
  const publishable = packageFields.length > 0 && packageFields.every(field => field.status === "approved");
  const selected = fields.find(field => field.key === selection);
  const view = fields.filter(field => (filter === "all" || field.status === filter) && (!search || `${field.scope} ${t(fieldLabel[field.type])}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
  const readableInvitation = invitation && new URL(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/university-onboarding#${invitation}`, window.location.origin).toString();
  const teamLink = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/staff/university-onboarding/${universityId}/${year}`, window.location.origin).toString();

  async function mutate<T = void>(operation: string, body: object, finish?: (payload: T) => void) {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      const payload = await result<T>(await apiFetch(`${path}/${operation}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, revision: data.revision }) }));
      finish?.(payload);
      await queryClient.invalidateQueries({ queryKey });
    } catch (error) { setError(problem(error, t)); }
    finally { setBusy(false); }
  }

  async function download(templateKeys?: string[]) {
    try {
      const response = await apiFetch(templateKeys ? `${path}/excel-workbook?fields=${encodeURIComponent(templateKeys.join(","))}` : `${path}/excel`);
      if (!response.ok) await result(response);
      const address = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = address;
      link.download = `University-${universityId}-Onboarding.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(address), 30_000);
    } catch (error) { setError(problem(error, t)); }
  }

  async function previewWorkbook(file: File | undefined) {
    if (!file) return;
    setError("");
    setWorkbook(undefined);
    if (!/\.xlsx$/i.test(file.name) || !file.size || file.size > 5 * 1024 * 1024) { setError(t("universityOnboarding.workbookInvalid")); return; }
    setBusy(true);
    try {
      const response = await apiFetch(`${path}/excel-import-preview`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
      setWorkbook(await result<WorkbookPreview>(response));
    } catch (error) { setError(problem(error, t)); }
    finally { setBusy(false); }
  }

  async function readDocument() {
    if (!selected || !data || busy) return;
    setBusy(true);
    setError("");
    const endpoint = `${path}/document-ai/${encodeURIComponent(selected.key)}`;
    try {
      if (!aiPolicy) {
        setAiPolicy(await result<AiPolicy>(await apiFetch(`${endpoint}?revision=${data.revision}`)));
      } else {
        const response = await apiFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: data.revision, policyHash: aiPolicy.hash }) });
        const proposal = await result<{ value: string | null; page: number | null; document: string }>(response);
        setAiPolicy(undefined);
        if (proposal.value && proposal.page) {
          setAiReference(`${proposal.document} · ${t("universityOnboarding.page")} ${proposal.page}`);
          setDraft({ key: selected.key, value: proposal.value, source: selected.proposal?.source ?? "" });
        } else setError(t("universityOnboarding.aiNoValue"));
      }
    } catch (error) { setError(problem(error, t)); }
    finally { setBusy(false); }
  }

  function openRequest() {
    setInvitation("");
    setError("");
    setRequestSearch("");
    setRequestPage(0);
    const available = new Set(requestable.map(field => field.key));
    setChosen((data?.requested ?? []).filter(key => available.has(key)));
    setModal("request");
  }

  return <div className="space-y-4" data-testid="university-onboarding">
    <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="size-4 rtl:rotate-180" />{t("common.universities")}</Button>
    {query.isPending ? <p role="status">{t("common.loading")}</p> : query.isError || !data ? <p role="alert" className="text-destructive">{problem(query.error, t)}</p> : <>
      <Card className="flex flex-wrap items-start justify-between gap-4 p-4">
        <div className="flex items-start gap-3"><div className="rounded-lg bg-primary/10 p-2 text-primary"><GraduationCap className="size-5" /></div><div><h3 className="text-lg font-semibold">{data.university.name}</h3><p className="text-sm text-muted-foreground">{t("universityOnboarding.title")} · {data.academicYear}–{data.academicYear + 1}</p></div></div>
        {data.canManage && <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => { void navigator.clipboard.writeText(teamLink).catch(() => setError(t("common.error"))); }}>{t("dashboard.work")} · {t("common.copy")}</Button><Button variant="outline" onClick={() => setModal("excel")}><FileSpreadsheet className="size-4" />{t("universityOnboarding.excelPreview")}</Button><Button variant="outline" onClick={() => { setError(""); setWorkbook(undefined); setModal("import"); }}>{t("universityOnboarding.workbookImport")}</Button><Button onClick={openRequest} disabled={!!data.publishedAt || requestable.length === 0}><Link2 className="size-4" />{t("universityOnboarding.request")}</Button></div>}
      </Card>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[[t("universityOnboarding.readiness"), `${ready} / ${fields.length}`, "border-t-blue-500"], [t("universityOnboarding.missing"), missing, "border-t-slate-400"], [t("universityOnboarding.conflict"), conflicts, "border-t-rose-400"], [t("common.pending"), pending.length, "border-t-amber-400"]].map(([label, value, color]) => <Card key={label} className={`border-t-2 p-3 ${color}`}><p className="text-xs font-medium text-muted-foreground">{label}</p><p className="mt-1 text-xl font-bold tabular-nums">{value}</p></Card>)}
      </div>
      <Card className="min-w-0 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">{t("universityOnboarding.reviewQueue")}</h3>
          {data.canManage && <Button variant="outline" size="sm" disabled={busy || !!data.publishedAt || !approvable.length} onClick={() => void mutate("decision", { fields: approvable.map(field => field.key), decision: "approve" })}><Check className="size-4" />{t("universityOnboarding.approveValid", { count: approvable.length })}</Button>}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2"><Input className="w-full sm:w-52" aria-label={t("common.search")} placeholder={t("common.searchPlaceholder")} value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /><select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label={t("common.status")} value={filter} onChange={e => { setFilter(e.target.value as Status | "all"); setPage(0); }}><option value="all">{t("common.all")}</option>{Object.entries(statusLabel).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></div>
        <div className="mt-3 overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[590px] text-start text-xs"><thead className="bg-muted/60 text-muted-foreground"><tr>{["common.name", "common.current", "universityOnboarding.proposed", "common.source", "common.status", "common.actions"].map(key => <th scope="col" key={key} className="p-2 text-start font-semibold">{t(key)}</th>)}</tr></thead>
            <tbody className="divide-y">
              {view.slice(page * perPage, (page + 1) * perPage).map(field => <tr key={field.key} className="align-top hover:bg-muted/20">
                <td className="p-2"><strong>{t(fieldLabel[field.type])}</strong><p className="text-muted-foreground">{field.scope}</p></td><td className="max-w-52 whitespace-pre-wrap break-words p-2">{displayValue(field.current, field, t, data.choices)}</td><td className="max-w-52 whitespace-pre-wrap break-words p-2">{displayValue(field.proposal?.value, field, t, data.choices)}</td><td className="max-w-44 break-words p-2">{field.proposal?.source || field.source || "—"}</td><td className="p-2"><StatusBadge status={field.status} t={t} /></td><td className="p-2"><Button size="sm" variant="outline" onClick={() => { setDraft(undefined); setSelection(field.key); }}>{t("common.view")}</Button></td>
              </tr>)}
              {!view.length && <tr><td colSpan={6} className="p-5 text-muted-foreground">{t("common.noResults")}</td></tr>}
            </tbody>
          </table>
        </div>
        {view.length > perPage && <div className="mt-3 flex items-center justify-end gap-2"><Button size="sm" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{t("common.previous")}</Button><span className="text-xs tabular-nums">{page + 1} / {Math.ceil(view.length / perPage)}</span><Button size="sm" variant="outline" disabled={(page + 1) * perPage >= view.length} onClick={() => setPage(page + 1)}>{t("common.next")}</Button></div>}
      </Card>
      {data.canManage && <Card className="flex flex-wrap items-center justify-between gap-3 p-4"><div><h3 className="font-semibold">{t("universityOnboarding.publication")}</h3><p className="text-sm text-muted-foreground">{data.publishedAt ? new Date(data.publishedAt).toLocaleString() : publishable ? t("common.approved") : t("universityOnboarding.incomplete")}</p></div><div className="flex flex-wrap gap-2">{data.activeLink && <Button variant="outline" disabled={busy} onClick={() => void mutate("revoke", {}, () => setInvitation(""))}>{t("universityOnboarding.revoke")}</Button>}<Button disabled={!publishable || busy || !!data.publishedAt} onClick={() => setModal("publish")}>{t("universityOnboarding.publish")}</Button></div></Card>}
      <Dialog open={!!selected} onOpenChange={open => { if (!open && !busy) { setDraft(undefined); setSelection(undefined); setAiPolicy(undefined); setAiReference(""); setError(""); } }}>
        {selected && <DialogContent className="max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>{t(fieldLabel[selected.type])}</DialogTitle><p className="text-sm text-muted-foreground">{selected.scope}</p></DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2"><div className="rounded-md border bg-muted/40 p-3"><p className="text-xs text-muted-foreground">{t("common.current")}</p><p className="whitespace-pre-wrap break-words font-medium">{displayValue(selected.current, selected, t, data.choices)}</p><p className="break-words text-xs text-muted-foreground">{selected.source}</p></div><div className="rounded-md border bg-primary/5 p-3"><p className="text-xs text-muted-foreground">{t("universityOnboarding.proposed")}</p><p className="whitespace-pre-wrap break-words font-medium">{displayValue(selected.proposal?.value, selected, t, data.choices)}</p><p className="break-words text-xs text-muted-foreground">{selected.proposal?.source}</p>{selected.proposal && <p className="mt-1 text-xs">{t(selected.proposal.actor === "partner" ? "common.university" : "dashboard.work")}</p>}</div></div>
          {selected.proposal?.document && selected.status !== "draft" && <a className="break-all text-sm text-primary underline" href={`${path}/documents/${encodeURIComponent(selected.key)}`}>{selected.proposal.document.name}</a>}
          {data.canManage && selected.status === "pending" && selected.proposal?.document?.name.toLowerCase().endsWith(".pdf") && !draft && <div className="space-y-2 rounded-md border p-3">
            {aiPolicy && <p className="text-xs text-muted-foreground">{t("universityOnboarding.aiProvider")} · {aiPolicy.providers.map(target => `${target.provider} / ${target.model}`).join(", ")}</p>}
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void readDocument()}>{t(aiPolicy ? "universityOnboarding.aiRun" : "universityOnboarding.aiRead")}</Button>
          </div>}
          {aiReference && <p className="text-sm text-muted-foreground">{aiReference}</p>}
          {draft && <AnswerFields field={selected} value={draft} onChange={setDraft} t={t} choices={data.choices} />}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {!data.publishedAt && <DialogFooter>
            {draft ? <Button disabled={busy || !draft.value || !draft.source.trim()} onClick={() => void mutate("entry", { answer: draft }, () => setDraft(undefined))}>{t("common.save")}</Button> : <>
              {(selected.status === "missing" || selected.status === "confirmed" || selected.status === "pending") && <Button variant="outline" disabled={busy} onClick={() => { setError(""); setDraft({ key: selected.key, value: selected.proposal?.value ?? selected.current ?? "", source: selected.proposal?.source ?? "" }); }}>{t("common.edit")}</Button>}
              {data.canManage && selected.status === "conflict" && selected.current != null && <Button variant="outline" disabled={busy} onClick={() => void mutate("decision", { fields: [selected.key], decision: "keep" })}>{t("universityOnboarding.keep")}</Button>}
              {data.canManage && selected.status === "pending" && <Button disabled={busy} onClick={() => void mutate("decision", { fields: [selected.key], decision: "approve" })}>{t("universityOnboarding.approve")}</Button>}
            </>}
          </DialogFooter>}
        </DialogContent>}
      </Dialog>
      <Dialog open={!!modal} onOpenChange={open => { if (!open && !busy) { setModal(null); setInvitation(""); setWorkbook(undefined); setError(""); } }}>
        <DialogContent className="max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>{t(modal === "request" ? "universityOnboarding.request" : modal === "excel" ? "universityOnboarding.excelPreview" : modal === "import" ? "universityOnboarding.workbookImport" : "universityOnboarding.publish")}</DialogTitle></DialogHeader>
          {modal === "request" && (invitation ? <div className="space-y-3"><Input aria-label={t("universityOnboarding.request")} readOnly value={readableInvitation} onFocus={e => e.target.select()} /><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => { void navigator.clipboard.writeText(readableInvitation).catch(() => setError(t("common.error"))); }}>{t("common.copy")}</Button><Button asChild><a href={readableInvitation} target="_blank" rel="noreferrer">{t("common.preview")}</a></Button></div></div> : <>
            <p className="text-sm text-muted-foreground">{t("universityOnboarding.requestHint")}</p>
            <Input aria-label={t("common.search")} placeholder={t("common.searchPlaceholder")} value={requestSearch} onChange={e => { setRequestSearch(e.target.value); setRequestPage(0); }} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="university-request-select-all" className="flex items-center gap-2 text-sm font-medium">
                <Checkbox id="university-request-select-all" checked={requestSelection} disabled={!requestResultKeys.size} onCheckedChange={checked => {
                  setChosen(current => checked ? [...new Set([...current, ...requestResultKeys])] : current.filter(key => !requestResultKeys.has(key)));
                }} />
                {t("catalogPage.selectAllItems", { n: requestResultKeys.size })}
              </label>
              {chosen.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => setChosen([])}>{t("catalogPage.clearSelection")}</Button>}
            </div>
            <div className="max-h-64 space-y-1 overflow-auto">{requestResults.slice(requestPage * perPage, (requestPage + 1) * perPage).map(field => <label key={field.key} className="flex items-start gap-2 rounded-md border p-2 text-sm"><input type="checkbox" checked={chosenKeys.has(field.key)} onChange={e => {
              const checked = e.target.checked;
              setChosen(current => checked ? [...new Set([...current, field.key])] : current.filter(key => key !== field.key));
            }} /><span>{t(fieldLabel[field.type])} · {field.scope}</span></label>)}</div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{t("common.selectedCount", { n: chosen.length })}</span>{requestResults.length > perPage && <div className="flex gap-2"><Button variant="outline" size="sm" disabled={!requestPage} onClick={() => setRequestPage(requestPage - 1)}>{t("common.previous")}</Button><Button variant="outline" size="sm" disabled={(requestPage + 1) * perPage >= requestResults.length} onClick={() => setRequestPage(requestPage + 1)}>{t("common.next")}</Button></div>}</div>
            <DialogFooter><Button disabled={busy || !chosen.length} onClick={() => void mutate<{ token: string }>("request", { fields: chosen }, payload => setInvitation(payload.token))}>{t("common.create")}</Button></DialogFooter>
          </>)}
          {modal === "excel" && <><div className="max-h-64 space-y-2 overflow-auto">{packageFields.filter(field => field.status === "approved").map(field => <div key={field.key} className="rounded border p-2 text-sm">{field.scope} · {t(fieldLabel[field.type])}<p className="break-words text-muted-foreground">{displayValue(field.proposal?.value, field, t, data.choices)}</p></div>)}</div><DialogFooter><Button disabled={!publishable && !data.publishedAt} onClick={() => void download()}>{t("common.download")}</Button></DialogFooter></>}
          {modal === "publish" && <><p className="text-sm text-muted-foreground">{t("universityOnboarding.publishConfirm")}</p><DialogFooter><Button disabled={busy || !publishable} onClick={() => void mutate("publish", {}, () => setModal(null))}>{t("common.confirm")}</Button></DialogFooter></>}
          {modal === "import" && <>
            <p className="text-sm text-muted-foreground">{t("universityOnboarding.workbookHint")}</p>
            <Button type="button" variant="outline" disabled={busy || !view.length || !!data.publishedAt} onClick={() => void download(view.slice(page * perPage, (page + 1) * perPage).map(field => field.key))}><FileSpreadsheet className="size-4" />{t("universityOnboarding.workbookTemplate")}</Button>
            <Input aria-label={t("universityOnboarding.workbookImport")} type="file" accept=".xlsx" disabled={busy || !!data.publishedAt} onChange={event => void previewWorkbook(event.target.files?.[0])} />
            {workbook && <div className="max-h-64 space-y-2 overflow-auto">
              {!workbook.changes.length && <p className="text-sm text-muted-foreground">{t("common.noResults")}</p>}
              {workbook.changes.map(change => {
                const field = fields.find(option => option.key === change.key);
                if (!field) return null;
                return <div className="rounded-md border p-2 text-sm" key={change.key}><strong>{t(fieldLabel[field.type])} · {change.scope}</strong><p>{displayValue(change.current, field, t, data.choices)} → {displayValue(change.answer.value, field, t, data.choices)}</p><p className="break-all text-xs text-muted-foreground">{change.answer.source}</p></div>;
              })}
            </div>}
            <DialogFooter><Button disabled={busy || !workbook?.changes.length || workbook.revision !== data.revision} onClick={() => workbook && void mutate("excel-import", { answers: workbook.changes.map(change => change.answer) }, () => { setWorkbook(undefined); setModal(null); })}>{t("universityOnboarding.workbookSubmit")}</Button></DialogFooter>
          </>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </DialogContent>
      </Dialog>
    </>}
  </div>;
}

export function UniversityPartnerForm() {
  const { t } = useI18n();
  const [token] = useState(() => location.hash.slice(1));
  const headers = { "X-University-Onboarding-Token": token };
  const query = useQuery({ queryKey: ["university-partner-form"], queryFn: async () => result<PublicData>(await fetch(requestPath, { headers, credentials: "omit", cache: "no-store" })), enabled: /^[A-Za-z0-9_-]{43}$/.test(token), refetchOnWindowFocus: false, retry: false, staleTime: 0, gcTime: 0 });
  const [draft, setDraft] = useState<Record<string, Answer>>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const [savedDocuments, setSavedDocuments] = useState<Record<string, string>>({});
  const [drag, setDrag] = useState("");
  const [revision, setRevision] = useState<number>();
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [logoUnavailable, setLogoUnavailable] = useState(false);
  const savedAnswers = useRef(new Map<string, Answer>());
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const data = query.data;
  const received = submitted || Boolean(data?.submittedAt);
  const total = data?.fields.length ?? 0;
  const started = data?.fields.filter(field => (draft[field.key]?.value ?? field.value).trim()).length ?? 0;
  const progressLabel = t("universityOnboarding.partnerProgress", { count: started, total });

  function selectFile(key: string, selection: FileList | null) {
    const file = selection?.[0];
    if (!file) return;
    if (selection.length !== 1 || !/\.(pdf|xlsx|docx)$/i.test(file.name) || file.size === 0 || file.size > 5 * 1024 * 1024) { setError(t("common.documentProcessingFailed")); return; }
    setError("");
    setFiles(current => ({ ...current, [key]: file }));
  }

  async function save(event: FormEvent<HTMLFormElement> | null, submit: boolean) {
    event?.preventDefault();
    if (!data || busy || submitted) return;
    setBusy(true);
    setError("");
    setFeedback("");
    let activeRevision = revision ?? data.revision;
    const fieldsByKey = new Map(data.fields.map(field => [field.key, field]));
    const answers = Object.values(draft).filter(answer => {
      const saved = savedAnswers.current.get(answer.key) ?? fieldsByKey.get(answer.key);
      return saved && answer.value !== "" && (answer.value !== saved.value || answer.source !== saved.source);
    });
    try {
      const patch = async (send: boolean, payload: Answer[]) => result<{ revision: number }>(await fetch(requestPath, { method: "PATCH", headers: { ...headers, "Content-Type": "application/json" }, credentials: "omit", body: JSON.stringify({ revision: activeRevision, answers: payload, submit: send }) }));
      for (const batch of answerBatches(answers)) {
        activeRevision = (await patch(false, batch)).revision;
        for (const answer of batch) savedAnswers.current.set(answer.key, answer);
        setRevision(activeRevision);
      }
      for (const [key, file] of Object.entries(files)) {
        if (!(draft[key] ?? fieldsByKey.get(key))?.value) { setError(t("universityOnboarding.incomplete")); return; }
        const uploaded = await result<{ revision: number; name: string }>(await fetch(`${requestPath}/documents/${encodeURIComponent(key)}`, {
          method: "PUT", credentials: "omit", headers: { ...headers, "Content-Type": "application/octet-stream", "X-Onboarding-Revision": String(activeRevision), "X-Onboarding-Filename": encodeURIComponent(file.name) }, body: file,
        }));
        activeRevision = uploaded.revision;
        setRevision(activeRevision);
        setSavedDocuments(current => ({ ...current, [key]: uploaded.name }));
        setFiles(current => { const next = { ...current }; delete next[key]; return next; });
      }
      if (submit) { await patch(true, []); setSubmitted(true); }
      else setFeedback(t("common.saved"));
    } catch (error) { setError(problem(error, t)); }
    finally { setBusy(false); }
  }

  return (
    <div className="min-h-screen bg-[#f2f5fa] text-foreground dark:bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-[960px] items-center px-4 py-4 sm:px-6">
          {logoUnavailable ? (
            <span className="flex h-10 items-center gap-2 font-semibold text-primary">
              <GraduationCap aria-hidden="true" className="size-5" /> Find &amp; Study
            </span>
          ) : (
            <img src="/api/settings/branding/logo?variant=header" alt="Find & Study" onError={() => setLogoUnavailable(true)} className="h-10 max-w-44 object-contain object-start" />
          )}
        </div>
      </header>
      <main className="mx-auto max-w-[960px] space-y-5 px-4 pb-10 pt-6 sm:px-6 sm:pt-8">
        {query.isLoading ? (
          <p role="status">{t("common.loading")}</p>
        ) : !data || query.isError ? (
          <Card className="p-5"><p role="alert">{query.isError ? problem(query.error, t) : t("universityOnboarding.linkUnavailable")}</p></Card>
        ) : received ? (
          <Card className="rounded-3xl px-5 py-10 text-center shadow-sm sm:px-10 sm:py-14">
            <CircleCheck aria-hidden="true" className="mx-auto mb-4 size-11 text-emerald-600 dark:text-emerald-400" />
            <p className="text-sm font-semibold text-muted-foreground">{data.university.name} · {data.academicYear}–{data.academicYear + 1}</p>
            <h1 className="mt-2 text-pretty text-2xl font-bold tracking-tight sm:text-3xl">{t("universityOnboarding.received")}</h1>
            <p className="mt-3 text-muted-foreground">{t("universityOnboarding.partnerHint")}</p>
          </Card>
        ) : (
          <>
            <header className="rounded-3xl bg-gradient-to-br from-[#102856] to-[#204d99] p-5 text-white shadow-sm sm:p-8">
              <div className="flex items-start gap-3 text-sm font-medium text-blue-100 sm:gap-4">
                <GraduationCap aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
                <p>{data.university.name} · {data.academicYear}–{data.academicYear + 1}</p>
              </div>
              <h1 className="mt-3 text-pretty text-3xl font-bold leading-tight tracking-tight sm:text-4xl">{t("universityOnboarding.openQuestions", { count: total })}</h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-blue-50 sm:text-base">{t("universityOnboarding.partnerResume")}</p>
              {total > 0 && (
                <div className="mt-5 max-w-sm space-y-2">
                  <p className="text-sm font-medium text-blue-50" aria-live="polite">{progressLabel}</p>
                  <progress className="block h-1.5 w-full overflow-hidden rounded-full accent-sky-200 [&::-webkit-progress-bar]:bg-white/25 [&::-webkit-progress-value]:bg-sky-200" value={started} max={total} aria-label={progressLabel} />
                </div>
              )}
            </header>

            <aside className="flex items-start gap-3 rounded-2xl border border-blue-200 bg-card p-4 shadow-sm dark:border-blue-900 sm:gap-4 sm:p-5">
              <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                <Sparkles aria-hidden="true" className="size-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold">{t("universityOnboarding.partnerPdfTitle")}</h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">{t("universityOnboarding.partnerPdfHint")}</p>
              </div>
            </aside>

            <form className="space-y-4" onSubmit={event => void save(event, true)}>
              {data.fields.slice(page * perPage, (page + 1) * perPage).map(field => {
                const answer = draft[field.key] ?? { key: field.key, value: field.value, source: field.source };
                const savedName = savedDocuments[field.key] || field.document;
                const fileName = files[field.key]?.name || savedName;
                const canAttach = !savedName && !busy;
                const attachmentStyle = fileName
                  ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : "border-dashed border-blue-200 dark:border-blue-900 " + (drag === field.key ? "bg-blue-100 dark:bg-blue-950" : "bg-slate-50 dark:bg-muted/30");

                return (
                  <Card key={field.key} data-testid="partner-question" className="min-w-0 rounded-2xl p-4 shadow-sm sm:p-6">
                    <div className="mb-5 border-b pb-4">
                      <h2 className="text-lg font-semibold leading-snug sm:text-xl">{t(fieldLabel[field.type])}</h2>
                      <p className="mt-1 break-words text-sm text-muted-foreground">{field.scope}</p>
                    </div>
                    <AnswerFields field={field} value={answer} onChange={value => setDraft(current => ({ ...current, [field.key]: value }))} t={t} choices={data.choices} sourceOptional />
                    <div
                      className={"mt-5 flex flex-wrap items-center gap-3 rounded-xl border p-3 sm:px-4 " + attachmentStyle}
                      onDragOver={event => {
                        if (canAttach) {
                          event.preventDefault();
                          setDrag(field.key);
                        }
                      }}
                      onDragLeave={() => setDrag("")}
                      onDrop={event => {
                        event.preventDefault();
                        setDrag("");
                        if (canAttach) selectFile(field.key, event.dataTransfer.files);
                      }}
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-card text-primary">
                        {fileName ? <FileText aria-hidden="true" className="size-4" /> : <Upload aria-hidden="true" className="size-4" />}
                      </span>
                      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <p className="text-sm font-medium">{t("universityOnboarding.sourceDocument")}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">{fileName || "PDF · XLSX · DOCX · 5 MB"}</p>
                      </div>
                      {!savedName && (
                        <>
                          <input type="file" className="sr-only" tabIndex={-1} aria-label={t("universityOnboarding.sourceDocument")} accept=".pdf,.xlsx,.docx" ref={node => { fileInputs.current[field.key] = node; }} onChange={event => { selectFile(field.key, event.target.files); event.target.value = ""; }} />
                          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => fileInputs.current[field.key]?.click()}>{t("common.upload")}</Button>
                        </>
                      )}
                      {files[field.key] && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setFiles(current => { const next = { ...current }; delete next[field.key]; return next; })}>{t("common.remove")}</Button>}
                    </div>
                  </Card>
                );
              })}

              <footer className="space-y-3 rounded-2xl border bg-card p-3 shadow-sm sm:p-4">
                {feedback && <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-400">{feedback}</p>}
                {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {total > perPage && (
                    <nav className="flex items-center gap-2" aria-label={t("a11y.pagination")}>
                      <Button type="button" variant="outline" size="sm" disabled={busy || page === 0} onClick={() => setPage(current => current - 1)}>{t("common.previous")}</Button>
                      <span className="text-sm text-muted-foreground" aria-live="polite">{page + 1} / {Math.ceil(total / perPage)}</span>
                      <Button type="button" variant="outline" size="sm" disabled={busy || (page + 1) * perPage >= total} onClick={() => setPage(current => current + 1)}>{t("common.next")}</Button>
                    </nav>
                  )}
                  <div className="ms-auto flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => void save(null, false)}><Save aria-hidden="true" className="size-4" />{t("universityOnboarding.saveDraft")}</Button>
                    <Button type="submit" disabled={busy}>{t("common.submit")}<ArrowRight aria-hidden="true" className="size-4 rtl:rotate-180" /></Button>
                  </div>
                </div>
              </footer>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
