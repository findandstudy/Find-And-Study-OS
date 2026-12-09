import { existingProgrammeRevisionScope, partnerIntakeFields, type PartnerAudienceDrafts, type PartnerIntakeView, type PartnerProgrammePublication, type PartnerProgramRow } from "@workspace/api-zod/university-partner-intake";
import { PartnerDocumentIntake, partnerIntakeFieldTitle } from "./PartnerDocumentIntake";
import { PartnerProgrammeList } from "./PartnerProgrammeReview";
import { PartnerAudiencePreview } from "./PartnerAudiencePreview";
import { PartnerCatalogPreview } from "./PartnerCatalogPreview";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Banknote, Check, CircleCheck, ClipboardCheck, FileSpreadsheet, FileText, GraduationCap, Link2, Save, Sparkles, Upload } from "lucide-react";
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
type InternalField = BaseField & { current: string | null; source: string | null; status: Status; canApprove: boolean; proposal: null | { value: string; source: string; actor: "staff" | "partner"; decision?: "approve" | "keep"; document: null | { name: string; page?: number } } };
type SetupDocument = { id: string; name: string; type: string; size: number };
type Answer = { key: string; value: string; source: string };
type PublicField = BaseField & Answer & { document?: string };
type InternalData = { university: { name: string }; academicYear: number; revision: number; canManage: boolean; canPublish?: boolean; fields: InternalField[]; choices: OnboardingChoices; requested: string[]; activeLink: boolean; expiresAt?: string; publishedAt?: string; submittedAt?: string; setupDocuments: SetupDocument[] | null; canCollectPartnerDocuments?: boolean; partnerIntake?: PartnerIntakeView | null; canReviewPartnerIntake?: boolean; canPreviewPartnerCatalogue?: boolean; programmeCatalogue?: PartnerProgrammePublication; partnerCurrent?: { process: string | null; deposit: string | null }; audienceDraftEnabled?: boolean; audienceDrafts?: PartnerAudienceDrafts };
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

type OnboardingScreenProps = { universityId: number; year: string; onBack: () => void; preferPending?: boolean };
type OnboardingPeriod = { year: number; pending: boolean };

export function UniversityOnboarding({ universityId, year, onBack, preferPending }: OnboardingScreenProps) {
  const { lang } = useI18n();
  const [selectedYear, setSelectedYear] = useState<string>();
  const periodsQuery = useQuery({
    queryKey: ["university-onboarding-periods", universityId],
    queryFn: async () => result<OnboardingPeriod[]>(await apiFetch("/api/universities/" + universityId + "/onboarding-periods", { cache: "no-store" })),
    staleTime: 0, refetchOnWindowFocus: true, retry: false,
  });
  const periods = periodsQuery.data ?? [];
  const [openedYear, setOpenedYear] = useState<string>();
  const firstYear = (preferPending ? periods.find(period => period.pending)?.year.toString() : undefined) ?? year;
  const activeYear = selectedYear ?? openedYear ?? firstYear;
  useEffect(() => {
    if (periodsQuery.isFetchedAfterMount) setOpenedYear(previous => previous ?? firstYear);
  }, [firstYear, periodsQuery.isFetchedAfterMount]);
  const years = [...new Set([Number(year), ...periods.map(period => period.year)])].sort((a, b) => b - a);
  if (preferPending && !periodsQuery.isFetchedAfterMount) return <p role="status">{lang === "tr" ? "Dönemler yükleniyor…" : "Loading periods…"}</p>;
  return <OnboardingReview key={universityId + ":" + activeYear} universityId={universityId} year={activeYear} onBack={onBack}
    periodControl={<label className="flex flex-wrap items-center gap-2 text-sm font-medium">
      {lang === "tr" ? "Akademik dönem" : "Academic year"}
      <select className="h-9 rounded-md border bg-background px-2 font-normal" value={activeYear} onChange={event => setSelectedYear(event.target.value)}>
        {years.map(option => <option key={option} value={option}>{option}–{option + 1}
          {periods.some(period => period.year === option && period.pending) ? (lang === "tr" ? " · İnceleme bekliyor" : " · Awaiting review") : ""}</option>)}
      </select>
    </label>} />;
}

