import { useAuth } from "@/hooks/use-auth";
import { useAppDialogs } from "@/components/AppDialogsProvider";
import { TableRowActions } from "@/components/TableRowActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ColumnHeader } from "@/components/ui/column-header";
import { AdminPageDescription, AdminPageHeader, AdminPageTitle } from "@/components/layout/AdminPage";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useCallback, useEffect, useMemo, useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { AlertCircle, ArrowLeft, CheckCircle2, ClipboardCheck, Download, Eye, FileSignature, Loader2, RefreshCw, Search, Send, XCircle } from "lucide-react";
import { useLocation } from "wouter";

type AgencyApplication = {
  id: number;
  referenceCode: string;
  status: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  entityType: string;
  preferredLanguage: string;
  companyName: string | null;
  businessName: string | null;
  taxNumber: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  address: string | null;
  website: string | null;
  estimatedStudents: number | null;
  operatingCountries: unknown;
  recruitmentMarkets: unknown;
  emailVerifiedAt: string | null;
  logoFileKey: boolean;
  representativeIdFileKey: boolean;
  businessRegistrationFileKey: boolean;
  contractTemplateId: number;
  contractTemplateSelection: string;
  contractPreparedAt: string | null;
  contractSentAt: string | null;
  reviewNotes: string | null;
  changeRequestMessage: string | null;
  assignedStaffId: number | null;
  branchId: number | null;
  provisionalUserId?: number | null;
  provisionalAgentId?: number | null;
  portalAccessStatus?: string | null;
  contractDeadlineAt?: string | null;
  approvedCommissionRate?: string | number | null;
  commercialActivatedAt?: string | null;
  accessRestrictedAt?: string | null;
  accessRestrictionReason?: string | null;
  signedAt: string | null;
  submittedAt: string | null;
  createdAt: string;
  template?: { id: number; name: string; title: string | null; version: number } | null;
};

type Staff = { id: number; branchId: number | null; email?: string | null; firstName: string | null; lastName: string | null; role: string; isActive?: boolean };
type Branch = { id: number; name: string };
type ContractOption = {
  id: number;
  name: string;
  title: string | null;
  language: string;
  entityType: string;
  version: number;
  signingPageConfig?: { requireEmailVerification?: boolean } | null;
};

const STATUS_OPTIONS = ["all", "submitted", "under_review", "changes_requested", "awaiting_signature", "signed", "approved", "rejected"];
const STATUS_STYLE: Record<string, string> = {
  awaiting_signature: "bg-amber-100 text-amber-800",
  signed: "bg-teal-100 text-teal-800",
  submitted: "bg-blue-100 text-blue-800",
  under_review: "bg-violet-100 text-violet-800",
  changes_requested: "bg-orange-100 text-orange-800",
  approved: "bg-emerald-100 text-emerald-800",
  rejected: "bg-red-100 text-red-800",
};