function OnboardingReview({ universityId, year, onBack, periodControl }: OnboardingScreenProps & { periodControl: ReactNode }) {
  const { t, lang } = useI18n();
  const queryClient = useQueryClient();
  const queryKey = ["university-onboarding", universityId, year];
  const path = `/api/universities/${universityId}/onboarding/${year}`;
  const query = useQuery({
    queryKey, queryFn: async () => result<InternalData>(await apiFetch(path, { cache: "no-store" })),
    staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true,
    refetchInterval: current => current.state.data?.partnerIntake && !current.state.data.partnerIntake.submittedAt ? 10_000 : false,
  });
  const [modal, setModal] = useState<"request" | "publish" | "excel" | "import" | null>(null);
  const [partnerAction, setPartnerAction] = useState<"approve" | "publish">();
  const [programmeRequest, setProgrammeRequest] = useState<{ row: PartnerProgramRow }>();
  const [preferredAudienceLocale, setAudienceLocale] = useState<"en" | "tr">();
  const [preparingAudience, setPreparingAudience] = useState(false);
  const [publishRevision, setPublishRevision] = useState<number>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [requestSearch, setRequestSearch] = useState("");
  const [requestPage, setRequestPage] = useState(0);
  const [filter, setFilter] = useState<Status | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<string>();
  const [draft, setDraft] = useState<Answer>();
  const [invitation, setInvitation] = useState("");
  const [partnerInvitation, setPartnerInvitation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [workbook, setWorkbook] = useState<WorkbookPreview>();
  const [aiPolicy, setAiPolicy] = useState<AiPolicy>();
  const [aiReference, setAiReference] = useState("");
  const [setupAI, setSetupAI] = useState<{ document: SetupDocument; fields: string[]; policy?: AiPolicy }>();
  const [setupSearch, setSetupSearch] = useState("");
  const [setupResult, setSetupResult] = useState<number>();
  const [programmeSelection, setProgrammeSelection] = useState<string[]>();
  const data = query.data;
  const panelLocale = lang === "tr" ? "tr" : "en";
  const fallbackLocale = panelLocale === "tr" ? "en" : "tr";
  const audienceLocale = preferredAudienceLocale ??
    (data?.audienceDrafts?.[fallbackLocale] && !data.audienceDrafts[panelLocale] ? fallbackLocale : panelLocale);
  const audienceDraft = data?.audienceDrafts?.[audienceLocale];
  const fields = data?.fields ?? [];
  const ready = fields.filter(field => field.status === "confirmed" || field.status === "approved").length;
  const pending = fields.filter(field => field.status === "pending");
  const setupScope = fields.filter(field => field.type !== "commission" && !field.proposal &&
    `${field.scope} ${t(fieldLabel[field.type])}`.toLocaleLowerCase().includes(setupSearch.trim().toLocaleLowerCase()));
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
  const approvedChanges = packageFields.filter(field => field.status === "approved" && field.proposal?.decision === "approve");
  const canConfirmPublication = (data?.canPublish ?? data?.setupDocuments == null) && publishable &&
    (data?.setupDocuments == null || approvedChanges.length > 0) && !data?.publishedAt;
  const selected = fields.find(field => field.key === selection);
  const view = fields.filter(field => (filter === "all" || field.status === filter) && (!search || `${field.scope} ${t(fieldLabel[field.type])}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
  const readableInvitation = invitation && new URL(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/university-onboarding#${invitation}`, window.location.origin).toString();
  const bulkPath = new URL(import.meta.env.BASE_URL.replace(/\/$/, "") + "/university-onboarding", window.location.origin);
  bulkPath.searchParams.set("mode", "documents");
  bulkPath.hash = partnerInvitation;
  const teamLink = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/staff/university-onboarding/${universityId}/${year}`, window.location.origin).toString();
  const programmeRevision = data?.partnerIntake?.programmeRevision;
  const republishingProgrammes = Boolean(data?.publishedAt && programmeRevision);
  const programmeCatalogue = data?.programmeCatalogue;
  const existingProgrammeIds = programmeCatalogue?.existingProgrammeIds;
  const existingProgrammeReview = existingProgrammeIds !== undefined;
  const programmesForApproval = (programmeSelection ?? programmeCatalogue?.suggestedIds ?? []).filter(id => {
    const status = programmeCatalogue?.rows[id]?.status;
    return (!existingProgrammeIds || existingProgrammeIds.includes(id)) && (status === "create" || status === "update");
  });
  const programmeApproval = programmeCatalogue?.approval;
  const approvedExistingRevision = existingProgrammeReview && !!programmeApproval;
  const programmeActionIds = partnerAction === "approve" ? programmesForApproval : programmeApproval?.proposalIds ?? [];
  const programmesInAction = data?.partnerIntake?.programs?.filter(row => programmeActionIds.includes(row.id)) ?? [];

  async function mutate<T = void>(operation: string, body: object, finish?: (payload: T) => void) {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      const payload = await result<T>(await apiFetch(`${path}/${operation}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, revision: data.revision }) }));
      finish?.(payload);
      await Promise.all([queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ["university-onboarding-periods", universityId] }),
        ...(operation === "partner-intake/publish" ?
          ["programs", "course-finder", "course-finder-filters"].map(key => queryClient.invalidateQueries({ queryKey: [key] })) : [])]);
    } catch (error) {
      const code = error instanceof RequestError ? error.code : "";
      if (code === "ONBOARDING_AUDIENCE_UNAVAILABLE") {
        setError(lang === "tr" ? "Öğrenci ve acente metinleri hazırlanamadı. Yeniden deneyin." : "The student and agent drafts could not be prepared. Try again.");
      } else if (code === "ONBOARDING_AUDIENCE_DRAFT_REQUIRED") {
        setError(lang === "tr" ? "Bu dilde öğrenci başvuru metnini hazırlayın." : "Prepare the student admissions draft in this language.");
      } else if (code === "ONBOARDING_AUDIENCE_TOO_LARGE") {
        setError(lang === "tr" ? "Bu bilgi paketi tek seferde metin hazırlamak için çok büyük." : "This information package is too large to prepare in one request.");
      } else if (code === "ONBOARDING_INVALID_CATALOG_OPTION") {
        setError(lang === "tr" ? "Katalog seçeneğini ve puan ölçeğini kontrol edin." : "Check the catalogue option and score scale.");
      } else if (code === "ONBOARDING_PROGRAMME_MATCH_REQUIRED") {
        setError(lang === "tr" ? "Yayımlamadan önce özel kabul koşulu olan programların Katalog eşleşmelerini kontrol edin."
          : "Review the catalogue matches for programmes with specific admission rules before publishing.");
      } else if (code === "ONBOARDING_PROGRAMME_PERIOD_UNAVAILABLE") {
        setError(lang === "tr" ? "Döneme özel koşullardan biri artık etkin olmayan bir Katalog dönemine bağlı."
          : "An intake rule refers to a catalogue period that is no longer active.");
      } else if (code === "ONBOARDING_PROGRAMME_FEES_CHANGED") {
        setError(lang === "tr" ? "Program ücretlerinin Katalog karşılığını kontrol edin, revizyonu açıp yeniden onaylayın."
          : "Review the programme fees against the Catalogue, reopen the revision, and approve it again.");
      } else if (code === "ONBOARDING_PROGRAMME_CATALOGUE_REVIEW_REQUIRED") {
        setError(t("partnerIntake.catalogueProgrammeChanged"));
        await queryClient.invalidateQueries({ queryKey });
      } else { setError(problem(error, t)); }
    }
    finally { setBusy(false); }
  }

  async function generateAudienceDraft() {
    setPreparingAudience(true);
    try { await mutate("partner-intake/audience-draft", { locale: audienceLocale }); }
    finally { setPreparingAudience(false); }
  }

  async function download(templateKeys?: string[], partner = false) {
    try {
      const response = await apiFetch(templateKeys ? `${path}/excel-workbook?fields=${encodeURIComponent(templateKeys.join(","))}` : partner ? `${path}/partner-intake/excel` : `${path}/excel`);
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

  function readSetupDocument() {
    if (!setupAI || !setupAI.fields.length) return;
    const operation = `setup-preview/documents/${encodeURIComponent(setupAI.document.id)}/ai`;
    if (!setupAI.policy) {
      void mutate<AiPolicy>(`${operation}/disclosure`, { fields: setupAI.fields }, policy => setSetupAI({ ...setupAI, policy }));
      return;
    }
    void mutate<{ count: number }>(operation, { fields: setupAI.fields, policyHash: setupAI.policy.hash }, ({ count }) => {
      setSetupResult(count);
      setSetupAI(undefined);
      if (count) {
        setFilter("pending");
        setPage(0);
        setSearch("");
      }
    });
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
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="size-4 rtl:rotate-180" />{t("common.universities")}</Button>
      <div className="flex flex-wrap items-center gap-2">
        {periodControl}
        <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {lang === "tr" ? "Yenile" : "Refresh"}
        </Button>
      </div>
    </div>
    {query.isPending ? <p role="status">{t("common.loading")}</p> : query.isError || !data ? <p role="alert" className="text-destructive">{problem(query.error, t)}</p> : <>
      <Card className="flex flex-wrap items-start justify-between gap-4 p-4">
        <div className="flex items-start gap-3"><div className="rounded-lg bg-primary/10 p-2 text-primary"><GraduationCap className="size-5" /></div><div><h3 className="text-lg font-semibold">{data.university.name}</h3><p className="text-sm text-muted-foreground">{t("universityOnboarding.title")} · {data.academicYear}–{data.academicYear + 1}</p></div></div>
        {data.canManage && <div className="flex flex-wrap gap-2">{data.canCollectPartnerDocuments && <Button disabled={busy || data.activeLink} onClick={() => void mutate<{ token: string }>("partner-intake/request", {}, response => setPartnerInvitation(response.token))}><Upload className="size-4" />{lang === "tr" ? "Belge toplama bağlantısı" : "Document collection link"}</Button>}<Button variant="outline" onClick={() => { void navigator.clipboard.writeText(teamLink).catch(() => setError(t("common.error"))); }}>{t("dashboard.work")} · {t("common.copy")}</Button>{!data.setupDocuments && !data.partnerIntake && <><Button variant="outline" onClick={() => setModal("excel")}><FileSpreadsheet className="size-4" />{t("universityOnboarding.excelPreview")}</Button><Button variant="outline" onClick={() => { setError(""); setWorkbook(undefined); setModal("import"); }}>{t("universityOnboarding.workbookImport")}</Button><Button onClick={openRequest} disabled={!!data.partnerIntake || !!data.publishedAt || requestable.length === 0}><Link2 className="size-4" />{t("universityOnboarding.request")}</Button></>}</div>}
      </Card>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!!partnerInvitation && <Card className="space-y-3 p-4">
        <Label htmlFor="partner-document-invitation">{lang === "tr" ? "Üniversitenin belge yükleme bağlantısı" : "University document upload link"}</Label>
        <Input id="partner-document-invitation" readOnly value={bulkPath.toString()} onFocus={event => event.target.select()} />
        <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => void navigator.clipboard.writeText(bulkPath.toString()).catch(() => setError(t("common.error")))}>{t("common.copy")}</Button>
          <Button variant="outline" asChild><a href={bulkPath.toString()} target="_blank" rel="noreferrer">{t("common.preview")}</a></Button></div>
      </Card>}
      {data.partnerIntake && <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h3 className="font-semibold">{lang === "tr" ? "Üniversitenin bilgi paketi" : "University information package"}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{programmeRevision ? programmeRevision.approved ?
              (lang === "tr" ? "Program revizyonu onaylandı" : "Programme revision approved") :
              (lang === "tr" ? "Program revizyonu taslakta" : "Programme revision in draft") :
              data.publishedAt ? (lang === "tr" ? "Genel bilgiler yayımlandı" : "General information published") :
              data.partnerIntake.reviewedAt ? (lang === "tr" ? "Admin onayladı" : "Approved by administrator") :
              data.partnerIntake.submittedAt ? (lang === "tr" ? "Admin incelemesi bekliyor" : "Awaiting administrator review") : t("universityOnboarding.draft")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {data.canManage && data.activeLink && !data.partnerIntake.submittedAt && <Button variant="outline" size="sm" disabled={busy} onClick={() => void mutate("revoke", {}, () => setPartnerInvitation(""))}>{t("universityOnboarding.revoke")}</Button>}
            {data.canPreviewPartnerCatalogue && <PartnerCatalogPreview path={path} revision={data.revision} tr={lang === "tr"}
              view={data.partnerIntake} programmeCatalogue={programmeCatalogue} programmeRequest={programmeRequest} refreshPackage={() => queryClient.invalidateQueries({ queryKey })}
              busy={busy} revisionError={error} revise={data.canReviewPartnerIntake && data.partnerIntake.reviewedAt && data.partnerIntake.programs?.length ?
                () => void mutate("partner-intake/programme-revision", {}, () => setProgrammeSelection(undefined)) : undefined} />}
            {data.canReviewPartnerIntake && data.partnerIntake.submittedAt && !data.partnerIntake.reviewedAt &&
              <Button size="sm" disabled={busy} onClick={() => setPartnerAction("approve")}><Check className="size-4" />{programmeRevision ?
                (lang === "tr" ? "Revizyonu onayla" : "Approve revision") : (lang === "tr" ? "Paketi onayla" : "Approve package")}</Button>}
            {existingProgrammeReview && !!programmesForApproval.length && !programmeApproval?.current &&
              <Button size="sm" disabled={busy} onClick={() => setPartnerAction("approve")}>
                <Check className="size-4" />{lang === "tr" ? "Program revizyonunu onayla" : "Approve programme revision"}
              </Button>}
            {data.canReviewPartnerIntake && (data.partnerIntake.reviewedAt || programmeRevision) &&
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void download(undefined, true)}><FileSpreadsheet className="size-4" />{lang === "tr" ? "Onaylı Excel’i indir" : "Download approved Excel"}</Button>
            }
            {data.canReviewPartnerIntake && data.partnerIntake.reviewedAt && (!data.publishedAt || programmeRevision) &&
              <Button size="sm" disabled={busy || programmeApproval?.current === false || !republishingProgrammes && data.audienceDraftEnabled && !audienceDraft?.student.process?.length}
                onClick={() => setPartnerAction("publish")}>{programmeRevision ?
                  (lang === "tr" ? "Revizyonu yayımla" : "Publish revision") : (lang === "tr" ? "Paketi yayımla" : "Publish package")}</Button>}
            {approvedExistingRevision && <Button size="sm" disabled={busy || !programmeApproval?.current} onClick={() => setPartnerAction("publish")}>
              {lang === "tr" ? "Program revizyonunu yayımla" : "Publish programme revision"}
            </Button>}
          </div>
        </div>
        {programmeApproval?.current === false && <p className="text-sm text-amber-800 dark:text-amber-300" role="status">
          {t("partnerIntake.catalogueProgrammeChanged")}
        </p>}
        {approvedExistingRevision && programmeApproval?.current && <p className="text-sm text-emerald-700 dark:text-emerald-300" role="status">
          {lang === "tr" ? "Program revizyonu onaylandı. Yayımlama bekliyor." : "Programme revision approved. Awaiting publication."}
        </p>}
        {data.audienceDraftEnabled && data.partnerIntake.reviewedAt && <PartnerAudiencePreview
          draft={audienceDraft} locale={audienceLocale} setLocale={setAudienceLocale} tr={lang === "tr"}
          universityName={data.university.name} busy={busy} preparing={preparingAudience}
          canGenerate={!data.publishedAt} generate={() => void generateAudienceDraft()} />}
        <ul className="flex flex-wrap gap-2">{data.partnerIntake.documents.map(document => <li key={document.id}>
          <a className="inline-flex max-w-full items-center gap-1 break-all rounded-lg border px-3 py-2 text-sm text-primary underline" href={path + "/partner-intake/documents/" + encodeURIComponent(document.id)}>
            <FileText className="size-4 shrink-0" />{document.name}
          </a>
        </li>)}</ul>
        <dl className="grid gap-3 md:grid-cols-2">{partnerIntakeFields.map(field => {
          const answer = data.partnerIntake?.answers[field];
          const findings = data.partnerIntake?.findings[field] ?? [];
          if (!answer && !findings.length) return null;
          return <div key={field} className="min-w-0 space-y-2 rounded-lg border p-3 text-sm">
            <dt className="font-semibold">{partnerIntakeFieldTitle(field, lang === "tr")}</dt>
            {answer && <dd className="whitespace-pre-wrap break-words">{answer}</dd>}
            {findings.map((item, index) => <dd key={item.documentId + ":" + index} className="border-s-2 ps-2 text-muted-foreground">
              <span className="whitespace-pre-wrap break-words">{item.value}</span>
              <span className="block text-xs">{data.partnerIntake?.documents.find(file => file.id === item.documentId)?.name}</span>
            </dd>)}
          </div>;
        })}</dl>
        {!!data.partnerIntake.programs?.length && <details open className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">{data.partnerIntake.programs.length} {lang === "tr" ? "program önerisi" : "programme proposals"} · {data.partnerIntake.programs.filter(row => row.issues.length).length} {lang === "tr" ? "incelenecek" : "to review"}</summary>
          <div className="mt-3 max-h-[35rem] overflow-y-auto overscroll-contain p-1">
            <PartnerProgrammeList view={data.partnerIntake} tr={lang === "tr"}
              publication={programmeCatalogue}
              selection={programmeCatalogue && (data.partnerIntake.submittedAt && !data.partnerIntake.reviewedAt || !!existingProgrammeIds?.length) ?
                { ids: programmesForApproval, eligibleIds: existingProgrammeIds, change: setProgrammeSelection, busy } : undefined}
              edit={data.canPreviewPartnerCatalogue && !data.partnerIntake.reviewedAt && (!data.publishedAt || programmeRevision) ?
                row => setProgrammeRequest({ row }) : undefined} />
          </div>
        </details>}
        {!!data.partnerIntake.details?.gradeExceptions?.length && <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">{t("partnerIntake.programExceptions")}</summary>
          {data.partnerIntake.details.gradeExceptions.map((exception, index) => <div className="mt-2 border-t pt-2" key={index}>
            <p className="font-medium">{exception.programName || exception.programIds.map(id => data.partnerIntake?.programs?.find(program => program.id === id)?.values.name).filter(Boolean).join(", ")}</p>
            <p className="whitespace-pre-wrap break-words">{[exception.qualification, [exception.minimum, exception.scale].filter(Boolean).join(" / ")].filter(Boolean).join(" · ")}</p>
          </div>)}
        </details>}
        {!!data.partnerIntake.progress?.exceptions.length && <details open className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">{lang === "tr" ? "Program istisnaları" : "Programme exceptions"} · {data.partnerIntake.progress.exceptions.length}</summary>
          {data.partnerIntake.progress.exceptions.map((exception, index) => <div className="mt-2 border-t pt-2" key={index}>
            <p className="font-medium">{partnerIntakeFieldTitle(exception.field, lang === "tr")}</p>
            <p className="break-words text-xs text-muted-foreground">{exception.programIds.map(id => data.partnerIntake?.programs?.find(program => program.id === id)?.values.name).filter(Boolean).join(", ")}</p>
            <p className="whitespace-pre-wrap break-words">{exception.value}</p>
          </div>)}
        </details>}
        {!!data.partnerIntake.progress?.mediaLinks.length && <ul className="flex flex-wrap gap-2 text-sm">{data.partnerIntake.progress.mediaLinks.map((link, index) =>
          <li key={index}><a className="inline-block max-w-64 truncate rounded-lg border px-3 py-2 font-medium text-primary underline" target="_blank" rel="noopener noreferrer" href={link.url}>{link.title}</a></li>)}</ul>}
      </Card>}
      <Dialog open={!!partnerAction} onOpenChange={open => { if (!open && !busy) setPartnerAction(undefined); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{partnerAction === "approve" ?
            (programmeRevision || existingProgrammeReview ? (lang === "tr" ? "Program revizyonunu onayla" : "Approve programme revision") : (lang === "tr" ? "Bilgi paketini onayla" : "Approve information package")) :
            (programmeRevision || approvedExistingRevision ? (lang === "tr" ? "Program revizyonunu yayımla" : "Publish programme revision") : (lang === "tr" ? "Bilgi paketini yayımla" : "Publish information package"))}</DialogTitle></DialogHeader>
          {partnerAction === "approve" ? <div className="space-y-2 text-sm text-muted-foreground"><p>{programmeRevision || existingProgrammeReview ?
            (lang === "tr" ? "Onaydan sonra revizyonu ayrı bir adımda yayımlayabilirsiniz." : "After approval, you can publish the revision in a separate step.") :
            (lang === "tr" ? "Bu karar onaylı Excel’i ve ayrı yayın adımını açar." : "Approval unlocks the approved workbook and the separate publication step.")}</p>
            {!!programmesForApproval.length && <p>{lang === "tr" ?
              `${programmesForApproval.length} program değişikliği bu onaya dahil.` : `${programmesForApproval.length} programme changes are included in this approval.`}</p>}
          </div> :
            <div className="max-h-60 space-y-3 overflow-auto text-sm">
              {!!programmeApproval?.proposalIds.length && <p className="text-muted-foreground">{lang === "tr" ?
                `${programmeApproval.proposalIds.length} onaylı program değişikliği Katalog’a işlenir.` :
                `${programmeApproval.proposalIds.length} approved programme changes will be written to the Catalogue.`}</p>}
              {!approvedExistingRevision && <><p className="text-muted-foreground">{lang === "tr" ?
                "Eşleşen programların onaylı kabul koşulları ilgili akademik yıl ve dönem için başvuru uygunluğunda kullanılır." :
                "Approved admission rules for matched programmes will apply to eligibility for the corresponding year and intake."}</p>
              <p className="text-muted-foreground">{lang === "tr" ?
                "Değişiklik önizlemesinde işaretlenen başvuru ücreti ve depozito tutarları eşleşen Katalog programlarına yazılır." :
                "Application fees and deposits marked in the change preview are written to the matched Catalogue programmes."}</p>
              {!republishingProgrammes && <><p className="text-muted-foreground">{data.audienceDraftEnabled ?
                (lang === "tr" ? "Öğrenci görünümündeki başvuru süreci ve varsa depozito metni üniversite kaydına işlenir." : "This updates the university record with the student draft of the admissions process and, when available, the deposit.") :
                (lang === "tr" ? "Başvuru süreci ve depozito açıklaması üniversite kaydına işlenir." :
                  "This updates the university's admissions process and deposit explanation.")}</p>
              {(["process", "deposit"] as const).map(field => <div className="space-y-1 rounded-md border p-2" key={field}>
                <p className="font-medium">{partnerIntakeFieldTitle(field, lang === "tr")}</p>
                <p className="whitespace-pre-line break-words text-muted-foreground">{t("common.current")} · {data.partnerCurrent?.[field] || "—"}</p>
                <p className="whitespace-pre-line break-words">{t("universityOnboarding.proposed")} · {(data.audienceDraftEnabled ?
                  audienceDraft?.student[field]?.join("\n\n") : data.partnerIntake?.answers[field] || data.partnerIntake?.findings[field]?.[0]?.value) || "—"}</p>
              </div>)}</>}</>}
            </div>}
          {!!programmesInAction.length && <ul className="max-h-36 list-disc space-y-1 overflow-auto ps-5 text-sm">
            {programmesInAction.map(row => <li key={row.id}>{row.values.name || "—"}</li>)}
          </ul>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPartnerAction(undefined)}>{t("common.cancel")}</Button>
            <Button disabled={busy || !partnerAction || partnerAction === "publish" && programmeApproval?.current === false} onClick={() => void mutate("partner-intake/" + partnerAction,
              partnerAction === "publish" ?
                (approvedExistingRevision ? { scope: existingProgrammeRevisionScope } : data.audienceDraftEnabled ? { locale: audienceLocale } : {}) :
                { ...(programmesForApproval.length ? { proposalIds: programmesForApproval } : {}),
                  ...(existingProgrammeReview ? { scope: existingProgrammeRevisionScope } : {}) },
              () => setPartnerAction(undefined))}>{t("common.confirm")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {data.setupDocuments && <Card className="space-y-3 p-4">
        <h3 className="font-semibold">{t("universityOnboarding.setupDocuments")}</h3>
        {!data.setupDocuments.length && <p className="text-sm text-muted-foreground">{t("universityOnboarding.setupNoDocuments")}</p>}
        {data.setupDocuments.map(document =>
          <div key={document.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
            <a className="min-w-0 break-all text-primary underline" href={`${path}/setup-preview/documents/${encodeURIComponent(document.id)}`}>{document.name}</a>
            {data.canManage && !data.publishedAt && document.type === "application/pdf" && <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              setSetupAI({ document, fields: [] }); setSetupSearch(""); setSetupResult(undefined); setError("");
            }}><Sparkles className="size-4" />{t("universityOnboarding.aiRead")}</Button>}
          </div>)}
        {setupResult !== undefined && <p role="status" className="text-sm text-muted-foreground">{t(setupResult ? "universityOnboarding.setupAiAdded" : "universityOnboarding.aiNoValue", { count: setupResult })}</p>}
      </Card>}
      {!data.partnerIntake && <>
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
      {data.canManage && <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h3 className="font-semibold">{t("universityOnboarding.publication")}</h3>
          <p className="text-sm text-muted-foreground">{data.publishedAt ? new Date(data.publishedAt).toLocaleString() : canConfirmPublication ? t("common.approved") : t("universityOnboarding.incomplete")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.activeLink && <Button variant="outline" disabled={busy} onClick={() => void mutate("revoke", {}, () => { setInvitation(""); setPartnerInvitation(""); })}>{t("universityOnboarding.revoke")}</Button>}
          <Button disabled={!canConfirmPublication || busy} onClick={() => {
            setError("");
            setPublishRevision(data.revision);
            setModal("publish");
          }}>{t("universityOnboarding.publish")}</Button>
        </div>
      </Card>}
      </>}
      <Dialog open={!!setupAI} onOpenChange={open => { if (!open && !busy) { setSetupAI(undefined); setError(""); } }}>
        {setupAI && <DialogContent className="max-h-[90vh] overflow-auto">
          <DialogHeader><DialogTitle>{t("universityOnboarding.aiRead")}</DialogTitle><p className="break-all text-sm text-muted-foreground">{setupAI.document.name}</p></DialogHeader>
          {setupAI.policy ? <p className="text-sm text-muted-foreground">{t("universityOnboarding.aiProvider")} · {setupAI.policy.providers.map(target => `${target.provider} / ${target.model}`).join(", ")}</p> : <>
            <p className="text-sm text-muted-foreground">{t("universityOnboarding.setupAiFields")}</p>
            <Input value={setupSearch} placeholder={t("common.searchPlaceholder")} aria-label={t("common.search")} onChange={event => setSetupSearch(event.target.value)} />
            <div className="max-h-64 space-y-1 overflow-auto">
              {setupScope.slice(0, 30).map(field => {
                const checked = setupAI.fields.includes(field.key);
                return <label key={field.key} className="flex items-start gap-2 rounded-md border p-2 text-sm">
                  <input type="checkbox" checked={checked} disabled={busy || (!checked && setupAI.fields.length >= 12)}
                    onChange={event => setSetupAI({ ...setupAI, fields: event.target.checked ? [...setupAI.fields, field.key] : setupAI.fields.filter(key => key !== field.key) })} />
                  <span>{t(fieldLabel[field.type])} · {field.scope}</span>
                </label>;
              })}
              {!setupScope.length && <p className="text-sm text-muted-foreground">{t("common.noResults")}</p>}
            </div>
            <p className="text-xs text-muted-foreground">{t("common.selectedCount", { n: setupAI.fields.length })}</p>
          </>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter><Button disabled={busy || !setupAI.fields.length} onClick={readSetupDocument}>{t(setupAI.policy ? "universityOnboarding.aiRun" : "common.next")}</Button></DialogFooter>
        </DialogContent>}
      </Dialog>
      <Dialog open={!!selected} onOpenChange={open => { if (!open && !busy) { setDraft(undefined); setSelection(undefined); setAiPolicy(undefined); setAiReference(""); setError(""); } }}>
        {selected && <DialogContent className="max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>{t(fieldLabel[selected.type])}</DialogTitle><p className="text-sm text-muted-foreground">{selected.scope}</p></DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2"><div className="rounded-md border bg-muted/40 p-3"><p className="text-xs text-muted-foreground">{t("common.current")}</p><p className="whitespace-pre-wrap break-words font-medium">{displayValue(selected.current, selected, t, data.choices)}</p><p className="break-words text-xs text-muted-foreground">{selected.source}</p></div><div className="rounded-md border bg-primary/5 p-3"><p className="text-xs text-muted-foreground">{t("universityOnboarding.proposed")}</p><p className="whitespace-pre-wrap break-words font-medium">{displayValue(selected.proposal?.value, selected, t, data.choices)}</p><p className="break-words text-xs text-muted-foreground">{selected.proposal?.source}</p>{selected.proposal && <p className="mt-1 text-xs">{t(selected.proposal.actor === "partner" ? "common.university" : "dashboard.work")}</p>}</div></div>
          {selected.proposal?.document && selected.status !== "draft" && <a className="break-all text-sm text-primary underline" href={`${path}/documents/${encodeURIComponent(selected.key)}`}>{selected.proposal.document.name}{selected.proposal.document.page ? ` · ${t("universityOnboarding.page")} ${selected.proposal.document.page}` : ""}</a>}
          {!data.setupDocuments && data.canManage && selected.status === "pending" && selected.proposal?.document?.name.toLowerCase().endsWith(".pdf") && !draft && <div className="space-y-2 rounded-md border p-3">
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
              {data.canManage && selected.status === "pending" && <Button disabled={busy || !selected.canApprove} onClick={() => void mutate("decision", { fields: [selected.key], decision: "approve" })}>{t("universityOnboarding.approve")}</Button>}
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
          {modal === "publish" && <>
            <p className="text-sm text-muted-foreground">{t("universityOnboarding.publishConfirm")}</p>
            {publishRevision === data.revision ? <ul className="max-h-64 space-y-2 overflow-auto">
              {approvedChanges.map(field => <li key={field.key} className="rounded-md border p-2 text-sm">
                <strong>{t(fieldLabel[field.type])} · {field.scope}</strong>
                <p className="break-words">{displayValue(field.current, field, t, data.choices)} → {displayValue(field.proposal?.value, field, t, data.choices)}</p>
              </li>)}
            </ul> : <p role="alert" className="text-sm text-destructive">{t("universityOnboarding.changed")}</p>}
            <DialogFooter><Button disabled={busy || !canConfirmPublication || publishRevision !== data.revision} onClick={() => void mutate("publish", {}, () => setModal(null))}>{t("common.confirm")}</Button></DialogFooter>
          </>}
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

const partnerSteps = [
  { id: "documents", label: "catalogPage.documents", icon: FileText },
  { id: "details", label: "universityOnboarding.partnerDetails", icon: Banknote },
  { id: "admissions", label: "universityOnboarding.partnerAdmissions", icon: GraduationCap },
  { id: "review", label: "universityOnboarding.partnerReview", icon: ClipboardCheck },
] as const;
type PartnerStep = (typeof partnerSteps)[number]["id"];
const isAdmissionQuestion = (field: PublicField) => field.type === "academicAdmission" || field.type === "sat" || field.type === "nationalityExclusions";
const isFeeQuestion = (field: PublicField) => field.type === "tuitionFee" || field.type === "discountedFee" || field.type === "applicationFee";

export function UniversityPartnerForm() {
  return new URLSearchParams(window.location.search).get("mode") === "documents" ? <PartnerDocumentIntake /> : <UniversityQuestionForm />;
}

function UniversityQuestionForm() {
  const { t } = useI18n();
  const [token] = useState(() => location.hash.slice(1));
  const headers = { "X-University-Onboarding-Token": token };
  const query = useQuery({ queryKey: ["university-partner-form"], queryFn: async () => result<PublicData>(await fetch(requestPath, { headers, credentials: "omit", cache: "no-store" })), enabled: /^[A-Za-z0-9_-]{43}$/.test(token), refetchOnWindowFocus: false, retry: false, staleTime: 0, gcTime: 0 });
  const [draft, setDraft] = useState<Record<string, Answer>>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const [savedDocuments, setSavedDocuments] = useState<Record<string, string>>({});
  const [drag, setDrag] = useState("");
  const [revision, setRevision] = useState<number>();
  const [step, setStep] = useState<PartnerStep>("documents");
  const [page, setPage] = useState(0);
  const [documentTargets, setDocumentTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [logoUnavailable, setLogoUnavailable] = useState(false);
  const savedAnswers = useRef(new Map<string, Answer>());
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const stepNav = useRef<HTMLElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const data = query.data;
  const received = submitted || Boolean(data?.submittedAt);
  const fields = data?.fields ?? [];
  const details = fields.filter(field => !isAdmissionQuestion(field));
  const admissions = fields.filter(isAdmissionQuestion);
  const steps = partnerSteps.filter(item => (item.id !== "details" || details.length > 0) && (item.id !== "admissions" || admissions.length > 0));
  const currentStep = steps.find(item => item.id === step) ?? steps[0];
  const nextStep = steps[steps.indexOf(currentStep) + 1];
  const previousStep = steps[steps.indexOf(currentStep) - 1];
  const stepFields = step === "details" ? details : step === "admissions" ? admissions : fields;
  const total = fields.length;
  const answerFor = (field: PublicField) => draft[field.key] ?? field;
  const startedCount = (group: PublicField[]) => group.filter(field => answerFor(field).value.trim()).length;
  const started = startedCount(fields);
  const progressLabel = t("universityOnboarding.partnerProgress", { count: started, total });
  const savedNameFor = (field: PublicField) => savedDocuments[field.key] || field.document;
  const attachmentName = (field: PublicField) => files[field.key]?.name || savedNameFor(field);

  function goTo(next: PartnerStep) {
    if (next === step || !form.current?.reportValidity()) return;
    setStep(next);
    setPage(0);
    window.requestAnimationFrame(() => {
      stepNav.current?.querySelector<HTMLButtonElement>('[aria-current="step"]')?.focus({ preventScroll: true });
      stepNav.current?.scrollIntoView({ block: "nearest" });
    });
  }

  function removeFile(key: string) {
    setFiles(current => { const next = { ...current }; delete next[key]; return next; });
  }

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
    if (submit && step !== "review") return;
    if (!submit && !form.current?.reportValidity()) return;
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
        removeFile(key);
      }
      if (submit) { await patch(true, []); setSubmitted(true); }
      else setFeedback(t("common.saved"));
    } catch (error) { setError(problem(error, t)); }
    finally { setBusy(false); }
  }

  return (
    <div className="min-h-screen bg-[#f3f6fa] text-foreground dark:bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-[1176px] items-center px-4 py-4 sm:px-7">
          {logoUnavailable ? (
            <span className="flex h-10 items-center gap-2 font-semibold text-primary">
              <GraduationCap aria-hidden="true" className="size-5" /> Find &amp; Study
            </span>
          ) : (
            <img src="/api/settings/branding/logo?variant=header" alt="Find & Study" onError={() => setLogoUnavailable(true)} className="h-10 max-w-44 object-contain object-start" />
          )}
        </div>
      </header>
      <main className="mx-auto max-w-[1176px] space-y-4 px-4 pb-10 pt-6 sm:px-7 sm:pt-7">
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
            <header className="relative isolate flex flex-wrap items-center justify-between gap-5 overflow-hidden rounded-[20px] bg-gradient-to-br from-[#142b5b] via-[#1b3975] to-[#254eac] p-5 text-white shadow-sm sm:p-8">
              <div aria-hidden="true" className="pointer-events-none absolute -bottom-64 -end-28 -z-10 size-[25rem] rounded-full border border-white/15 shadow-[0_0_0_36px_rgba(255,255,255,0.055),0_0_0_72px_rgba(255,255,255,0.035)]" />
              <div className="min-w-0 space-y-2.5">
                <p className="flex items-center gap-2 text-sm font-medium text-blue-100">
                  <GraduationCap aria-hidden="true" className="size-4 shrink-0" /><span className="[overflow-wrap:anywhere]">{data.university.name}</span>
                </p>
                <h1 className="text-pretty text-3xl font-bold leading-tight tracking-tight sm:text-4xl">{t("universityOnboarding.partnerTitle")}</h1>
                <p className="max-w-lg text-sm leading-relaxed text-blue-50 sm:text-base">{t("universityOnboarding.partnerIntro")}</p>
              </div>
              <span className="rounded-xl border border-white/25 bg-white/10 px-3 py-2 text-sm font-semibold">
                {t("universityOnboarding.partnerYear", { year: `${data.academicYear}–${data.academicYear + 1}` })}
              </span>
            </header>

            <nav ref={stepNav} aria-label={t("universityOnboarding.partnerTitle")}>
              <ol className="grid grid-cols-2 gap-2 md:flex">
                {steps.map((item, index) => (
                  <li key={item.id} className="min-w-0 flex-1">
                    <button type="button" aria-current={item.id === step ? "step" : undefined} disabled={busy} onClick={() => goTo(item.id)}
                      className="group flex h-full min-h-11 w-full items-center gap-2 rounded-xl border bg-card px-2.5 py-2 text-start text-sm text-muted-foreground transition-colors hover:bg-accent aria-[current=step]:border-blue-300 aria-[current=step]:bg-blue-50 aria-[current=step]:font-semibold aria-[current=step]:text-blue-900 dark:aria-[current=step]:border-blue-700 dark:aria-[current=step]:bg-blue-950 dark:aria-[current=step]:text-blue-100 sm:px-3">
                      <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold group-aria-[current=step]:bg-blue-700 group-aria-[current=step]:text-white">{index + 1}</span>
                      <span className="[overflow-wrap:anywhere]">{t(item.label)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </nav>

            <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
              <form ref={form} className="min-w-0" onSubmit={event => void save(event, true)}>
                <Card className="overflow-hidden rounded-2xl shadow-sm">
                  <div className="space-y-4 p-4 sm:p-5">
                    <h2 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
                      <currentStep.icon aria-hidden="true" className="size-5 shrink-0 text-blue-700 dark:text-blue-300" />
                      {t(step === "documents" ? "universityOnboarding.partnerDocumentTitle" : currentStep.label)}
                    </h2>
                    {step === "documents" ? (
                      <>
                        <div className="flex items-start gap-3 rounded-xl border border-blue-100 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/55 sm:p-4">
                          <Sparkles aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-blue-700 dark:text-blue-300" />
                          <div>
                            <h3 className="text-sm font-semibold">{t("universityOnboarding.partnerPdfTitle")}</h3>
                            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{t("universityOnboarding.partnerPdfHint")}</p>
                          </div>
                        </div>
                        {[
                          { id: "fees", title: "universityOnboarding.partnerFees", icon: Banknote, fields: fields.filter(isFeeQuestion) },
                          { id: "admission", title: "universityOnboarding.partnerAdmissionDocs", icon: GraduationCap, fields: fields.filter(field => !isFeeQuestion(field)) },
                        ].filter(category => category.fields.length > 0).map(category => {
                          const field = category.fields.find(item => item.key === documentTargets[category.id]) ?? category.fields[0];
                          const savedName = savedNameFor(field);
                          const name = attachmentName(field);
                          return (
                            <section key={category.id} className={"space-y-3 rounded-xl border bg-slate-50/80 p-3 dark:bg-muted/25 sm:p-4 " + (drag === field.key ? "border-blue-600" : "")}
                              onDragOver={event => {
                                event.preventDefault();
                                if (!savedName && !busy) setDrag(field.key);
                              }} onDragLeave={() => setDrag("")} onDrop={event => {
                                event.preventDefault();
                                setDrag("");
                                if (!savedName && !busy) selectFile(field.key, event.dataTransfer.files);
                              }}>
                              <h3 className="flex items-center gap-2 text-sm font-semibold">
                                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200"><category.icon aria-hidden="true" className="size-4" /></span>
                                {t(category.title)}
                              </h3>
                              <div className="space-y-1.5">
                                <Label htmlFor={`partner-document-${category.id}`}>{t("universityOnboarding.partnerPickQuestion")}</Label>
                                <select id={`partner-document-${category.id}`} value={field.key} disabled={busy}
                                  onChange={event => setDocumentTargets(current => ({ ...current, [category.id]: event.target.value }))}
                                  className="h-10 w-full min-w-0 truncate rounded-lg border border-input bg-card px-2.5 text-sm">
                                  {category.fields.map(item => <option key={item.key} value={item.key}>{t(fieldLabel[item.type])} · {item.scope}{attachmentName(item) ? " ✓" : ""}</option>)}
                                </select>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="min-w-0 flex-1 basis-32 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                                  {name ? <><FileText aria-hidden="true" className="me-1 inline size-4 text-blue-700 dark:text-blue-300" />{name}</> : "PDF · XLSX · DOCX · 5 MB"}
                                </span>
                                {!savedName && <>
                                  <input key={field.key} type="file" className="sr-only" tabIndex={-1} aria-label={t(category.title)} accept=".pdf,.xlsx,.docx" ref={node => { fileInputs.current[field.key] = node; }} onChange={event => { selectFile(field.key, event.target.files); event.target.value = ""; }} />
                                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => fileInputs.current[field.key]?.click()}><Upload aria-hidden="true" className="size-4" />{t("common.upload")}</Button>
                                </>}
                                {files[field.key] && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => removeFile(field.key)}>{t("common.remove")}</Button>}
                              </div>
                            </section>
                          );
                        })}
                        {Object.keys(files).length > 0 && <p className="text-xs text-muted-foreground">{t("universityOnboarding.partnerAttachHint")}</p>}
                      </>
                    ) : (
                      <>
                        {step === "review" && <p className="text-sm text-muted-foreground">{t("universityOnboarding.partnerHint")}</p>}
                        {stepFields.slice(page * perPage, (page + 1) * perPage).map(field => (
                          <section key={field.key} data-testid="partner-question" className="min-w-0 rounded-xl border bg-slate-50/60 p-3 dark:bg-muted/25 sm:p-4">
                            <h3 className="text-sm font-semibold sm:text-base">{t(fieldLabel[field.type])}</h3>
                            <p className="mb-3 mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere] sm:text-sm">{field.scope}</p>
                            {step === "review" ? (
                              <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{displayValue(answerFor(field).value, field, t, data.choices)}</p>
                            ) : (
                              <AnswerFields field={field} value={answerFor(field)} onChange={value => setDraft(current => ({ ...current, [field.key]: value }))} t={t} choices={data.choices} sourceOptional />
                            )}
                            {attachmentName(field) && <p className="mt-3 text-xs text-muted-foreground [overflow-wrap:anywhere]"><FileText aria-hidden="true" className="me-1 inline size-4" />{attachmentName(field)}</p>}
                          </section>
                        ))}
                        {stepFields.length > perPage && (
                          <nav className="flex flex-wrap items-center gap-2" aria-label={t("a11y.pagination")}>
                            <Button type="button" variant="outline" size="sm" disabled={busy || page === 0} onClick={() => { if (form.current?.reportValidity()) setPage(current => current - 1); }}>{t("common.previous")}</Button>
                            <span className="text-sm text-muted-foreground" aria-live="polite">{page + 1} / {Math.ceil(stepFields.length / perPage)}</span>
                            <Button type="button" variant="outline" size="sm" disabled={busy || (page + 1) * perPage >= stepFields.length} onClick={() => { if (form.current?.reportValidity()) setPage(current => current + 1); }}>{t("common.next")}</Button>
                          </nav>
                        )}
                      </>
                    )}
                  </div>

                  <footer className="space-y-3 border-t p-4 sm:px-5">
                    {feedback && <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-400">{feedback}</p>}
                    {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
                    <div className="flex flex-wrap items-center gap-2">
                      {previousStep && <Button type="button" variant="ghost" disabled={busy} onClick={() => goTo(previousStep.id)}><ArrowLeft aria-hidden="true" className="size-4 rtl:rotate-180" />{t("common.previous")}</Button>}
                      <div className="ms-auto flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="outline" disabled={busy} onClick={() => void save(null, false)}><Save aria-hidden="true" className="size-4" />{t("universityOnboarding.saveDraft")}</Button>
                        {nextStep ? <Button type="button" disabled={busy} onClick={() => goTo(nextStep.id)}>{t(nextStep.label)}<ArrowRight aria-hidden="true" className="size-4 rtl:rotate-180" /></Button>
                          : <Button type="submit" disabled={busy}>{t("common.submit")}<ArrowRight aria-hidden="true" className="size-4 rtl:rotate-180" /></Button>}
                      </div>
                    </div>
                  </footer>
                </Card>
              </form>

              <aside aria-labelledby="partner-readiness">
                <Card className="space-y-4 rounded-2xl p-4 shadow-sm sm:p-5">
                  <div className="flex items-center gap-3">
                    <span aria-hidden="true" className="text-2xl font-bold tabular-nums text-blue-800 dark:text-blue-200">{started}/{total}</span>
                    <div>
                      <h2 id="partner-readiness" className="text-lg font-semibold leading-tight">{t("universityOnboarding.partnerReadiness")}</h2>
                      <p className="mt-0.5 text-xs text-muted-foreground" aria-live="polite">{progressLabel}</p>
                    </div>
                  </div>
                  <progress className="block h-2 w-full overflow-hidden rounded-full accent-blue-700 [&::-webkit-progress-bar]:bg-blue-100 [&::-webkit-progress-value]:bg-blue-700 dark:[&::-webkit-progress-bar]:bg-blue-950" value={started} max={Math.max(1, total)} aria-label={progressLabel} />
                  <dl className="divide-y text-sm">
                    <div className="flex items-center justify-between gap-3 py-2">
                      <dt>{t("catalogPage.documents")}</dt>
                      <dd className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs font-medium tabular-nums">{fields.filter(attachmentName).length}</dd>
                    </div>
                    {[
                      { label: "universityOnboarding.partnerDetails", fields: details },
                      { label: "universityOnboarding.partnerAdmissions", fields: admissions },
                    ].filter(group => group.fields.length > 0).map(group => (
                      <div key={group.label} className="flex items-center justify-between gap-3 py-2">
                        <dt>{t(group.label)}</dt>
                        <dd className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs font-medium tabular-nums">{startedCount(group.fields)}/{group.fields.length}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="rounded-xl bg-blue-50 px-3 py-2.5 text-sm leading-relaxed text-blue-900 dark:bg-blue-950/60 dark:text-blue-100">{t("universityOnboarding.partnerResume")}</p>
                </Card>
              </aside>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