function formatStatus(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function list(value: unknown): string {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : "—";
}

export default function AgencyApplications() {
  const { user } = useAuth(true);
  const { confirmAction } = useAppDialogs();
  const { lang: uiLanguage } = useUiLanguage();
  const { lang } = useI18n();
  const tr = lang === "tr";
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<AgencyApplication[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<AgencyApplication | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [contractOptions, setContractOptions] = useState<ContractOption[]>([]);
  const [directoryError, setDirectoryError] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [changeMessage, setChangeMessage] = useState("");
  const [assignedStaffId, setAssignedStaffId] = useState("none");
  const [branchId, setBranchId] = useState("none");
  const [commissionRate, setCommissionRate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [activationMessage, setActivationMessage] = useState("");
  const [portalPath, setPortalPath] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ status, search, limit: "100" });
      const response = await customFetch<{ data: AgencyApplication[]; pagination: { total: number } }>(`/api/agent-applications?${params}`);
      setRows(response.data || []); setTotal(response.pagination?.total || 0);
    } catch (cause: any) { setError(cause?.data?.error || cause?.message || "Applications could not be loaded"); }
    finally { setLoading(false); }
  }, [search, status]);

  useEffect(() => { const timer = window.setTimeout(load, 250); return () => window.clearTimeout(timer); }, [load]);
  useEffect(() => {
    let cancelled = false;
    const failures: string[] = [];
    const recordFailure = (label: string, cause: unknown) => {
      console.error(`[agency-applications] ${label} could not be loaded`, cause);
      failures.push(label);
      if (!cancelled) setDirectoryError(tr
        ? `Bazı inceleme seçenekleri yüklenemedi: ${failures.join(", ")}. Sayfayı yenileyin.`
        : `Some review options could not be loaded: ${failures.join(", ")}. Refresh the page.`);
    };

    customFetch<{ data: Staff[] }>("/api/users?roles=super_admin,admin,manager,staff,consultant,editor,accountant&limit=200")
      .then((response) => {
        if (cancelled) return;
        setStaff((response.data || [])
          .filter((user) => user.isActive !== false)
          .sort((left, right) => `${left.firstName || ""} ${left.lastName || ""}`.localeCompare(`${right.firstName || ""} ${right.lastName || ""}`)));
      })
      .catch((cause) => recordFailure(tr ? "personel" : "staff", cause));

    customFetch<{ data: Branch[] }>("/api/branches?archived=0")
      .then((response) => { if (!cancelled) setBranches(response.data || []); })
      .catch((cause) => recordFailure(tr ? "şubeler" : "branches", cause));

    customFetch<{ data: ContractOption[] }>("/api/agent-applications/contract-options")
      .then((response) => { if (!cancelled) setContractOptions(response.data || []); })
      .catch((cause) => recordFailure(tr ? "sözleşmeler" : "contracts", cause));

    return () => { cancelled = true; };
  }, [tr]);

  const counts = useMemo(() => rows.reduce<Record<string, number>>((result, row) => ({ ...result, [row.status]: (result[row.status] || 0) + 1 }), {}), [rows]);
  const eligibleStaff = staff.filter(person => person.role === "super_admin" || String(person.branchId) === branchId);
  const assignmentValid = branchId !== "none" &&
    (assignedStaffId === "none" || eligibleStaff.some(person => String(person.id) === assignedStaffId));
  function validateAssignment() {
    if (!assignmentValid) setError(tr ? "Şube ve bu şubede görevli bir personel seçin ya da atamayı kaldırın."
      : "Choose a branch and an eligible staff member, or clear the staff assignment.");
    return assignmentValid;
  }
  const selectedContractOption = contractOptions.find(option => String(option.id) === selectedTemplateId) || null;

  async function openDetails(row: AgencyApplication) {
    setError(""); setActivationMessage(""); setPortalPath("");
    try {
      const response = await customFetch<{ data: AgencyApplication }>(`/api/agent-applications/${row.id}`);
      const detail = response.data;
      setSelected(detail); setReviewNotes(detail.reviewNotes || ""); setChangeMessage(detail.changeRequestMessage || "");
      setAssignedStaffId(detail.assignedStaffId ? String(detail.assignedStaffId) : "none");
      setBranchId(detail.branchId ? String(detail.branchId) : "none");
      setCommissionRate(detail.approvedCommissionRate == null ? "" : String(detail.approvedCommissionRate));
      setSelectedTemplateId(String(detail.contractTemplateId));
    } catch (cause: any) { setError(cause?.data?.error || cause?.message || "Application could not be opened"); }
  }

  async function changeContractTemplate(templateId: string) {
    if (!selected || !templateId || templateId === String(selected.contractTemplateId)) return;
    setSaving(true); setError(""); setPortalPath("");
    try {
      await customFetch(`/api/agent-applications/${selected.id}/contract-template`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ templateId: Number(templateId) }),
      });
      const response = await customFetch<{ data: AgencyApplication }>(`/api/agent-applications/${selected.id}`);
      setSelected(response.data); setSelectedTemplateId(String(response.data.contractTemplateId)); await load();
    } catch (cause: any) { setSelectedTemplateId(String(selected.contractTemplateId)); setError(cause?.data?.error || cause?.message || "Contract template could not be changed"); }
    finally { setSaving(false); }
  }

  async function sendContract() {
    if (!selected) return;
    if (!(await confirmAction(tr ? "Seçili sözleşmeyi başvuru sahibinin imza portalına göndermek istiyor musunuz?" : "Send the selected contract to the applicant's signing portal?"))) return;
    setSaving(true); setError(""); setPortalPath("");
    try {
      const response = await customFetch<{ data: { application: AgencyApplication; dispatched: boolean; portalPath: string } }>(`/api/agent-applications/${selected.id}/send-contract`, { method: "POST" });
      const detail = await customFetch<{ data: AgencyApplication }>(`/api/agent-applications/${selected.id}`);
      setSelected(detail.data); setPortalPath(response.data.portalPath); await load();
    } catch (cause: any) { setError(cause?.data?.error || cause?.message || "Contract could not be sent"); }
    finally { setSaving(false); }
  }

  async function saveAssignment() {
    if (!selected || !validateAssignment()) return;
    setSaving(true); setError("");
    try {
      const response = await customFetch<{ data: AgencyApplication }>(`/api/agent-applications/${selected.id}/assignment`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assignedStaffId: assignedStaffId === "none" ? null : Number(assignedStaffId),
          branchId: branchId === "none" ? null : Number(branchId),
        }),
      });
      setSelected((current) => current ? { ...current, ...response.data } : current);
      await load();
    } catch (cause: any) {
      setError(cause?.data?.error || cause?.message || "Assignment could not be saved");
    } finally {
      setSaving(false);
    }
  }

  async function review(nextStatus: "under_review" | "changes_requested" | "rejected") {
    if (!selected || !validateAssignment()) return;
    if (nextStatus === "changes_requested" && !changeMessage.trim()) { setError(tr ? "Düzeltme açıklaması zorunludur." : "A change request message is required."); return; }
    setSaving(true); setError("");
    try {
      const response = await customFetch<{ data: AgencyApplication }>(`/api/agent-applications/${selected.id}/review`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          status: nextStatus, reviewNotes, changeRequestMessage: nextStatus === "changes_requested" ? changeMessage : null,
          assignedStaffId: assignedStaffId === "none" ? null : Number(assignedStaffId), branchId: branchId === "none" ? null : Number(branchId),
        }),
      });
      setSelected(response.data); await load();
    } catch (cause: any) { setError(cause?.data?.error || cause?.message || "Review could not be saved"); }
    finally { setSaving(false); }
  }

  async function approve() {
    if (!selected) return;
    if (!validateAssignment()) return;
    if (branchId !== String(selected.branchId)) {
      setError(tr ? "Önce yeni şube atamasını kaydedin." : "Save the new branch assignment first."); return;
    }
    if (assignedStaffId === "none") { setError(tr ? "Ticari erişimi açmadan önce bir personel atayın." : "Assign a staff member before activating commercial access."); return; }
    if (branchId === "none") { setError(tr ? "Ticari erişimi açmadan önce bir şube seçin." : "Select a branch before activating commercial access."); return; }
    const parsedCommissionRate = Number(commissionRate);
    if (!commissionRate.trim() || !Number.isFinite(parsedCommissionRate) || parsedCommissionRate < 0 || parsedCommissionRate > 100) {
      setError(tr ? "0 ile 100 arasında geçerli bir komisyon oranı girin." : "Enter a valid commission rate between 0 and 100.");
      return;
    }
    if (!(await confirmAction(tr ? "İmzalı başvuruyu onaylayıp acentenin ticari erişimini etkinleştirmek istiyor musunuz?" : "Approve the signed application and activate the agent's commercial access?"))) return;
    setSaving(true); setError("");
    try {
      const response = await customFetch<{ data: { application: AgencyApplication; invitationDispatched: boolean; alreadyApproved: boolean } }>(`/api/agent-applications/${selected.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reviewNotes: reviewNotes.trim() || null,
          commissionRate: parsedCommissionRate,
          assignedStaffId: Number(assignedStaffId),
          branchId: Number(branchId),
        }),
      });
      setSelected(response.data.application);
      setActivationMessage(response.data.alreadyApproved
        ? (tr ? "Acente daha önce etkinleştirilmiş." : "The agent was already activated.")
        : response.data.invitationDispatched
          ? (tr ? "Acente etkinleştirildi; gerekiyorsa parola oluşturma daveti gönderildi." : "The agent was activated; a password setup invitation was sent when needed.")
          : (tr ? "Acente etkinleştirildi. Mevcut portal hesabıyla giriş yapabilir." : "The agent was activated and can use the existing portal account."));
      await load();
    } catch (cause: any) { setError(cause?.data?.error || cause?.message || "Application could not be approved"); }
    finally { setSaving(false); }
  }

  return <div className="space-y-6">
    <AdminPageHeader><div className="flex items-start gap-3"><Button variant="ghost" size="icon" onClick={() => setLocation("/staff/agents")}><ArrowLeft className="h-5 w-5" /></Button><div><AdminPageTitle>{tr ? translateUi(uiLanguage, "Acente Başvuruları") : translateUi(uiLanguage, "Agency Applications")}</AdminPageTitle><AdminPageDescription>{tr ? translateUi(uiLanguage, "Başvuruları, sözleşme imzalarını ve onay sürecini yönetin.") : translateUi(uiLanguage, "Review applications, verified contract signatures and account provisioning.")}</AdminPageDescription></div></div><Button variant="outline" onClick={load} disabled={loading}><RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />{tr ? translateUi(uiLanguage, "Yenile") : translateUi(uiLanguage, "Refresh")}</Button></AdminPageHeader>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3"><Metric label={tr ? "Toplam" : "Total"} value={total} /><Metric label={tr ? "Gönderilmiş" : "Submitted"} value={counts.submitted || 0} /><Metric label={tr ? "İmzalı" : "Signed"} value={counts.signed || 0} /><Metric label={tr ? "Onaylı" : "Approved"} value={counts.approved || 0} /></div>
    <Card className="p-5"><div className="flex flex-col md:flex-row gap-3 mb-5"><div className="relative flex-1"><Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" /><Input className="pl-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={tr ? "Ad, e-posta, şirket veya referans ara…" : "Search name, email, company or reference…"} /></div><Select value={status} onValueChange={setStatus}><SelectTrigger className="md:w-56"><SelectValue /></SelectTrigger><SelectContent>{STATUS_OPTIONS.map((value) => <SelectItem key={value} value={value}>{value === "all" ? (tr ? translateUi(uiLanguage, "Tüm durumlar") : translateUi(uiLanguage, "All statuses")) : formatStatus(value)}</SelectItem>)}</SelectContent></Select></div>
      {error && !selected ? <ErrorBox message={error} /> : null}
      {loading ? <div className="py-20 grid place-items-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div> : rows.length === 0 ? <div className="py-16 text-center text-muted-foreground"><ClipboardCheck className="h-10 w-10 mx-auto mb-3" />{tr ? translateUi(uiLanguage, "Başvuru bulunamadı.") : translateUi(uiLanguage, "No applications found.")}</div> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-muted-foreground"><th className="p-3">{tr ? translateUi(uiLanguage, "Başvuru") : translateUi(uiLanguage, "Applicant")}</th><th className="p-3">{tr ? translateUi(uiLanguage, "Kurum") : translateUi(uiLanguage, "Organization")}</th><th className="p-3">{tr ? translateUi(uiLanguage, "Sözleşme") : translateUi(uiLanguage, "Contract")}</th><ColumnHeader asTh label={translateUi(uiLanguage, "Status")} filter={{ type: "select", value: status, onChange: setStatus,
      options: STATUS_OPTIONS.filter(value => value !== "all").map(value => ({ value, label: formatStatus(value) })) }} /><th className="p-3">{tr ? translateUi(uiLanguage, "Tarih") : translateUi(uiLanguage, "Date")}</th><th className="p-3 text-right">{tr ? translateUi(uiLanguage, "İşlem") : translateUi(uiLanguage, "Action")}</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className="border-b last:border-0 hover:bg-muted/30"><td className="p-3"><strong>{row.firstName} {row.lastName}</strong><span className="block text-xs text-muted-foreground">{row.email} · {row.referenceCode}</span></td><td className="p-3">{row.companyName || row.businessName || "—"}<span className="block text-xs text-muted-foreground capitalize">{row.entityType}</span></td><td className="p-3 capitalize">{row.preferredLanguage}</td><td className="p-3"><Badge className={STATUS_STYLE[row.status] || ""}>{formatStatus(row.status)}</Badge></td><td className="p-3 text-muted-foreground">{new Date(row.createdAt).toLocaleDateString()}</td><td className="p-3 text-right"><TableRowActions recordLabel={[row.firstName, row.lastName].filter(Boolean).join(" ")}><DropdownMenuItem onSelect={() => openDetails(row)}><Eye />{tr ? translateUi(uiLanguage, "İncele") : translateUi(uiLanguage, "Review")}</DropdownMenuItem></TableRowActions></td></tr>)}</tbody></table></div>}
    </Card>
    <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !saving) { setSelected(null); setError(""); setActivationMessage(""); setPortalPath(""); } }}><DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto"><DialogHeader><DialogTitle>{selected?.firstName} {selected?.lastName} · {selected?.referenceCode}</DialogTitle><DialogDescription>{selected ? `${formatStatus(selected.status)} · ${selected.email}` : ""}</DialogDescription></DialogHeader>
      {selected ? <div className="space-y-5">
        {error ? <ErrorBox message={error} /> : null}{directoryError ? <ErrorBox message={directoryError} /> : null}{activationMessage ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"><CheckCircle2 className="mr-2 inline h-4 w-4" />{activationMessage}</div> : null}
        {portalPath ? <div className="rounded-xl border border-blue-200 bg-blue-50 p-4"><strong>{tr ? translateUi(uiLanguage, "Yerel imza bağlantısı hazır") : translateUi(uiLanguage, "Local signing link is ready")}</strong><a className="mt-2 block break-all text-sm text-primary underline" href={portalPath}>{portalPath}</a></div> : null}
        <div className="grid md:grid-cols-3 gap-4 rounded-xl bg-muted/40 p-4"><Detail label={tr ? "Başvuru tipi" : "Entity type"} value={selected.entityType} /><Detail label={tr ? "Sözleşme dili" : "Contract language"} value={selected.preferredLanguage} /><Detail label={tr ? "Sözleşme" : "Contract"} value={selected.template ? `${selected.template.title || selected.template.name} · v${selected.template.version}` : "—"} /><Detail label={tr ? "Şirket" : "Company"} value={selected.companyName || "—"} /><Detail label={tr ? "Ticari ad" : "Trading name"} value={selected.businessName || "—"} /><Detail label={tr ? "Vergi/sicil" : "Tax/registration"} value={selected.taxNumber || "—"} /><Detail label={tr ? "Telefon" : "Phone"} value={selected.phone || "—"} /><Detail label={tr ? "Konum" : "Location"} value={[selected.city, selected.state, selected.country].filter(Boolean).join(", ") || "—"} /><Detail label={tr ? "Yıllık öğrenci" : "Students/year"} value={selected.estimatedStudents == null ? "—" : String(selected.estimatedStudents)} /><Detail label={tr ? "Faaliyet ülkeleri" : "Operating countries"} value={list(selected.operatingCountries)} /><Detail label={tr ? "Öğrenci pazarları" : "Recruitment markets"} value={list(selected.recruitmentMarkets)} /><Detail label={tr ? "İmza" : "Signature"} value={selected.signedAt ? new Date(selected.signedAt).toLocaleString() : (tr ? "Henüz imzalanmadı" : "Not signed yet")} /></div>
        <div className="grid md:grid-cols-3 gap-4 rounded-xl border border-blue-100 bg-blue-50/70 p-4"><Detail label={tr ? "Portal erişimi" : "Portal access"} value={selected.portalAccessStatus ? formatStatus(selected.portalAccessStatus) : (tr ? "Geçici" : "Provisional")} /><Detail label={tr ? "Sözleşme son tarihi" : "Contract deadline"} value={selected.contractDeadlineAt ? new Date(selected.contractDeadlineAt).toLocaleString() : "—"} /><Detail label={tr ? "Onaylı komisyon" : "Approved commission"} value={selected.approvedCommissionRate == null ? "—" : `%${selected.approvedCommissionRate}`} /></div>
        <div className="rounded-xl border p-4 space-y-3">
          <div className="flex items-center gap-2"><FileSignature className="h-5 w-5" /><strong>{tr ? translateUi(uiLanguage, "Sözleşme hazırlığı") : translateUi(uiLanguage, "Contract preparation")}</strong></div>
          <p className="text-sm text-muted-foreground">{tr ? translateUi(uiLanguage, "Dil ve başvuru tipine göre otomatik seçilen şablonu, imzaya göndermeden önce değiştirebilirsiniz.") : translateUi(uiLanguage, "You can override the template selected from language and applicant type before sending it for signature.")}</p>
          <Select value={selectedTemplateId} onValueChange={changeContractTemplate} disabled={saving || ["signed", "approved", "rejected"].includes(selected.status)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{contractOptions.filter((option) => option.entityType.toLowerCase() === selected.entityType.toLowerCase()).map((option) => <SelectItem key={option.id} value={String(option.id)}>{option.title || option.name} · {option.language} · v{option.version}</SelectItem>)}</SelectContent>
          </Select>
          {selectedContractOption?.signingPageConfig?.requireEmailVerification === false && (
            <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{tr ? translateUi(uiLanguage, "Bu şablonda imzalayan kişinin e-posta doğrulaması kapalıdır. Göndermeden önce bu tercihi kontrol edin.") : translateUi(uiLanguage, "Signer email verification is disabled for this template. Review this choice before sending.")}</span>
            </div>
          )}
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground"><Badge variant="outline">{selected.contractTemplateSelection === "manual" ? (tr ? translateUi(uiLanguage, "Personel seçimi") : translateUi(uiLanguage, "Staff override")) : (tr ? translateUi(uiLanguage, "Otomatik seçim") : translateUi(uiLanguage, "Automatic selection"))}</Badge>{selected.emailVerifiedAt ? <Badge variant="outline" className="text-emerald-700"><CheckCircle2 className="mr-1 h-3 w-3" />{tr ? translateUi(uiLanguage, "E-posta doğrulandı") : translateUi(uiLanguage, "Email verified")}</Badge> : null}{selected.contractSentAt ? <Badge variant="outline">{tr ? translateUi(uiLanguage, "İmzaya gönderildi") : translateUi(uiLanguage, "Sent for signature")}</Badge> : null}</div>
        </div>
        <div className="rounded-xl border p-4 space-y-3"><strong>{tr ? translateUi(uiLanguage, "Başvuru belgeleri") : translateUi(uiLanguage, "Application documents")}</strong><div className="flex flex-wrap gap-2">{selected.logoFileKey ? <DocumentButton id={selected.id} kind="logo" label={tr ? "Logo" : "Logo"} /> : null}{selected.representativeIdFileKey ? <DocumentButton id={selected.id} kind="representative-id" label={tr ? "Yetkili kimliği" : "Representative ID"} /> : null}{selected.businessRegistrationFileKey ? <DocumentButton id={selected.id} kind="business-registration" label={tr ? "Şirket kayıt belgesi" : "Business registration"} /> : null}</div></div>
        <div className="space-y-3"><div className="grid md:grid-cols-3 gap-4">
          <div className="space-y-2">
            <Label>{tr ? translateUi(uiLanguage, "Şube") : translateUi(uiLanguage, "Branch")}</Label>
            <Select value={branchId} onValueChange={id => { setBranchId(id); setAssignedStaffId("none"); }}
              disabled={user?.role !== "super_admin" || saving || selected.status === "approved" || !branches.length}>
              <SelectTrigger><SelectValue placeholder={tr ? "Şube seçin" : "Choose branch"} /></SelectTrigger>
              <SelectContent>{branches.map(branch => <SelectItem key={branch.id} value={String(branch.id)}>{branch.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>{tr ? translateUi(uiLanguage, "Atanan personel") : translateUi(uiLanguage, "Assigned staff")}</Label>
            <Select value={assignedStaffId} onValueChange={setAssignedStaffId} disabled={saving || selected.status === "approved" || branchId === "none"}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{tr ? "Atanmadı" : "Unassigned"}</SelectItem>
                {!assignmentValid && assignedStaffId !== "none" && <SelectItem value={assignedStaffId} disabled>
                  {tr ? "Atamayı kontrol edin" : "Review assignment"}
                </SelectItem>}
                {eligibleStaff.map(person => <SelectItem key={person.id} value={String(person.id)}>
                  {[person.firstName, person.lastName].filter(Boolean).join(" ") || person.email || `#${person.id}`}
                </SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2"><Label>{tr ? translateUi(uiLanguage, "Komisyon oranı (%)") : translateUi(uiLanguage, "Commission rate (%)")}</Label><Input type="number" min="0" max="100" step="0.01" value={commissionRate} onChange={(event) => setCommissionRate(event.target.value)} disabled={saving || selected.status === "approved"} placeholder="15" /></div></div><div className="flex justify-end"><Button type="button" variant="outline" onClick={saveAssignment} disabled={saving || !selected || selected.status === "approved"}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}{tr ? translateUi(uiLanguage, "Atamayı kaydet") : translateUi(uiLanguage, "Save assignment")}</Button></div></div>
        <div className="space-y-2"><Label>{tr ? translateUi(uiLanguage, "İnceleme notu") : translateUi(uiLanguage, "Review notes")}</Label><Textarea value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} rows={3} /></div>
        <div className="space-y-2"><Label>{tr ? translateUi(uiLanguage, "Başvuru sahibinden istenecek düzeltmeler") : translateUi(uiLanguage, "Changes requested from applicant")}</Label><Textarea value={changeMessage} onChange={(event) => setChangeMessage(event.target.value)} rows={3} /></div>
      </div> : null}
      <DialogFooter className="gap-2 flex-wrap sm:justify-between"><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => review("under_review")} disabled={saving || !selected || !["submitted", "under_review", "changes_requested"].includes(selected.status)}>{tr ? translateUi(uiLanguage, "İncelemeye al") : translateUi(uiLanguage, "Start review")}</Button><Button variant="outline" onClick={() => review("changes_requested")} disabled={saving || !selected || !["submitted", "under_review", "changes_requested"].includes(selected.status)}><AlertCircle className="mr-2 h-4 w-4" />{tr ? translateUi(uiLanguage, "Düzeltme iste") : translateUi(uiLanguage, "Request changes")}</Button><Button variant="destructive" onClick={() => review("rejected")} disabled={saving || !selected || !["submitted", "under_review", "changes_requested"].includes(selected.status)}><XCircle className="mr-2 h-4 w-4" />{tr ? translateUi(uiLanguage, "Reddet") : translateUi(uiLanguage, "Reject")}</Button></div><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={sendContract} disabled={saving || !selected || !["submitted", "under_review", "awaiting_signature"].includes(selected.status)}><Send className="mr-2 h-4 w-4" />{selected?.status === "awaiting_signature" ? (tr ? translateUi(uiLanguage, "Sözleşmeyi yeniden gönder") : translateUi(uiLanguage, "Resend contract")) : (tr ? translateUi(uiLanguage, "Sözleşmeyi gönder") : translateUi(uiLanguage, "Send contract"))}</Button><Button onClick={approve} disabled={saving || !selected || selected.status !== "signed"}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}{tr ? translateUi(uiLanguage, "Onayla ve ticari erişimi aç") : translateUi(uiLanguage, "Approve & activate access")}</Button></div></DialogFooter>
    </DialogContent></Dialog></div>;
}

function Metric({ label, value }: { label: string; value: number }) { return <Card className="p-4"><span className="text-xs text-muted-foreground">{label}</span><strong className="block text-2xl mt-1">{value}</strong></Card>; }
function Detail({ label, value }: { label: string; value: string }) { return <div><span className="text-xs text-muted-foreground">{label}</span><strong className="block mt-1 break-words capitalize">{value}</strong></div>; }
function ErrorBox({ message }: { message: string }) { return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{message}</div>; }
function DocumentButton({ id, kind, label }: { id: number; kind: string; label: string }) { return <Button asChild type="button" variant="outline" size="sm"><a href={`/api/agent-applications/${id}/documents/${kind}`} target="_blank" rel="noreferrer"><Download className="mr-2 h-4 w-4" />{label}</a></Button>; }
