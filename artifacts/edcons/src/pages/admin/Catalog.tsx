import { ProgramCatalogFilters, type ProgramFilterControl } from "@/components/catalog/ProgramCatalogFilters";
import { fetchSelectedPrograms } from "@/lib/catalogProgramExport";
import { FullProgramPrices } from "@/components/catalog/FullProgramPrices";
import { fullProgramFeeFields, fullProgramFeePayload, fullProgramFeeWorkbook, type FullProgramFees } from "@/lib/programFullFees";
import { useAppDialogs } from "@/components/AppDialogsProvider";
import { TableRowActions } from "@/components/TableRowActions";
import { CatalogFilterPanel, CatalogFilterSelect, type CatalogFilterValues } from "@/components/catalog/CatalogFilterPanel";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { GradeValueInput } from "@/components/GpaInput";
import { GradeCatalogPanel } from "@/components/GradeCatalogPanel";
import { ExamPairInput } from "@/components/ExamScoreInput";
import { ExamCatalogPanel } from "@/components/ExamCatalogPanel";
import { AdminPageDescription, AdminPageTitle } from "@/components/layout/AdminPage";
import { DeadlineReminderSettings, DeadlineReminderPreview } from "@/components/DeadlineReminderSettings";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe, Building2, GraduationCap, BookOpen, Plus, Upload, Download, Search, Pencil, Trash2, ChevronLeft, ChevronRight, AlertTriangle, ImageIcon, Lock, ExternalLink, ChevronsUpDown, ChevronUp, ChevronDown, Settings2, Loader2, Check, X, FileText, FileDown, Save, GripVertical, ArrowUp, ArrowDown, Eye, Languages, RefreshCw } from "lucide-react";
import { Checkbox, RowSelectionCheckbox, pageSelectionState } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { CountryFlag, countryNameToIso } from "@/components/CountryFlag";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { BulkSelectionBar } from "@/components/BulkActionBar";
import { ColumnHeader } from "@/components/ui/column-header";
import { TableScrollArea } from "@/components/ui/table";
import { apiFetch } from "@/lib/apiFetch";
import { UniversityOnboarding } from "@/components/catalog/UniversityOnboarding";
import { uploadAndFinalizeObject } from "@/lib/finalizeObjectUpload";
import { useDocumentTypeCatalog, useResolveDocMeta } from "@/lib/programDocTypes";
import { cn } from "@/lib/utils";
import { useI18n } from "@/hooks/use-i18n";
import { parsePartnerProgramWorkbook } from "@/lib/programPriceWorkbook";
import { useSeason } from "@/contexts/SeasonContext";
import { LANGUAGE_META } from "@/lib/i18n";
import { parseCatalogEntryNavigation, type CatalogSourceTab } from "@/lib/catalogEntryNavigation";
import { resolveProposalBranding, type ProposalBrandingSettings } from "@/lib/proposalBranding";
import { collectProposalStudyLevels, loadProposalDocumentRequirements } from "@/lib/proposalDocumentRequirements";
import { generateProposalPdf, type ProposalProgramData } from "@/lib/generateProposalPdf";
import {
  chunkBulkImportRows,
  findProgramIdentityCollisions,
  type BulkImportProgress,
} from "@/lib/catalogBulkImport";
import { filterUniversityCityOptions } from "@/lib/universityCitySearch";

/* ─── helpers ──────────────────────────────────────────────── */

const CATALOG_TOOLBAR = "flex min-w-0 flex-wrap items-center gap-2 [&>button]:h-auto [&>button]:min-h-9 [&>button]:max-w-full [&>button]:whitespace-normal";
const CATALOG_SEARCH = "relative min-w-0 grow basis-full sm:basis-40 sm:max-w-xs";

function catalogEntry(tab: CatalogSourceTab) {
  const entry = parseCatalogEntryNavigation(window.location.search);
  return entry.tab === tab ? entry : { ...entry, sourceId: null, q: "" };
}

function useOpenCatalogEntry<T extends { id: number }>(tab: CatalogSourceTab, rows: T[], open: (row: T) => void) {
  const entry = useRef(catalogEntry(tab));
  const opened = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const { toast } = useToast();
  useEffect(() => {
    const id = entry.current.sourceId;
    if (!id || opened.current || !["programs", "universities"].includes(tab)) return;
    let cancelled = false;
    opened.current = true;
    api(`/api/${tab}/${id}`).then(row => {
      if (!cancelled && row?.id === id) openRef.current(row);
    }).catch(() => { if (!cancelled) toast({ title: "Source record could not be opened", variant: "destructive" }); });
    return () => { cancelled = true; };
  }, [tab, toast]);
  useEffect(() => {
    if (opened.current || !entry.current.sourceId) return;
    const row = rows.find(candidate => candidate.id === entry.current.sourceId);
    if (!row) return;
    opened.current = true;
    open(row);
  }, [rows, open]);
}

function normalizeCatalogCountry(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

function findCatalogCountry(countries: Country[], value?: string | null) {
  const raw = value?.trim();
  if (!raw) return undefined;
  const normalized = normalizeCatalogCountry(raw);
  const iso = raw.length === 2 ? raw.toLowerCase() : countryNameToIso(raw);
  return countries.find(country => (
    normalizeCatalogCountry(country.name) === normalized
    || country.code.toLowerCase() === normalized
    || Boolean(iso && country.code.toLowerCase() === iso)
  ));
}

class CatalogRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function api(url: string, opts?: RequestInit) {
  const r = await apiFetch(url, opts);
  if (!r.ok) {
    let detail = "";
    let code: string | undefined;
    try {
      const text = await r.text();
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error || parsed?.message || text;
        if (typeof parsed?.code === "string") code = parsed.code;
      } catch {
        detail = text;
      }
    } catch { /* ignore */ }
    throw new CatalogRequestError(detail ? `HTTP ${r.status}: ${detail}` : `HTTP ${r.status}`, code);
  }
  if (r.status === 204) return undefined;
  return r.json();
}

async function apiDelete(url: string) {
  const r = await apiFetch(url, { method: "DELETE" });
  if (!r.ok && r.status !== 204) throw new Error(`HTTP ${r.status}`);
}

// Delete many ids with bounded concurrency; never rejects, returns failure count.
async function bulkDelete(ids: number[], toUrl: (id: number) => string, concurrency = 8): Promise<number> {
  let idx = 0;
  let failures = 0;
  async function worker() {
    while (idx < ids.length) {
      const id = ids[idx++];
      try { await apiDelete(toUrl(id)); } catch { failures++; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length || 1) }, worker));
  return failures;
}

// Fetch every row across all pages, respecting per-endpoint limit caps.
// The list endpoints silently cap `limit` (countries 500, cities 1000,
// universities/programs 100), so a single big request would truncate. We
// paginate with a conservative page size and stop once meta.total is reached.
async function fetchAllRows<T = any>(url: string, pageSize = 100): Promise<T[]> {
  const u = new URL(url, window.location.origin);
  u.searchParams.delete("page");
  u.searchParams.delete("limit");
  u.searchParams.set("limit", String(pageSize));
  const out: T[] = [];
  for (let page = 1; page <= 5000; page++) {
    u.searchParams.set("page", String(page));
    const res = await api(`${u.pathname}${u.search}`);
    const rows = (res?.data ?? res ?? []) as T[];
    out.push(...rows);
    const total = res?.meta?.total;
    if (rows.length < pageSize) break;
    if (typeof total === "number" && out.length >= total) break;
  }
  return out;
}

const MAX_PROPOSAL_PDF_PROGRAMS = 250;

async function fetchAllIds(url: string): Promise<number[]> {
  const rows = await fetchAllRows<{ id?: number }>(url);
  return rows.map(r => r.id).filter((id): id is number => typeof id === "number");
}

async function exportToExcel(rows: Record<string, any>[], sheetName: string, filename: string) {
  const XLSX = await import("xlsx");
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, filename);
}

async function downloadExcelTemplate(
  templateRows: Record<string, any>[],
  sheetName: string,
  filename: string,
  notesRows?: Record<string, any>[],
) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(templateRows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  if (notesRows && notesRows.length > 0) {
    const wsNotes = XLSX.utils.json_to_sheet(notesRows);
    XLSX.utils.book_append_sheet(wb, wsNotes, "Instructions");
  }
  XLSX.writeFile(wb, filename);
}

async function parseExcel(file: File, partnerProgramWorkbook = false): Promise<Record<string, string>[]> {
  const XLSX = await import("xlsx");
  const data = await file.arrayBuffer();
  const wb = XLSX.read(data, { type: "array" });
  if (partnerProgramWorkbook) return parsePartnerProgramWorkbook(XLSX, wb);
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, string>>(ws, { defval: "" });
  return rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k.trim(), String(v).trim()])));
}

function useDebounce<T>(value: T, delay = 300): T {
  const [debouncedValue, setDebouncedValue] = useState(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const update = useCallback((v: T) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDebouncedValue(v), delay);
  }, [delay]);
  if (value !== debouncedValue) update(value);
  return debouncedValue;
}

/* ─── types ─────────────────────────────────────────────────── */

type CatalogFieldSource = { sourceName?: string; sourceUrl?: string; verifiedAt?: string; validUntil?: string; notes?: string };
type CatalogSourceMetadata = Record<string, CatalogFieldSource>;
type Country = { id: number; name: string; code: string; flagEmoji?: string | null; dialCode?: string | null; sourceMetadata?: CatalogSourceMetadata; showInHomeHero?: boolean; isActive: boolean };
type CountryUniversityTypeRule = {
  countryId: number;
  inherited: boolean;
  selectedTypes: string[];
  effectiveTypes: string[];
  defaultTypes: string[];
  options: Array<{ id: number; value: string; label: string }>;
};
type City = { id: number; name: string; countryId: number; transportModes: string[]; campusGeography: string | null; latitude: number | null; longitude: number | null; sourceMetadata?: CatalogSourceMetadata; isActive: boolean };
type CityExternalFacts = { climateProvider?: string | null; climateSourceUrl?: string | null; climateSummary?: string | null; climateAnnualAverageC?: number | null; climateVerifiedAt?: string | null; housingProvider?: string | null; housingSourceUrl?: string | null; housingSummary?: string | null; housingVerifiedAt?: string | null };
type CityWeatherAdminState = {
  snapshot: null | { temperatureC: number; feelsLikeC: number; minimumC: number; maximumC: number; humidityPercent: number; description: string; fetchedAt: string; staleAfter: string; isStale: boolean };
  sync: null | { lastAttemptAt: string; lastErrorCode: string | null; consecutiveFailures: number };
  integration: { provider: string; keyConfigured: boolean; liveIntegrationsAllowed: boolean; automaticSyncEnabled: boolean; automaticSyncRequested: boolean; refreshIntervalHours: number };
};
type ApplicationPeriod = {
  id?: number;
  termName: string;
  academicYear: number;
  campusName?: string | null;
  applicationsOpenAt?: string | null;
  applicationDeadlineAt?: string | null;
  classesStartOn?: string | null;
  classesEndOn?: string | null;
  sourceTimezone: string;
  sourceUrl: string;
  verifiedAt: string;
  isActive?: boolean;
};
type University = {
  id: number; name: string; country: string; city?: string | null; website?: string | null;
  description?: string | null; ranking?: number | null; logoUrl?: string | null; isActive: boolean;
  universityType?: string | null; taxType?: string | null; taxPercent?: number | null;
  qsRanking?: number | null; timesRanking?: number | null; shanghaiRanking?: number | null;
  cwtsLeidenRanking?: number | null; address?: string | null; onlinePaymentUrl?: string | null;
  cricosLink?: string | null; documentsLink?: string | null; currentFeeListLink?: string | null;
  initialDepositOptions?: string | null; admissionProcess?: string | null;
  contactPersonName?: string | null; contactPersonPhone?: string | null; contactPersonEmail?: string | null;
  nationalityPolicy?: "unknown" | "open" | "restricted"; acceptedNationalityCodes?: string[];
  defaultRequiredEducationLevel?: string | null; defaultMinGradeValue?: number | null; defaultGradeScale?: string | null;
  defaultLanguageRequirements?: Array<{ test: string; overall: number }>; defaultConditionalAdmission?: boolean;
  admissionSourceUrl?: string | null; admissionVerifiedAt?: string | null; admissionValidUntil?: string | null;
  sourceMetadata?: CatalogSourceMetadata;
  applicationPeriods?: ApplicationPeriod[];
  applicationPeriodsRevision?: string;
  status: string;
};
type UniversityOption = Pick<University, "id" | "name">;
type ProgramTranslationSummary = { total: number; published: number; pending: number; failed: number; manual: number; target: number };
type Program = FullProgramFees & { id: number; universityId: number; universityName?: string | null; name: string; description?: string | null; degree?: string | null; field?: string | null; language?: string | null; duration?: string | null; tuitionFee?: number | null; currency?: string | null; scholarship?: number | null; intakes?: string | null; requirements?: string | null; refundProcess?: string | null; commissionRate?: number | null; applicationFee?: number | null; enrollmentFee?: number | null; adaptationFee?: number | null; advancedFee?: number | null; depositFee?: number | null; serviceFeeAmount?: number | null; discountedFee?: number | null; languageFee?: number | null; feeType?: string | null; priceValidFrom?: string | null; priceValidUntil?: string | null; financeNotes?: string | null; universityApplicationPeriodId?: number | null; applicationsOpenOverrideAt?: string | null; applicationDeadlineOverrideAt?: string | null; classesStartOverrideOn?: string | null; classesEndOverrideOn?: string | null; minGpa?: number | null; minLanguageScore?: number | null; quota?: number | null; isActive: boolean; requiredEducationLevel?: string | null; minGradeValue?: number | null; gradeScale?: string | null; languageRequirements?: Array<{ test: string; overall: number }> | null; conditionalAdmission?: boolean | null; admissionSourceUrl?: string | null; admissionVerifiedAt?: string | null; admissionValidUntil?: string | null; sourceMetadata?: CatalogSourceMetadata; translationSummary?: ProgramTranslationSummary };

type SourceFieldOption = readonly [key: string, label: string, group: string];

const SOURCE_FIELDS = {
  country: [
    ["countryGuide", "Country source sheet", "Verified briefing"],
    ["name", "Country name", "Identity"], ["code", "ISO code", "Identity"], ["flagEmoji", "Flag", "Identity"], ["dialCode", "Dial code", "Identity"],
    ["shortDescription", "Short description", "Overview"], ["description", "Full description", "Overview"], ["languages", "Languages", "Key facts"], ["currency", "Currency", "Key facts"],
    ["climate", "Climate and weather", "Living & planning"], ["livingCost", "Living costs", "Living & planning"], ["visaInfo", "Visa information", "Living & planning"], ["workPermit", "Work rights", "Living & planning"],
    ["heroMedia", "Hero image / media", "Media"], ["gallery", "Image gallery", "Media"], ["highlights", "Highlights", "Page sections"], ["cautions", "Important cautions", "Page sections"],
    ["education", "Education system", "Page sections"], ["keyFacts", "Country facts", "Page sections"], ["admission", "Admissions", "Page sections"], ["requirements", "Entry requirements", "Page sections"],
    ["scholarships", "Scholarships", "Page sections"], ["housing", "Housing", "Page sections"], ["services", "Student services", "Page sections"], ["recognition", "Recognition", "Page sections"],
    ["cities", "Featured cities", "Page sections"], ["universities", "Featured universities", "Page sections"], ["faq", "Frequently asked questions", "Page sections"], ["applyGuide", "Application guide", "Page sections"], ["cta", "Final call to action", "Page sections"],
  ],
  city: [
    ["name", "City name", "Identity"], ["country", "Country", "Identity"], ["description", "Description", "Overview"], ["coordinates", "Coordinates", "Location"],
    ["transportModes", "Transport", "Living & planning"], ["campusGeography", "Campus geography", "Living & planning"], ["programLanguages", "Teaching languages", "Study data"], ["climate", "Climate and weather", "Living & planning"], ["housing", "Housing formats and costs", "Living & planning"],
    ["heroMedia", "Hero image / media", "Media"], ["gallery", "Image gallery", "Media"], ["highlights", "Highlights", "Page sections"], ["cautions", "Important cautions", "Page sections"],
    ["education", "Studying in the city", "Page sections"], ["keyFacts", "City facts", "Page sections"], ["living", "Daily life and budgeting", "Page sections"], ["requirements", "Entry requirements", "Page sections"],
    ["visa", "Visa guidance", "Page sections"], ["services", "Student services", "Page sections"], ["universities", "Universities", "Page sections"], ["programs", "Programs", "Page sections"],
    ["faq", "Frequently asked questions", "Page sections"], ["applyGuide", "Application guide", "Page sections"],
  ],
  university: [
    ["name", "University name", "Identity"], ["country", "Country", "Location"], ["city", "City", "Location"], ["address", "Address", "Location"], ["website", "Official website", "Identity"], ["logoUrl", "Logo", "Media"],
    ["description", "Description", "Overview"], ["universityType", "University type", "Overview"], ["ranking", "Ranking summary", "Rankings"], ["qsRanking", "QS ranking", "Rankings"], ["timesRanking", "Times ranking", "Rankings"], ["shanghaiRanking", "Shanghai ranking", "Rankings"], ["leidenRanking", "Leiden ranking", "Rankings"],
    ["fees", "Fees", "Admissions & fees"], ["admissionProcess", "Admission process", "Admissions & fees"], ["nationalityPolicy", "Nationality policy", "Admissions & fees"], ["admissionRules", "Admission rules", "Admissions & fees"],
    ["heroMedia", "Hero image / media", "Media"], ["gallery", "Image gallery", "Media"], ["highlights", "Highlights", "Page sections"], ["cautions", "Important cautions", "Page sections"],
    ["programs", "Programs", "Page sections"], ["admission", "Admissions", "Page sections"], ["scholarships", "Scholarships", "Page sections"], ["intakeGuide", "Intake guide", "Page sections"], ["keyFacts", "University facts", "Page sections"],
    ["education", "Academic experience", "Page sections"], ["support", "Student support", "Page sections"], ["services", "Student services", "Page sections"], ["campus", "Campus", "Page sections"], ["housing", "Housing", "Page sections"],
    ["recognition", "Accreditation and recognition", "Page sections"], ["living", "Living and budgeting", "Page sections"], ["reviews", "Student reviews", "Page sections"], ["faq", "Frequently asked questions", "Page sections"], ["applyGuide", "Application guide", "Page sections"],
  ],
  program: [
    ["name", "Program name", "Identity"], ["description", "Description", "Overview"], ["degree", "Degree", "Academics"], ["field", "Field", "Academics"], ["language", "Teaching language", "Academics"], ["duration", "Duration", "Academics"],
    ...fullProgramFeeFields.map(([key, label]): [string, string, string] => [key, label, "Fees"]),
    ["tuitionFee", "Tuition fee", "Fees"], ["discountedFee", "Discounted fee", "Fees"], ["scholarship", "Scholarship", "Fees"], ["currency", "Currency", "Fees"], ["depositFee", "Deposit fee", "Fees"], ["applicationFee", "Application fee", "Fees"], ["enrollmentFee", "Enrolment fee", "Fees"], ["serviceFeeAmount", "Service fee", "Fees"], ["languageFee", "Language fee", "Fees"], ["feeType", "Fee period / type", "Fees"], ["additionalFees", "Additional fees", "Fees"],
    ["intakes", "Intakes", "Admissions"], ["requirements", "Requirements", "Admissions"], ["refundProcess", "Refund process", "Admissions"], ["quota", "Quota", "Admissions"], ["admissionRules", "Admission rules", "Admissions"],
    ["heroMedia", "Hero image / media", "Media"], ["gallery", "Image gallery", "Media"], ["highlights", "Highlights", "Page sections"], ["curriculum", "Curriculum", "Page sections"], ["admission", "Admissions", "Page sections"], ["fees", "Fees overview", "Page sections"],
    ["living", "Living costs", "Page sections"], ["campus", "Campus", "Page sections"], ["climate", "Climate", "Page sections"], ["housing", "Housing", "Page sections"], ["services", "Student services", "Page sections"],
    ["applyGuide", "Application guide", "Page sections"], ["studentStory", "Student story", "Page sections"], ["recognition", "Recognition", "Page sections"], ["related", "Other options", "Page sections"], ["faq", "Frequently asked questions", "Page sections"],
  ],
} as const satisfies Record<string, readonly SourceFieldOption[]>;

const SOURCE_EXPORT_PROPERTIES = [
  ["sourceName", "Source / institution"],
  ["sourceUrl", "Source URL"],
  ["verifiedAt", "Last verified"],
  ["validUntil", "Valid until"],
  ["notes", "Internal note"],
] as const satisfies readonly (readonly [keyof CatalogFieldSource, string])[];

function catalogSourceColumns(
  value: CatalogSourceMetadata | undefined,
  fields: readonly SourceFieldOption[],
): Record<string, string> {
  const columns: Record<string, string> = {};
  for (const [field, label] of fields) {
    const entry = value?.[field];
    for (const [property, propertyLabel] of SOURCE_EXPORT_PROPERTIES) {
      const raw = entry?.[property] ?? "";
      columns[`Source · ${label} [${field}] · ${propertyLabel}`] =
        (property === "verifiedAt" || property === "validUntil") && raw ? raw.slice(0, 10) : raw;
    }
  }
  return columns;
}

function catalogSourceNotes(fields: readonly SourceFieldOption[]): Record<string, string>[] {
  return [
    { Column: "Source · … · Source / institution", Required: "No", Notes: "Official institution, publisher or data provider for this field." },
    { Column: "Source · … · Source URL", Required: "No", Notes: "Public http(s) evidence URL. Links with embedded credentials are rejected." },
    { Column: "Source · … · Last verified / Valid until", Required: "No", Notes: "Use YYYY-MM-DD. Valid until cannot be earlier than last verified." },
    { Column: "Source · … · Internal note", Required: "No", Notes: "Internal verification note; never shown on the public website." },
    { Column: "Available source fields", Required: "", Notes: fields.map(([key, label]) => `${label} [${key}]`).join(", ") },
    { Column: "sourceMetadataJson", Required: "No", Notes: "Legacy lossless JSON column. Existing files remain supported; readable Source columns take priority when filled." },
  ];
}

function SourceMetadataEditor({ value, fields, onChange }: { value?: CatalogSourceMetadata; fields: readonly SourceFieldOption[]; onChange: (value: CatalogSourceMetadata) => void }) {
  const { lang: uiLanguage } = useUiLanguage();
  const supportedKeys = new Set(fields.map(([key]) => key));
  const metadata = Object.fromEntries(
    Object.entries(value ?? {}).filter(([key, entry]) => supportedKeys.has(key) && entry && typeof entry === "object"),
  ) as CatalogSourceMetadata;
  const [selectedField, setSelectedField] = useState("");
  const [isOpen, setIsOpen] = useState(true);
  const available = fields.filter(([key]) => !metadata[key]);
  const setEntry = (key: string, patch: Partial<CatalogFieldSource>) => onChange({ ...metadata, [key]: { ...metadata[key], ...patch } });
  return (
    <details className="rounded-lg border bg-muted/20 p-3" open={isOpen} onToggle={event => setIsOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium text-sm">{translateUi(uiLanguage, "External sources & verification")} <span className="text-muted-foreground font-normal">({Object.keys(metadata).length} {translateUi(uiLanguage, "added ·")} {fields.length} {translateUi(uiLanguage, "available)")}</span></summary>
      <p className="mt-2 text-xs text-muted-foreground">{translateUi(uiLanguage, "Add the official source used for identity fields, factual data and editorial sections on the public detail page. This verification information stays in the admin catalogue and is not displayed publicly.")}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">{translateUi(uiLanguage, "Live counts and catalogue lists are calculated by the system from linked records, so they do not require a manual source.")}</p>
      {fields.some(([key]) => key === "countryGuide") && <p className="mt-1 text-[11px] text-muted-foreground"><strong>{translateUi(uiLanguage, "Country source sheet:")}</strong> {translateUi(uiLanguage, "use one Google Sheet per country with the exact columns")} <code>{"Topic title"}</code> {translateUi(uiLanguage, "and")} <code>{"Verified content"}</code>{translateUi(uiLanguage, ". Allow link viewing or share the file with the Google Sheets service account configured in Integrations. Topic titles route verified rows to the relevant AI section; they are guidance keys, not public headings or hardcoded copy.")}</p>}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Select value={selectedField} onValueChange={setSelectedField}>
          <SelectTrigger className="min-w-0 flex-1"><SelectValue placeholder={translateUi(uiLanguage, "Choose a field")} /></SelectTrigger>
          <SelectContent className="max-h-80">{available.map(([key, label, group]) => <SelectItem key={key} value={key}><span className="text-muted-foreground">{group} ·</span> {label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="button" variant="outline" disabled={!selectedField} onClick={() => { if (selectedField) { onChange({ ...metadata, [selectedField]: {} }); setSelectedField(""); } }}><Plus className="h-4 w-4 mr-1" />{translateUi(uiLanguage, "Add source")}</Button>
      </div>
      <div className="mt-3 space-y-3">
        {Object.entries(metadata).map(([key, entry]) => {
          const option = fields.find(([field]) => field === key);
          const label = option?.[1] ?? key;
          const group = option?.[2];
          return <div key={key} className="rounded-md border bg-background p-3 space-y-2">
            <div className="flex items-center justify-between"><div><span className="text-sm font-semibold">{label}</span>{group && <span className="ml-2 text-[11px] text-muted-foreground">{group}</span>}</div><Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => { const next = { ...metadata }; delete next[key]; onChange(next); }}><Trash2 className="h-3.5 w-3.5" /></Button></div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div><Label className="text-xs">{translateUi(uiLanguage, "Source / institution")}</Label><Input className="mt-1" value={entry.sourceName ?? ""} onChange={e => setEntry(key, { sourceName: e.target.value })} placeholder={translateUi(uiLanguage, "Official institution")} /></div>
              <div><Label className="text-xs">{translateUi(uiLanguage, "Source URL")}</Label><Input className="mt-1" type="url" value={entry.sourceUrl ?? ""} onChange={e => setEntry(key, { sourceUrl: e.target.value })} placeholder="https://..." /></div>
              <div><Label className="text-xs">{translateUi(uiLanguage, "Last verified")}</Label><Input className="mt-1" type="date" value={entry.verifiedAt?.slice(0, 10) ?? ""} onChange={e => setEntry(key, { verifiedAt: e.target.value })} /></div>
              <div><Label className="text-xs">{translateUi(uiLanguage, "Valid until")}</Label><Input className="mt-1" type="date" value={entry.validUntil?.slice(0, 10) ?? ""} onChange={e => setEntry(key, { validUntil: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">{translateUi(uiLanguage, "Internal verification note")}</Label><Input className="mt-1" value={entry.notes ?? ""} onChange={e => setEntry(key, { notes: e.target.value })} placeholder={translateUi(uiLanguage, "Optional note")} /></div>
          </div>;
        })}
      </div>
    </details>
  );
}

type ProgramTranslationRow = {
  programId: number;
  locale: string;
  status: "queued" | "processing" | "retrying" | "published" | "failed" | "stale_manual";
  isManual: boolean;
  attempts: number;
  errorCode?: string | null;
  translatedAt?: string | null;
};

/* ─── BulkImportModal ─────────────────────────────────────── */

type BulkImportResult = {
  inserted: number;
  skipped: number;
  updated?: number;
  invalidDocCells?: number;
  docsTouched?: number;
  unknownDocColumns?: string[];
  unknownDocColumnsMessage?: string;
  createdUniversities?: string[];
};

async function importRowsInChunks(
  endpoint: string,
  rows: Record<string, string>[],
  onProgress: (progress: BulkImportProgress) => void,
): Promise<BulkImportResult> {
  const chunks = chunkBulkImportRows(rows);
  const unknownDocColumns = new Set<string>();
  const createdUniversities = new Set<string>();
  let inserted = 0;
  let skipped = 0;
  let updated = 0;
  let docsTouched = 0;
  let invalidDocCells = 0;
  let sawUpdated = false;
  let sawDocsTouched = false;
  let sawInvalidDocCells = false;

  onProgress({ completed: 0, total: chunks.length });
  for (let index = 0; index < chunks.length; index++) {
    const result = await api(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(chunks[index]),
    }) as BulkImportResult;

    inserted += Number(result.inserted || 0);
    skipped += Number(result.skipped || 0);
    if (result.updated !== undefined) {
      sawUpdated = true;
      updated += Number(result.updated || 0);
    }
    if (result.docsTouched !== undefined) {
      sawDocsTouched = true;
      docsTouched += Number(result.docsTouched || 0);
    }
    if (result.invalidDocCells !== undefined) {
      sawInvalidDocCells = true;
      invalidDocCells += Number(result.invalidDocCells || 0);
    }
    for (const column of result.unknownDocColumns || []) unknownDocColumns.add(column);
    for (const university of result.createdUniversities || []) createdUniversities.add(university);
    onProgress({ completed: index + 1, total: chunks.length });
  }

  const unknown = [...unknownDocColumns].sort();
  return {
    inserted,
    skipped,
    ...(sawUpdated ? { updated } : {}),
    ...(sawDocsTouched ? { docsTouched } : {}),
    ...(sawInvalidDocCells ? { invalidDocCells } : {}),
    ...(unknown.length > 0 ? {
      unknownDocColumns: unknown,
      unknownDocColumnsMessage: `Tanımsız belge sütunları (katalogda yok, atlandı): ${unknown.join(", ")}`,
    } : {}),
    ...(createdUniversities.size > 0 ? { createdUniversities: [...createdUniversities] } : {}),
  };
}

type BulkPreviewResult = {
  rows: Array<{ row: number; action: "add" | "update" | "error"; program: string; university: string; currency?: string | null; wouldCreateUniversity?: boolean; errors: string[] }>;
  summary: { add: number; update: number; error: number };
  canImport: boolean;
  revision?: string;
};

function BulkImportModal({ open, onClose, title, templateRows, notesRows, onImport, onPreview, partnerProgramWorkbook = false }: {
  open: boolean; onClose: () => void; title: string;
  templateRows: Record<string, any>[];
  notesRows?: Record<string, any>[];
  onPreview?: (rows: Record<string, string>[]) => Promise<BulkPreviewResult>;
  partnerProgramWorkbook?: boolean;
  onImport: (
    rows: Record<string, string>[],
    onProgress: (progress: BulkImportProgress) => void,
    previewRevision?: string,
  ) => Promise<BulkImportResult>;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  const [result, setResult] = useState<BulkImportResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<BulkImportProgress | null>(null);
  const [pendingRows, setPendingRows] = useState<Record<string, string>[] | null>(null);
  const [preview, setPreview] = useState<BulkPreviewResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const progressSnapshot: { current: BulkImportProgress | null } = { current: null };
    try {
      setLoading(true);
      setResult(null);
      setError("");
      setProgress(null);
      setPendingRows(null);
      setPreview(null);
      const rows = await parseExcel(file, partnerProgramWorkbook);
      if (rows.length === 0) { setError(t("catalogPage.fileEmptyInvalid")); return; }
      if (onPreview) {
        const nextPreview = await onPreview(rows);
        setPendingRows(rows);
        setPreview(nextPreview);
        return;
      }
      const res = await onImport(rows, (nextProgress) => {
        progressSnapshot.current = nextProgress;
        setProgress(nextProgress);
      });
      setResult(res);
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : t("catalogPage.unknownError");
      console.error("[BulkImport] failed:", err);
      // Detect auth/CSRF errors and tell the user to sign in again instead of
      // showing a confusing generic "Import failed" message.
      if (/HTTP\s*401/i.test(msg) || /Authentication required/i.test(msg)) {
        setError(t("catalogPage.sessionExpired"));
      } else if (/HTTP\s*403/i.test(msg) || /CSRF/i.test(msg)) {
        setError(t("catalogPage.permissionDenied"));
      } else if (
        progressSnapshot.current &&
        progressSnapshot.current.completed > 0 &&
        progressSnapshot.current.completed < progressSnapshot.current.total
      ) {
        setError(t("catalogPage.importPartiallyCompleted", {
          completed: progressSnapshot.current.completed,
          total: progressSnapshot.current.total,
          msg,
        }));
      } else {
        // Surface the backend's reason (e.g. unknown university names) so the
        // user knows what to fix instead of seeing a generic "Import failed".
        setError(t("catalogPage.importFailedDetail", { msg }));
      }
    }
    finally { setLoading(false); if (fileRef.current) fileRef.current.value = ""; }
  };

  const confirmImport = async () => {
    if (!pendingRows || !preview?.canImport) return;
    try {
      setLoading(true);
      setError("");
      const res = await onImport(pendingRows, setProgress, preview.revision);
      setResult(res);
      setPendingRows(null);
      setPreview(null);
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : t("catalogPage.unknownError");
      setError(t("catalogPage.importFailedDetail", { msg }));
    } finally {
      setLoading(false);
    }
  };

  const reset = () => { setResult(null); setError(""); setProgress(null); setPendingRows(null); setPreview(null); onClose(); };

  return (
    <>
    <Dialog open={open} onOpenChange={reset}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{t("catalogPage.bulkImport")} — {title}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <Button variant="outline" size="sm" onClick={() => downloadExcelTemplate(templateRows, title, `${title.toLowerCase().replace(/\s/g, "_")}_template.xlsx`, notesRows)}>
            <Download className="h-4 w-4 mr-2" /> {t("catalogPage.downloadTemplate")}
          </Button>
          <div>
            <Label htmlFor="xlsxfile">{t("catalogPage.selectExcelFile")}</Label>
            <Input id="xlsxfile" ref={fileRef} type="file" accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" className="mt-1" onChange={handleFile} disabled={loading} />
          </div>
          {loading && (
            <p className="text-sm text-muted-foreground animate-pulse">
              {t("catalogPage.processing")}
              {progress && progress.total > 0 ? ` ${progress.completed}/${progress.total}` : ""}
            </p>
          )}
          {error && <p className="text-sm text-destructive flex items-center gap-1"><AlertTriangle className="h-4 w-4" />{error}</p>}
          {preview && (
            <div className="rounded-xl border bg-muted/20 p-3 space-y-3">
              <div className="flex flex-wrap gap-2 text-xs font-medium">
                <Badge className="bg-emerald-600">{translateUi(uiLanguage, "Eklenecek:")} {preview.summary.add}</Badge>
                <Badge className="bg-blue-600">{translateUi(uiLanguage, "Güncellenecek:")} {preview.summary.update}</Badge>
                <Badge variant={preview.summary.error ? "destructive" : "secondary"}>{translateUi(uiLanguage, "Hata:")} {preview.summary.error}</Badge>
              </div>
              <div className="max-h-56 overflow-auto rounded-lg border bg-background">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-muted"><tr><th className="p-2 text-left">{translateUi(uiLanguage, "Satır")}</th><th className="p-2 text-left">{translateUi(uiLanguage, "İşlem")}</th><th className="p-2 text-left">{translateUi(uiLanguage, "Okul / Program")}</th><th className="p-2 text-left">{translateUi(uiLanguage, "Sonuç")}</th></tr></thead>
                  <tbody>{preview.rows.map(item => (
                    <tr key={item.row} className="border-t align-top">
                      <td className="p-2">{item.row}</td>
                      <td className="p-2 font-medium">{item.action === "add" ? translateUi(uiLanguage, "Ekle") : item.action === "update" ? translateUi(uiLanguage, "Güncelle") : translateUi(uiLanguage, "Hata")}</td>
                      <td className="p-2"><div>{item.university}</div><div className="text-muted-foreground">{item.program}</div>{item.currency && <div className="text-muted-foreground">{item.currency}</div>}</td>
                      <td className="p-2 text-destructive">{item.errors.join("; ") || (item.wouldCreateUniversity ? translateUi(uiLanguage, "Okul da oluşturulacak") : translateUi(uiLanguage, "Hazır"))}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <p className="text-xs text-muted-foreground">{translateUi(uiLanguage, "Bu adım henüz veritabanında değişiklik yapmaz. Aynı okul + program + derece + dil kimliği yeniden yüklendiğinde yeni kayıt yerine güncelleme yapılır.")}</p>
              <Button onClick={confirmImport} disabled={!preview.canImport || loading} className="w-full">{translateUi(uiLanguage, "Onayla ve içe aktar")}</Button>
            </div>
          )}
          {result && (
            <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm space-y-1">
              <p className="font-medium text-green-700">{t("catalogPage.importCompleted")}</p>
              <p className="text-green-600">{t("catalogPage.importAdded", { n: result.inserted })}{result.updated ? ` — ${t("catalogPage.importUpdated", { n: result.updated })}` : null} — {t("catalogPage.importSkipped", { n: result.skipped })}</p>
              {result.createdUniversities && result.createdUniversities.length > 0 && (
                <p className="text-green-600 text-xs">
                  {t("catalogPage.importCreatedUniversities", { n: result.createdUniversities.length, names: result.createdUniversities.join(", ") })}
                </p>
              )}
              {(result.docsTouched !== undefined || result.invalidDocCells !== undefined) && (
                <p className="text-green-600 text-xs">
                  {result.docsTouched !== undefined && t("catalogPage.docReqsUpdated", { n: result.docsTouched })}
                  {result.invalidDocCells !== undefined && result.invalidDocCells > 0 && (
                    <span className="ml-2 text-amber-700">{t("catalogPage.skippedInvalidDocCells", { n: result.invalidDocCells })}</span>
                  )}
                </p>
              )}
            </div>
          )}
          {result && result.unknownDocColumns && result.unknownDocColumns.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm space-y-2">
              <p className="font-medium text-amber-800 flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4" />
                {t("catalogPage.unknownDocColumns")}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {result.unknownDocColumns.map(col => (
                  <code key={col} className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-xs font-mono break-all dark:bg-amber-900/40 dark:text-amber-200">
                    {col}
                  </code>
                ))}
              </div>
              <a
                href="/admin/catalog"
                className="inline-flex items-center gap-1 text-amber-900 underline hover:no-underline text-xs font-medium"
              >
                {t("catalogPage.goToDocCatalog")} <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}
        </div>
        <DialogFooter><Button variant="outline" onClick={reset}>{t("common.close")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

/* ─── Pagination ─────────────────────────────────────────── */
function Pagination({ page, totalPages, onPage }: { page: number; totalPages: number; onPage: (p: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <>
    <div className="flex items-center gap-2 justify-end mt-4">
      <Button size="icon" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
      <span className="text-sm text-muted-foreground">{page} / {totalPages}</span>
      <Button size="icon" variant="ghost" disabled={page >= totalPages} onClick={() => onPage(page + 1)}><ChevronRight className="h-4 w-4" /></Button>
    </div>
    </>
  );
}

function SelectAllBanner({ selectedCount, total, allMatchingSelected, selecting, onSelectAllMatching, onClear }: {
  selectedCount: number;
  total: number;
  allMatchingSelected: boolean;
  selecting: boolean;
  onSelectAllMatching: () => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
      {allMatchingSelected ? (
        <>
          <span className="text-muted-foreground">{t("catalogPage.allItemsSelected", { n: total })}</span>
          <button type="button" className="font-medium text-primary hover:underline" onClick={onClear}>
            {t("catalogPage.clearSelection")}
          </button>
        </>
      ) : (
        <>
          <span className="text-muted-foreground">{t("catalogPage.pageItemsSelected", { n: selectedCount })}</span>
          <button
            type="button"
            className="font-medium text-primary hover:underline disabled:opacity-50"
            onClick={onSelectAllMatching}
            disabled={selecting}
          >
            {selecting ? t("catalogPage.selecting") : t("catalogPage.selectAllItems", { n: total })}
          </button>
        </>
      )}
    </div>
  );
}

/* ─── Sort helpers ──────────────────────────────────────── */
type SortState = { col: string; dir: "asc" | "desc" };

function sortCompare<T>(a: T, b: T, key: keyof T, dir: "asc" | "desc"): number {
  const av = a[key] ?? "";
  const bv = b[key] ?? "";
  const cmp = String(av).localeCompare(String(bv), "tr", { numeric: true, sensitivity: "base" });
  return dir === "asc" ? cmp : -cmp;
}

function SortTh({ label, col, sort, onSort, className }: { label: string; col: string; sort: SortState; onSort: (col: string) => void; className?: string }) {
  const { lang: uiLanguage } = useUiLanguage();
  const active = sort.col === col;
  return (
    <>
    <th
      className={`text-left px-4 py-2 font-medium cursor-pointer select-none hover:bg-muted/80 transition-colors ${className ?? ""}`}
      onClick={() => onSort(col)}
    >
      <span className="inline-flex items-center gap-1">
        {label}
        {active
          ? sort.dir === "asc"
            ? <ChevronUp className="h-3.5 w-3.5 text-primary" />
            : <ChevronDown className="h-3.5 w-3.5 text-primary" />
          : <ChevronsUpDown className="h-3 w-3 text-muted-foreground/50" />
        }
      </span>
    </th>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════
   COUNTRIES TAB
══════════════════════════════════════════════════════════ */
function useCatalogFilterLanguage() {
  const { lang } = useI18n();
  const label = (en: string, tr: string) => lang === "tr" ? tr : en;
  const presence = [
    { value: "present", label: label("Present", "Var") },
    { value: "missing", label: label("Missing", "Eksik") },
  ];
  return { label, presence };
}

function appendCatalogFilters(params: URLSearchParams, filters: CatalogFilterValues) {
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  return params;
}

function CountriesTab() {
  const { t, lang } = useI18n();
  const { label, presence } = useCatalogFilterLanguage();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(() => catalogEntry("countries").q);
  const dSearch = useDebounce(search);
  const [form, setForm] = useState<Partial<Country> | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [delId, setDelId] = useState<number | null>(null);
  const [sort, setSort] = useState<SortState>({ col: "name", dir: "asc" });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkDelOpen, setBulkDelOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const [inheritUniversityTypes, setInheritUniversityTypes] = useState(true);
  const [countryUniversityTypes, setCountryUniversityTypes] = useState<string[]>([]);
  const [advanced, setAdvanced] = useState<CatalogFilterValues>({});

  const [fName, setFName] = useState("");
  const [fCode, setFCode] = useState("");
  const [fStatus, setFStatus] = useState("");
  const dfName = useDebounce(fName);
  const dfCode = useDebounce(fCode);

  const listParams = appendCatalogFilters(new URLSearchParams(), advanced);
  if (dSearch) listParams.set("search", dSearch);
  if (dfName) listParams.set("name", dfName);
  if (dfCode) listParams.set("code", dfCode);
  if (fStatus) listParams.set("status", fStatus);
  const { data } = useQuery({
    queryKey: ["countries", listParams.toString(), page],
    queryFn: () => api(`/api/countries?${listParams}&page=${page}&limit=50`),
    placeholderData: undefined,
  });
  const countries: Country[] = data?.data ?? [];
  useOpenCatalogEntry("countries", countries, setForm);
  const totalPages = Math.ceil((data?.meta?.total ?? 0) / 50);

  const catalogOptionsQuery = useQuery({
    queryKey: ["catalog-options"],
    queryFn: () => api("/api/catalog-options"),
  });
  const countryTypeRuleQuery = useQuery<CountryUniversityTypeRule>({
    queryKey: ["country-public-university-types", form?.id],
    queryFn: () => api(`/api/countries/${form!.id}/public-university-types`),
    enabled: Boolean(form?.id),
  });
  const universityTypeOptions: Array<{ id: number; value: string; label: string }> = form?.id
    ? countryTypeRuleQuery.data?.options || []
    : ((catalogOptionsQuery.data as any)?.grouped?.university_type || [])
      .filter((option: any) => option.isActive)
      .map((option: any) => ({
        id: option.id,
        value: option.value,
        label: typeof option.metadata?.label === "string" && option.metadata.label.trim()
          ? option.metadata.label.trim()
          : option.value,
      }));

  useEffect(() => {
    if (!form) return;
    if (!form.id) {
      setInheritUniversityTypes(true);
      setCountryUniversityTypes([]);
      return;
    }
    if (!countryTypeRuleQuery.data) return;
    setInheritUniversityTypes(countryTypeRuleQuery.data.inherited);
    setCountryUniversityTypes(countryTypeRuleQuery.data.selectedTypes || []);
  }, [form?.id, countryTypeRuleQuery.data]);

  const sorted = useMemo(() => {
    const colMap: Record<string, keyof Country> = { name: "name", code: "code", dialCode: "dialCode", status: "isActive" };
    const key = colMap[sort.col] ?? "name";
    return [...countries].sort((a, b) => sortCompare(a, b, key, sort.dir));
  }, [countries, sort]);

  function handleSort(col: string) {
    setSort(s => s.col === col ? { col, dir: s.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" });
  }

  const allSelected = sorted.length > 0 && sorted.every(c => selected.has(c.id));
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(sorted.map(c => c.id)));
  }
  function toggleOne(id: number) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  const save = useMutation({
    mutationFn: async (f: Partial<Country>) => {
      const payload = {
        ...f,
        publicUniversityTypes: {
          inheritDefault: inheritUniversityTypes,
          universityTypes: inheritUniversityTypes ? [] : countryUniversityTypes,
        },
      };
      const saved = f.id
        ? await api(`/api/countries/${f.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await api("/api/countries", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      return saved;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["countries"] });
      qc.invalidateQueries({ queryKey: ["home-featured-destinations"] });
      qc.invalidateQueries({ queryKey: ["public-catalog-settings"] });
      qc.invalidateQueries({ queryKey: ["country-public-university-types"] });
      setForm(null);
      toast({ title: t("common.saved") });
    },
    onError: (error: Error) => toast({
      title: t("catalogPage.saveFailed"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const del = useMutation({
    mutationFn: (id: number) => apiDelete(`/api/countries/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["countries"] }); setDelId(null); },
  });

  async function handleBulkDelete() {
    setBulkDeleting(true);
    const count = selected.size;
    const failures = await bulkDelete([...selected], id => `/api/countries/${id}`);
    setSelected(new Set());
    setBulkDelOpen(false);
    setBulkDeleting(false);
    qc.invalidateQueries({ queryKey: ["countries"] });
    if (failures > 0) toast({ title: t("catalogPage.bulkDeleteFailed"), description: t("catalogPage.bulkDeleteFailedDesc", { failed: failures, total: count }), variant: "destructive" });
  }

  const total = data?.meta?.total ?? 0;
  const allMatchingSelected = total > 0 && selected.size >= total;
  const selectionScope = useRef("");
  selectionScope.current = JSON.stringify([page, search, fName, fCode, fStatus, advanced]);
  async function selectAllMatching() {
    const scope = selectionScope.current;
    setSelectingAll(true);
    try {
      const ids = await fetchAllIds(`/api/countries?${listParams}`);
      if (scope === selectionScope.current) setSelected(new Set(ids));
    } catch {} finally { setSelectingAll(false); }
  }
  async function runExport(onlySelected: boolean) {
    try {
      let list = await fetchAllRows<Country>(`/api/countries?${listParams}`);
      if (onlySelected) list = list.filter(c => selected.has(c.id));
      const rows = list.map((c: Country) => ({
        Name: c.name, "ISO Code": c.code, "Flag Emoji": c.flagEmoji ?? "",
        "Dial Code": c.dialCode ?? "",
        "Source Metadata JSON": JSON.stringify(c.sourceMetadata ?? {}),
        ...catalogSourceColumns(c.sourceMetadata, SOURCE_FIELDS.country),
        Status: c.isActive ? "Active" : "Inactive",
      }));
      await exportToExcel(rows, "Countries", `countries-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch {}
  }

  const handleBulkImport = async (
    rows: Record<string, string>[],
    onProgress: (progress: BulkImportProgress) => void,
  ) => {
    const res = await importRowsInChunks("/api/countries/bulk", rows, onProgress);
    qc.invalidateQueries({ queryKey: ["countries"] });
    return res;
  };

  const templateRows = [
    { name: "Türkiye", code: "TR", flagEmoji: "🇹🇷", dialCode: "+90", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.country) },
    { name: "United Kingdom", code: "GB", flagEmoji: "🇬🇧", dialCode: "+44", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.country) },
    { name: "Germany", code: "DE", flagEmoji: "🇩🇪", dialCode: "+49", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.country) },
    { name: "France", code: "FR", flagEmoji: "🇫🇷", dialCode: "+33", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.country) },
  ];

  return (
    <>
    <div className="space-y-4">
      <div className={CATALOG_TOOLBAR}>
        <div className={CATALOG_SEARCH}>
          <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input placeholder={t("catalogPage.searchCountries")} className="ps-8" value={search} onChange={e => { setSearch(e.target.value); setPage(1); setSelected(new Set()); }} />
        </div>
        <BulkSelectionBar count={selected.size}>
          <Button variant="destructive" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => setBulkDelOpen(true)}>
            <Trash2 className="h-4 w-4 mr-2" />{t("catalogPage.deleteSelected", { n: selected.size })}
          </Button>
          <Button variant="outline" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => runExport(true)}>
            <Download className="h-4 w-4 mr-2" />{t("catalogPage.exportSelected", { n: selected.size })}
          </Button>
        </BulkSelectionBar>
        <Button variant="outline" onClick={() => setBulkOpen(true)}><Upload className="h-4 w-4 mr-2" />{t("catalogPage.importExcel")}</Button>
        <Button variant="outline" onClick={() => runExport(false)}><Download className="h-4 w-4 mr-2" />{t("catalogPage.exportExcel")}</Button>
        <Button onClick={() => setForm({ isActive: true })}><Plus className="h-4 w-4 mr-2" />{t("catalogPage.addCountry")}</Button>
      </div>

      <CatalogFilterPanel values={advanced} onApply={next => { setAdvanced(next); setPage(1); setSelected(new Set()); }} fields={[
        { key: "dialCodeState", label: label("Dial code", "Telefon kodu"), options: presence },
        { key: "hero", label: label("Homepage hero", "Ana sayfa vitrininde"), options: [
          { value: "visible", label: label("Visible", "Görünür") },
          { value: "hidden", label: label("Hidden", "Gizli") },
        ] },
      ]} />
      <TableScrollArea label={t("adminCatalog.tabCountries")} className="rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="px-4 py-2 w-8">
                <RowSelectionCheckbox aria-label={t("common.selectAll")} checked={pageSelectionState(sorted.map(row => row.id), id => selected.has(id))} disabled={!sorted.length || selectingAll} onCheckedChange={toggleAll} />
              </th>
              <ColumnHeader asTh label={t("catalogPage.country")}
                sort={{ sortKey: "name", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "text", value: fName, onChange: v => { setFName(v); setPage(1); setSelected(new Set()); }, placeholder: t("catalogPage.filterByName"), label: t("catalogPage.country") }} />
              <ColumnHeader asTh label={t("catalogPage.code")}
                sort={{ sortKey: "code", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "text", value: fCode, onChange: v => { setFCode(v.toUpperCase()); setPage(1); setSelected(new Set()); }, placeholder: t("catalogPage.codePlaceholder"), label: t("catalogPage.isoCode") }} />
              <ColumnHeader asTh label={t("catalogPage.dialCode")}
                sort={{ sortKey: "dialCode", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }} />
              <ColumnHeader asTh label={t("common.status")}
                sort={{ sortKey: "status", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "select", value: fStatus || "all", onChange: v => { setFStatus(v === "all" ? "" : v); setPage(1); setSelected(new Set()); },
                  options: [{ value: "active", label: t("common.active") }, { value: "inactive", label: t("common.inactive") }], allLabel: t("common.all"), label: t("common.status") }} />
              <th scope="col" className="px-4 py-2 text-end text-xs font-medium text-muted-foreground">{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {sorted.length === 0 && (
              <tr><td colSpan={6} className="text-center py-8 text-muted-foreground">{t("catalogPage.noCountriesFound")}</td></tr>
            )}
            {sorted.map(c => (
              <tr key={c.id} className={`hover:bg-muted/20 transition-colors ${selected.has(c.id) ? "bg-primary/5" : ""}`}>
                <td className="px-4 py-2.5">
                  <RowSelectionCheckbox aria-label={t("agentStudents.selectRow") + " " + c.name} checked={selected.has(c.id)} onCheckedChange={() => toggleOne(c.id)} />
                </td>
                <td className="px-4 py-2.5 font-medium"><span className="inline-flex items-center gap-1.5">{c.code ? <CountryFlag code={c.code} size="md" /> : null}{c.name}</span></td>
                <td className="px-4 py-2.5 text-muted-foreground font-mono">{c.code}</td>
                <td className="px-4 py-2.5 text-muted-foreground font-mono">{c.dialCode || "—"}</td>
                <td className="px-4 py-2.5">
                  <Badge variant={c.isActive ? "default" : "secondary"} className="text-xs">{c.isActive ? t("common.active") : t("common.inactive")}</Badge>
                </td>
                <td className="px-4 py-2.5 text-end">
                  <TableRowActions recordLabel={c.name}>
                    <DropdownMenuItem onSelect={() => setForm(c)}><Pencil /> {t("common.edit")}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDelId(c.id)}><Trash2 /> {t("common.delete")}</DropdownMenuItem>
                  </TableRowActions>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScrollArea>
      {allSelected && total > sorted.length && (
        <SelectAllBanner
          selectedCount={selected.size}
          total={total}
          allMatchingSelected={allMatchingSelected}
          selecting={selectingAll}
          onSelectAllMatching={selectAllMatching}
          onClear={() => setSelected(new Set())}
        />
      )}
      <Pagination page={page} totalPages={totalPages} onPage={p => { setPage(p); setSelected(new Set()); }} />

      {/* Add/Edit Modal */}
      <Dialog open={form !== null} onOpenChange={o => !o && setForm(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{form?.id ? t("catalogPage.editCountry") : t("catalogPage.newCountry")}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>{t("catalogPage.countryNameReq")}</Label><Input className="mt-1" value={form?.name ?? ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></div>
            <div><Label>{t("catalogPage.isoCode2Req")}</Label><Input className="mt-1 uppercase" maxLength={2} value={form?.code ?? ""} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} /></div>
            <div><Label>{t("catalogPage.flagEmoji")}</Label><Input className="mt-1" placeholder="🇹🇷" value={form?.flagEmoji ?? ""} onChange={e => setForm(f => ({ ...f, flagEmoji: e.target.value }))} /></div>
            <div><Label>{t("catalogPage.dialCodeOptional")}</Label><Input className="mt-1 font-mono" placeholder="+90" value={form?.dialCode ?? ""} onChange={e => setForm(f => ({ ...f, dialCode: e.target.value }))} /></div>
            <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
              <div>
                <Label className="text-sm font-semibold">{t("adminCatalog.publicCatalogCountryRules")}</Label>
                <p className="mt-1 text-xs text-muted-foreground">{t("adminCatalog.publicCatalogCountryRulesHelp")}</p>
              </div>
              {form?.id && countryTypeRuleQuery.isLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("adminCatalog.publicCatalogLoading")}
                </div>
              ) : (
                <>
                  <label className="flex cursor-pointer items-center justify-between gap-4 rounded-md border bg-background p-3">
                    <span>
                      <span className="block text-sm font-medium">{t("adminCatalog.publicCatalogUseDefault")}</span>
                      <span className="block text-xs text-muted-foreground">{t("adminCatalog.publicCatalogDefaultTypesHelp")}</span>
                    </span>
                    <Switch checked={inheritUniversityTypes} onCheckedChange={setInheritUniversityTypes} />
                  </label>
                  {!inheritUniversityTypes && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {universityTypeOptions.map((option) => {
                        const checked = countryUniversityTypes.includes(option.value);
                        return (
                          <label key={option.id} className={cn(
                            "flex cursor-pointer items-start gap-2 rounded-md border bg-background p-3 text-sm hover:bg-muted/40",
                            checked && "border-primary/40 bg-primary/5",
                          )}>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => setCountryUniversityTypes((current) => checked
                                ? current.filter((value) => value !== option.value)
                                : [...current, option.value])}
                            />
                            <span className="min-w-0">
                              <span className="block font-medium">{option.label}</span>
                              {option.label !== option.value && <span className="block text-xs text-muted-foreground">{option.value}</span>}
                            </span>
                          </label>
                        );
                      })}
                      {universityTypeOptions.length === 0 && (
                        <p className="text-sm text-muted-foreground">{t("adminCatalog.publicCatalogTypesHelp")}</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div><Label htmlFor="country-home-hero">{translateUi(lang, "Show in homepage hero", "Ana sayfa hero’sunda göster")}</Label><p className="mt-1 text-xs text-muted-foreground">{translateUi(lang, "Shown only when this country has publicly visible universities.", "Yalnızca bu ülkede herkese açık üniversiteler varsa gösterilir.")}</p></div>
              <Switch id="country-home-hero" checked={form?.showInHomeHero ?? true} onCheckedChange={showInHomeHero => setForm(f => ({ ...f, showInHomeHero }))} />
            </div>
            <SourceMetadataEditor value={form?.sourceMetadata} fields={SOURCE_FIELDS.country} onChange={sourceMetadata => setForm(f => ({ ...f, sourceMetadata }))} />
            <div className="flex items-center justify-between">
              <Label>{t("common.active")}</Label>
              <Switch checked={form?.isActive ?? true} onCheckedChange={v => setForm(f => ({ ...f, isActive: v }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>{t("common.cancel")}</Button>
            <Button onClick={() => save.mutate(form!)} disabled={save.isPending || !form?.name || !form?.code || Boolean(form?.id && countryTypeRuleQuery.isLoading)}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {save.isPending ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Single delete confirm */}
      <Dialog open={delId !== null} onOpenChange={o => !o && setDelId(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.deleteCountry")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmDeleteCountry")}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelId(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={() => del.mutate(delId!)} disabled={del.isPending}>{t("common.delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk delete confirm */}
      <Dialog open={bulkDelOpen} onOpenChange={o => !o && setBulkDelOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.bulkDelete")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmBulkDeleteCountries", { n: selected.size })}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDelOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={handleBulkDelete} disabled={bulkDeleting}>
              {bulkDeleting ? t("catalogPage.deleting") : t("catalogPage.deleteNCountries", { n: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BulkImportModal open={bulkOpen} onClose={() => setBulkOpen(false)} title={t("adminCatalog.tabCountries")} templateRows={templateRows} notesRows={catalogSourceNotes(SOURCE_FIELDS.country)} onImport={handleBulkImport} />
    </div>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════
   CITIES TAB
══════════════════════════════════════════════════════════ */
function CitiesTab() {
  const { lang: uiLanguage } = useUiLanguage();
  const { label, presence } = useCatalogFilterLanguage();
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(() => catalogEntry("cities").q);
  const [filterCountry, setFilterCountry] = useState(() => {
    const value = new URLSearchParams(window.location.search).get("countryId") ?? "";
    return catalogEntry("cities").sourceId && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2_147_483_647 ? value : "all";
  });
  const dSearch = useDebounce(search);
  const [form, setForm] = useState<Partial<City> | null>(null);
  const [externalForm, setExternalForm] = useState<CityExternalFacts>({});
  const [weatherState, setWeatherState] = useState<CityWeatherAdminState | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [coordinateBulkOpen, setCoordinateBulkOpen] = useState(false);
  const [delId, setDelId] = useState<number | null>(null);
  const [sort, setSort] = useState<SortState>({ col: "name", dir: "asc" });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkDelOpen, setBulkDelOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const [advanced, setAdvanced] = useState<CatalogFilterValues>({});

  const [fName, setFName] = useState("");
  const [fStatus, setFStatus] = useState("");
  const dfName = useDebounce(fName);

  const { data: countriesData } = useQuery({
    queryKey: ["all-countries-cities"],
    queryFn: () => api("/api/countries?limit=500"),
  });
  const countries: Country[] = countriesData?.data ?? [];
  const countryMap: Record<number, Country> = Object.fromEntries(countries.map(c => [c.id, c]));

  const languageOptions = useQuery({
    queryKey: ["catalog-options"],
    queryFn: () => api("/api/catalog-options"),
  });
  const teachingLanguages = ((languageOptions.data?.grouped?.language ?? []) as CatalogOption[])
    .filter(option => option.isActive).map(option => ({ value: option.value, label: option.value }));
  const listParams = appendCatalogFilters(new URLSearchParams(), advanced);
  if (dSearch) listParams.set("search", dSearch);
  if (dfName) listParams.set("name", dfName);
  if (filterCountry !== "all") listParams.set("countryId", filterCountry);
  if (fStatus) listParams.set("status", fStatus);
  const { data } = useQuery({
    queryKey: ["cities", listParams.toString(), page],
    queryFn: () => api(`/api/cities?${listParams}&page=${page}&limit=50`),
    placeholderData: undefined,
  });
  const cities: City[] = data?.data ?? [];
  const openCity = useCallback(async (city: City) => {
    setForm(city);
    const [external, weather] = await Promise.allSettled([
      api(`/api/cities/${city.id}/external-facts`),
      api(`/api/cities/${city.id}/weather`),
    ]);
    setExternalForm(external.status === "fulfilled" ? external.value : {});
    setWeatherState(weather.status === "fulfilled" ? weather.value : null);
  }, []);
  useOpenCatalogEntry("cities", cities, openCity);
  const totalPages = Math.ceil((data?.meta?.total ?? 0) / 50);

  const sorted = useMemo(() => {
    const key = sort.col === "country" ? "countryId" : sort.col === "status" ? "isActive" : "name";
    return [...cities].sort((a, b) => {
      if (sort.col === "country") {
        const an = countryMap[a.countryId]?.name ?? "";
        const bn = countryMap[b.countryId]?.name ?? "";
        const cmp = an.localeCompare(bn, "tr", { sensitivity: "base" });
        return sort.dir === "asc" ? cmp : -cmp;
      }
      return sortCompare(a, b, key as keyof City, sort.dir);
    });
  }, [cities, sort, countryMap]);

  function handleSort(col: string) {
    setSort(s => s.col === col ? { col, dir: s.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" });
  }

  const allSelected = sorted.length > 0 && sorted.every(c => selected.has(c.id));
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(sorted.map(c => c.id)));
  }
  function toggleOne(id: number) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  const save = useMutation({
    mutationFn: async (f: Partial<City>) => {
      const city = f.id
        ? await api(`/api/cities/${f.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f) })
        : await api("/api/cities", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f) });
      await api(`/api/cities/${city.id}/external-facts`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(externalForm) });
      return city;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cities"] });
      setForm(null);
      toast({ title: t("common.saved") });
    },
    onError: (error: Error) => toast({
      title: t("catalogPage.saveFailed"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const del = useMutation({
    mutationFn: (id: number) => apiDelete(`/api/cities/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cities"] }); setDelId(null); },
  });

  const refreshWeather = useMutation({
    mutationFn: async (cityId: number) => api(`/api/cities/${cityId}/weather/refresh`, { method: "POST" }),
    onSuccess: async (_result, cityId) => {
      setWeatherState(await api(`/api/cities/${cityId}/weather`));
      toast({ title: translateUi(uiLanguage, "Weather snapshot refreshed"), description: translateUi(uiLanguage, "Public city and university pages now use the stored result.") });
    },
    onError: (error: Error) => toast({ title: translateUi(uiLanguage, "Weather could not be refreshed"), description: error.message, variant: "destructive" }),
  });

  async function handleBulkDelete() {
    setBulkDeleting(true);
    const count = selected.size;
    const failures = await bulkDelete([...selected], id => `/api/cities/${id}`);
    setSelected(new Set());
    setBulkDelOpen(false);
    setBulkDeleting(false);
    qc.invalidateQueries({ queryKey: ["cities"] });
    if (failures > 0) toast({ title: t("catalogPage.bulkDeleteFailed"), description: t("catalogPage.bulkDeleteFailedDesc", { failed: failures, total: count }), variant: "destructive" });
  }

  const total = data?.meta?.total ?? 0;
  const allMatchingSelected = total > 0 && selected.size >= total;
  const selectionScope = useRef("");
  selectionScope.current = JSON.stringify([page, search, filterCountry, fName, fStatus, advanced]);
  async function selectAllMatching() {
    const scope = selectionScope.current;
    setSelectingAll(true);
    try {
      const ids = await fetchAllIds(`/api/cities?${listParams}`);
      if (scope === selectionScope.current) setSelected(new Set(ids));
    } catch {} finally { setSelectingAll(false); }
  }
  async function runExport(onlySelected: boolean) {
    try {
      const allCities = { data: await fetchAllRows<City>(`/api/cities?${listParams}`) };
      const cMap = Object.fromEntries(countries.map(c => [c.id, c]));
      let list = (allCities?.data ?? allCities ?? []) as City[];
      if (onlySelected) list = list.filter(c => selected.has(c.id));
      const rows = list.map((c: City) => ({
        Name: c.name, Country: cMap[c.countryId]?.name ?? "", "Country Code": cMap[c.countryId]?.code ?? "",
        "Transport Modes": c.transportModes.join(", "),
        "Campus Geography": c.campusGeography ?? "", Latitude: c.latitude ?? "", Longitude: c.longitude ?? "",
        "Source Metadata JSON": JSON.stringify(c.sourceMetadata ?? {}),
        ...catalogSourceColumns(c.sourceMetadata, SOURCE_FIELDS.city),
        Status: c.isActive ? "Active" : "Inactive",
      }));
      await exportToExcel(rows, "Cities", `cities-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch {}
  }

  const handleBulkImport = async (
    rows: Record<string, string>[],
    onProgress: (progress: BulkImportProgress) => void,
  ) => {
    const res = await importRowsInChunks("/api/cities/bulk", rows, onProgress);
    qc.invalidateQueries({ queryKey: ["cities"] });
    return res;
  };

  const handleCoordinateBulkImport = async (
    rows: Record<string, string>[],
    onProgress: (progress: BulkImportProgress) => void,
  ) => {
    const res = await importRowsInChunks("/api/cities/bulk-coordinates", rows, onProgress);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["cities"] }),
      qc.invalidateQueries({ queryKey: ["catalog-weather-status"] }),
    ]);
    return res;
  };

  const templateRows = [
    { name: "İstanbul", countryCode: "TR", transportModes: "Metro, Tram, Bus, Ferry", campusGeography: "Europe · Asia", latitude: "41.0082", longitude: "28.9784", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.city), climateProvider: "MGM", climateSourceUrl: "https://www.mgm.gov.tr/", climateSummary: "6.8°C Jan · 24.7°C Jul–Aug", climateAnnualAverageC: "", climateVerifiedAt: "2026-10-08", climateMonthsJson: "[]", housingProvider: "DormBooking", housingSourceUrl: "https://dormbooking.com/", housingSummary: "University · private · rental", housingVerifiedAt: "2026-10-08", housingFormatsJson: "[]" },
    { name: "Ankara", countryCode: "TR", transportModes: "Metro, Bus", campusGeography: "Central Anatolia", latitude: "39.9334", longitude: "32.8597", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.city) },
  ];
  const coordinateTemplateRows = [
    {
      id: "1",
      name: "Istanbul",
      countryCode: "TR",
      latitude: "41.01384",
      longitude: "28.94966",
      sourceName: "GeoNames",
      sourceUrl: "https://www.geonames.org/745044",
      verifiedAt: new Date().toISOString().slice(0, 10),
      notes: "WGS84 city-centre coordinate matched by city and ISO country code.",
    },
  ];

  return (
    <>
    <div className="space-y-4">
      <div className={CATALOG_TOOLBAR}>
        <div className={CATALOG_SEARCH}>
          <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input placeholder={t("catalogPage.searchCities")} className="ps-8" value={search} onChange={e => { setSearch(e.target.value); setPage(1); setSelected(new Set()); }} />
        </div>
        <SearchableSelect
          value={filterCountry}
          wrapItems
          wrapLabel
          onValueChange={v => { setFilterCountry(v); setPage(1); setSelected(new Set()); }}
          placeholder={t("catalogPage.allCountries")}
          className="w-[200px]"
          options={[
            { value: "all", label: t("catalogPage.allCountries") },
            ...countries.map(c => ({
              value: String(c.id),
              label: c.name,
              icon: c.code ? <CountryFlag code={c.code} size="sm" /> : undefined,
            })),
          ]}
        />
        <BulkSelectionBar count={selected.size}>
          <Button variant="destructive" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => setBulkDelOpen(true)}>
            <Trash2 className="h-4 w-4 mr-2" />{t("catalogPage.deleteSelected", { n: selected.size })}
          </Button>
          <Button variant="outline" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => runExport(true)}>
            <Download className="h-4 w-4 mr-2" />{t("catalogPage.exportSelected", { n: selected.size })}
          </Button>
        </BulkSelectionBar>
        <Button variant="outline" onClick={() => setBulkOpen(true)}><Upload className="h-4 w-4 mr-2" />{t("catalogPage.importExcel")}</Button>
        <Button variant="outline" onClick={() => setCoordinateBulkOpen(true)}><Globe className="h-4 w-4 mr-2" />{t("catalogPage.importCoordinates")}</Button>
        <Button variant="outline" onClick={() => runExport(false)}><Download className="h-4 w-4 mr-2" />{t("catalogPage.exportExcel")}</Button>
        <Button onClick={() => { setForm({ isActive: true, transportModes: [] }); setExternalForm({}); setWeatherState(null); }}><Plus className="h-4 w-4 mr-2" />{t("catalogPage.addCity")}</Button>
      </div>

      <CatalogFilterPanel values={advanced} onApply={next => { setAdvanced(next); setPage(1); setSelected(new Set()); }} fields={[
        { key: "coordinates", label: label("Coordinates", "Koordinatlar"), options: presence },
        { key: "teachingLanguage", label: label("Teaching language", "Eğitim dili"), options: teachingLanguages },
      ]} />
      <TableScrollArea label={t("adminCatalog.tabCities")} className="rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="px-4 py-2 w-8">
                <RowSelectionCheckbox aria-label={t("common.selectAll")} checked={pageSelectionState(sorted.map(row => row.id), id => selected.has(id))} disabled={!sorted.length || selectingAll} onCheckedChange={toggleAll} />
              </th>
              <ColumnHeader asTh label={t("catalogPage.city")}
                sort={{ sortKey: "name", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "text", value: fName, onChange: v => { setFName(v); setPage(1); setSelected(new Set()); }, placeholder: t("catalogPage.filterByName"), label: t("catalogPage.city") }} />
              <ColumnHeader asTh label={t("catalogPage.country")}
                sort={{ sortKey: "country", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "select", value: filterCountry, onChange: v => { setFilterCountry(v); setPage(1); setSelected(new Set()); },
                  options: countries.map(c => ({ value: String(c.id), label: c.name })), allLabel: t("catalogPage.allCountries"), allValue: "all", label: t("catalogPage.country") }} />
              <ColumnHeader asTh label={t("common.status")}
                sort={{ sortKey: "status", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "select", value: fStatus || "all", onChange: v => { setFStatus(v === "all" ? "" : v); setPage(1); setSelected(new Set()); },
                  options: [{ value: "active", label: t("common.active") }, { value: "inactive", label: t("common.inactive") }], allLabel: t("common.all"), label: t("common.status") }} />
              <th scope="col" className="px-4 py-2 text-end text-xs font-medium text-muted-foreground">{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {sorted.length === 0 && (
              <tr><td colSpan={5} className="text-center py-8 text-muted-foreground">{t("catalogPage.noCitiesFound")}</td></tr>
            )}
            {sorted.map(c => (
              <tr key={c.id} className={`hover:bg-muted/20 transition-colors ${selected.has(c.id) ? "bg-primary/5" : ""}`}>
                <td className="px-4 py-2.5">
                  <RowSelectionCheckbox aria-label={t("agentStudents.selectRow") + " " + c.name} checked={selected.has(c.id)} onCheckedChange={() => toggleOne(c.id)} />
                </td>
                <td className="px-4 py-2.5 font-medium">{c.name}</td>
                <td className="px-4 py-2.5 text-muted-foreground"><span className="inline-flex items-center gap-1.5">{countryMap[c.countryId]?.code ? <CountryFlag code={countryMap[c.countryId].code} size="sm" /> : null}{countryMap[c.countryId]?.name ?? c.countryId}</span></td>
                <td className="px-4 py-2.5">
                  <Badge variant={c.isActive ? "default" : "secondary"} className="text-xs">{c.isActive ? t("common.active") : t("common.inactive")}</Badge>
                </td>
                <td className="px-4 py-2.5 text-end">
                  <TableRowActions recordLabel={c.name}>
                    <DropdownMenuItem onSelect={() => void openCity(c)}><Pencil /> {t("common.edit")}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDelId(c.id)}><Trash2 /> {t("common.delete")}</DropdownMenuItem>
                  </TableRowActions>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScrollArea>
      {allSelected && total > sorted.length && (
        <SelectAllBanner
          selectedCount={selected.size}
          total={total}
          allMatchingSelected={allMatchingSelected}
          selecting={selectingAll}
          onSelectAllMatching={selectAllMatching}
          onClear={() => setSelected(new Set())}
        />
      )}
      <Pagination page={page} totalPages={totalPages} onPage={p => { setPage(p); setSelected(new Set()); }} />

      <Dialog open={form !== null} onOpenChange={o => !o && setForm(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{form?.id ? t("catalogPage.editCity") : t("catalogPage.newCity")}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>{t("catalogPage.cityNameReq")}</Label><Input className="mt-1" value={form?.name ?? ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></div>
            <div>
              <Label>{t("catalogPage.countryReq")}</Label>
              <SearchableSelect
                className="mt-1"
                value={form?.countryId ? String(form.countryId) : ""}
                onValueChange={v => setForm(f => ({ ...f, countryId: Number(v) }))}
                placeholder={t("catalogPage.selectCountry")}
                options={countries.map(c => ({
                  value: String(c.id),
                  label: c.name,
                  icon: c.code ? <CountryFlag code={c.code} size="sm" /> : undefined,
                }))}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label>{translateUi(uiLanguage, "Transport modes")}</Label><Input className="mt-1" placeholder={translateUi(uiLanguage, "Metro, Tram, Bus, Ferry")} value={(form?.transportModes ?? []).join(", ")} onChange={e => setForm(f => ({ ...f, transportModes: e.target.value.split(",").map(v => v.trim()).filter(Boolean) }))} /></div>
              <div className="sm:col-span-2"><Label>{translateUi(uiLanguage, "Campus geography")}</Label><Input className="mt-1" placeholder={translateUi(uiLanguage, "Europe · Asia")} value={form?.campusGeography ?? ""} onChange={e => setForm(f => ({ ...f, campusGeography: e.target.value }))} /></div>
              <div><Label>{translateUi(uiLanguage, "Latitude")}</Label><Input className="mt-1" type="number" step="any" value={form?.latitude ?? ""} onChange={e => setForm(f => ({ ...f, latitude: e.target.value === "" ? null : Number(e.target.value) }))} /></div>
              <div><Label>{translateUi(uiLanguage, "Longitude")}</Label><Input className="mt-1" type="number" step="any" value={form?.longitude ?? ""} onChange={e => setForm(f => ({ ...f, longitude: e.target.value === "" ? null : Number(e.target.value) }))} /></div>
            </div>
            <SourceMetadataEditor value={form?.sourceMetadata} fields={SOURCE_FIELDS.city} onChange={sourceMetadata => setForm(f => ({ ...f, sourceMetadata }))} />
            <div className="rounded-lg border p-3 space-y-3">
              <p className="text-sm font-semibold">{translateUi(uiLanguage, "External city data")}</p>
              <p className="text-xs text-muted-foreground">{translateUi(uiLanguage, "Climate and housing values are stored with provider, source and verification metadata; they are not CMS copy.")}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label>{translateUi(uiLanguage, "Climate provider")}</Label><Input className="mt-1" value={externalForm.climateProvider ?? ""} onChange={e => setExternalForm(f => ({ ...f, climateProvider: e.target.value }))} /></div>
                <div><Label>{translateUi(uiLanguage, "Climate source URL")}</Label><Input className="mt-1" value={externalForm.climateSourceUrl ?? ""} onChange={e => setExternalForm(f => ({ ...f, climateSourceUrl: e.target.value }))} /></div>
                <div><Label>{translateUi(uiLanguage, "Climate summary")}</Label><Input className="mt-1" placeholder={translateUi(uiLanguage, "6.8°C Jan · 24.7°C Jul–Aug")} value={externalForm.climateSummary ?? ""} onChange={e => setExternalForm(f => ({ ...f, climateSummary: e.target.value }))} /></div>
                <div><Label>{translateUi(uiLanguage, "Annual average °C")}</Label><Input className="mt-1" type="number" step="0.1" value={externalForm.climateAnnualAverageC ?? ""} onChange={e => setExternalForm(f => ({ ...f, climateAnnualAverageC: e.target.value === "" ? null : Number(e.target.value) }))} /></div>
                <div><Label>{translateUi(uiLanguage, "Housing provider")}</Label><Input className="mt-1" value={externalForm.housingProvider ?? ""} onChange={e => setExternalForm(f => ({ ...f, housingProvider: e.target.value }))} /></div>
                <div><Label>{translateUi(uiLanguage, "Housing source URL")}</Label><Input className="mt-1" value={externalForm.housingSourceUrl ?? ""} onChange={e => setExternalForm(f => ({ ...f, housingSourceUrl: e.target.value }))} /></div>
                <div className="sm:col-span-2"><Label>{translateUi(uiLanguage, "Housing summary")}</Label><Input className="mt-1" placeholder={translateUi(uiLanguage, "University · private · rental")} value={externalForm.housingSummary ?? ""} onChange={e => setExternalForm(f => ({ ...f, housingSummary: e.target.value }))} /></div>
              </div>
            </div>
            <div className="rounded-lg border p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><p className="text-sm font-semibold">{translateUi(uiLanguage, "Stored city weather")}</p><p className="text-xs text-muted-foreground">{translateUi(uiLanguage, "OpenWeather is called by the server at most once every 24 hours. Public pages only read this stored snapshot.")}</p></div>
                {form?.id && <Button type="button" variant="outline" size="sm" onClick={() => refreshWeather.mutate(form.id!)} disabled={refreshWeather.isPending || form.latitude == null || form.longitude == null}><RefreshCw className={cn("mr-2 h-4 w-4", refreshWeather.isPending && "animate-spin")} />{translateUi(uiLanguage, "Refresh now")}</Button>}
              </div>
              {!form?.id ? <p className="text-xs text-muted-foreground">{translateUi(uiLanguage, "Save the city before requesting weather.")}</p>
                : form.latitude == null || form.longitude == null ? <p className="text-xs text-amber-700">{translateUi(uiLanguage, "Latitude and longitude are required before weather can be synchronized.")}</p>
                  : <div className="grid gap-2 text-xs sm:grid-cols-2">
                    <div className="rounded-md bg-muted/60 p-2"><span className="text-muted-foreground">{translateUi(uiLanguage, "Integration")}</span><p className="font-medium">{weatherState?.integration.keyConfigured ? translateUi(uiLanguage, "API key configured") : translateUi(uiLanguage, "API key missing")} · {weatherState?.integration.automaticSyncEnabled ? translateUi(uiLanguage, "Automatic sync on") : translateUi(uiLanguage, "Automatic sync off")}</p></div>
                    <div className="rounded-md bg-muted/60 p-2"><span className="text-muted-foreground">{translateUi(uiLanguage, "Latest snapshot")}</span><p className="font-medium">{weatherState?.snapshot ? `${weatherState.snapshot.temperatureC.toFixed(1)}°C · ${weatherState.snapshot.description}` : translateUi(uiLanguage, "No successful snapshot yet")}</p></div>
                    <div className="rounded-md bg-muted/60 p-2"><span className="text-muted-foreground">{translateUi(uiLanguage, "Fetched")}</span><p className="font-medium">{weatherState?.snapshot?.fetchedAt ? new Date(weatherState.snapshot.fetchedAt).toLocaleString() : "—"}</p></div>
                    <div className="rounded-md bg-muted/60 p-2"><span className="text-muted-foreground">{translateUi(uiLanguage, "Last sync result")}</span><p className={cn("font-medium", weatherState?.sync?.lastErrorCode && "text-destructive")}>{weatherState?.sync?.lastErrorCode || (weatherState?.sync ? translateUi(uiLanguage, "Successful") : translateUi(uiLanguage, "Not attempted"))}</p></div>
                  </div>}
            </div>
            <div className="flex items-center justify-between">
              <Label>{t("common.active")}</Label>
              <Switch checked={form?.isActive ?? true} onCheckedChange={v => setForm(f => ({ ...f, isActive: v }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>{t("common.cancel")}</Button>
            <Button onClick={() => save.mutate(form!)} disabled={save.isPending || !form?.name || !form?.countryId}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {save.isPending ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={delId !== null} onOpenChange={o => !o && setDelId(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.deleteCity")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmDeleteCity")}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelId(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={() => del.mutate(delId!)} disabled={del.isPending}>{t("common.delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkDelOpen} onOpenChange={o => !o && setBulkDelOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.bulkDelete")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmBulkDeleteCities", { n: selected.size })}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDelOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={handleBulkDelete} disabled={bulkDeleting}>
              {bulkDeleting ? t("catalogPage.deleting") : t("catalogPage.deleteNCities", { n: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BulkImportModal open={bulkOpen} onClose={() => setBulkOpen(false)} title={t("adminCatalog.tabCities")} templateRows={templateRows} notesRows={catalogSourceNotes(SOURCE_FIELDS.city)} onImport={handleBulkImport} />
      <BulkImportModal
        open={coordinateBulkOpen}
        onClose={() => setCoordinateBulkOpen(false)}
        title={t("catalogPage.cityCoordinates")}
        templateRows={coordinateTemplateRows}
        onImport={handleCoordinateBulkImport}
      />
    </div>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════
   UNIVERSITIES TAB
══════════════════════════════════════════════════════════ */
function invalidateUniversityCatalog(queryClient: ReturnType<typeof useQueryClient>) {
  for (const key of ["universities", "course-finder", "course-finder-filters"]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

function UniversitiesTab() {
  const { confirmAction } = useAppDialogs();
  const { lang: uiLanguage } = useUiLanguage();
  const { label, presence } = useCatalogFilterLanguage();
  const { t } = useI18n();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const { season } = useSeason();
  const [onboardingId, setOnboardingId] = useState<number | null>(null);
  const isSuperAdmin = user?.role === "super_admin";
  const canChangeUniversityStatus = ["super_admin", "admin", "manager"].includes(user?.role ?? "");
  const [universityStatusBusy, setUniversityStatusBusy] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(() => catalogEntry("universities").q);
  const dSearch = useDebounce(search);
  const [form, setForm] = useState<Partial<University> | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [delId, setDelId] = useState<number | null>(null);
  const [selCountryId, setSelCountryId] = useState<number | null>(null);
  const [sort, setSort] = useState<SortState>({ col: "name", dir: "asc" });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkDelOpen, setBulkDelOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const [reminderPreview, setReminderPreview] = useState<any | null>(null);
  const [reminderPreviewLoading, setReminderPreviewLoading] = useState(false);
  const [advanced, setAdvanced] = useState<CatalogFilterValues>({});

  // Column filters
  const [fName, setFName] = useState("");
  const [fCountry, setFCountry] = useState("");
  const [fCity, setFCity] = useState("");
  const [fType, setFType] = useState("");
  const [fQs, setFQs] = useState("");
  const [fStatus, setFStatus] = useState("");
  const dfName = useDebounce(fName);
  const dfCity = useDebounce(fCity);
  const dfQs = useDebounce(fQs);

  const { data: catOptsResp } = useQuery({ queryKey: ["catalog-options"], queryFn: () => api("/api/catalog-options") });
  const uniTypeOpts: string[] = ((catOptsResp as any)?.grouped?.university_type || []).filter((o: any) => o.isActive).map((o: any) => o.value);

  const listParams = appendCatalogFilters(new URLSearchParams(), advanced);
  if (!listParams.has("duplicates")) listParams.set("duplicates", catalogEntry("universities").sourceId ? "all" : "primary");
  if (dSearch) listParams.set("search", dSearch);
  if (dfName) listParams.set("name", dfName);
  if (fCountry) listParams.set("country", fCountry);
  if (dfCity) listParams.set("city", dfCity);
  if (fType) listParams.set("type", fType);
  if (dfQs) listParams.set("qs", dfQs);
  if (fStatus) listParams.set("status", fStatus);
  const { data } = useQuery({
    queryKey: ["universities", listParams.toString(), page],
    queryFn: () => api(`/api/universities?${listParams}&page=${page}&limit=30&summary=1`),
    placeholderData: undefined,
  });
  const universities: University[] = data?.data ?? [];
  const totalPages = data?.meta?.totalPages ?? 1;

  const sorted = useMemo(() => {
    return [...universities].sort((a, b) => {
      if (sort.col === "country") {
        const cmp = (a.country ?? "").localeCompare(b.country ?? "", "tr", { sensitivity: "base" });
        return sort.dir === "asc" ? cmp : -cmp;
      }
      if (sort.col === "city") {
        const cmp = (a.city ?? "").localeCompare(b.city ?? "", "tr", { sensitivity: "base" });
        return sort.dir === "asc" ? cmp : -cmp;
      }
      if (sort.col === "type") return sortCompare(a, b, "universityType" as keyof University, sort.dir);
      if (sort.col === "qs") return sortCompare(a, b, "qsRanking" as keyof University, sort.dir);
      if (sort.col === "status") return sortCompare(a, b, "status" as keyof University, sort.dir);
      return sortCompare(a, b, "name" as keyof University, sort.dir);
    });
  }, [universities, sort]);

  function handleSort(col: string) {
    setSort(s => s.col === col ? { col, dir: s.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" });
  }

  const allSelected = sorted.length > 0 && sorted.every(u => selected.has(u.id));
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(sorted.map(u => u.id)));
  }
  function toggleOne(id: number) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  async function changeUniversityStatus(isActive: boolean) {
    const ids = [...selected];
    if (!ids.length || universityStatusBusy || !canChangeUniversityStatus) return;
    if (!(await confirmAction(t(isActive ? "universityStatus.activateConfirm" : "universityStatus.deactivateConfirm", { count: ids.length })))) return;
    setUniversityStatusBusy(true);
    try {
      const result = await api("/api/universities/bulk-status", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, isActive }) });
      setSelected(new Set());
      await Promise.all(["universities", "programs", "course-finder", "course-finder-filters", "university-options"].map(key => qc.invalidateQueries({ queryKey: [key] })));
      toast({ title: t("common.success"), description: `${result.updated} · ${isActive ? t("common.active") : t("common.inactive")}` });
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally { setUniversityStatusBusy(false); }
  }

  async function handleBulkDelete() {
    setBulkDeleting(true);
    const count = selected.size;
    const failures = await bulkDelete([...selected], id => `/api/universities/${id}`);
    setSelected(new Set());
    setBulkDelOpen(false);
    setBulkDeleting(false);
    qc.invalidateQueries({ queryKey: ["universities"] });
    if (failures > 0) toast({ title: t("catalogPage.bulkDeleteFailed"), description: t("catalogPage.bulkDeleteFailedDesc", { failed: failures, total: count }), variant: "destructive" });
  }

  const total = data?.meta?.total ?? 0;
  const allMatchingSelected = total > 0 && selected.size >= total;
  const selectionScope = useRef("");
  selectionScope.current = JSON.stringify([page, search, fName, fCountry, fCity, fType, fQs, fStatus, advanced]);
  async function selectAllMatching() {
    const scope = selectionScope.current;
    setSelectingAll(true);
    try {
      const ids = await fetchAllIds(`/api/universities?${listParams}&summary=1`);
      if (scope === selectionScope.current) setSelected(new Set(ids));
    } catch {} finally { setSelectingAll(false); }
  }
  async function runExport(onlySelected: boolean) {
    try {
      let list = await fetchAllRows<University>(`/api/universities?${listParams}`);
      if (onlySelected) list = list.filter(u => selected.has(u.id));
      const rows = list.map((u: University) => ({
        Name: u.name, Country: u.country, City: u.city ?? "", Website: u.website ?? "",
        Type: u.universityType ?? "", "Tax Type": u.taxType ?? "", "Tax %": u.taxPercent ?? "",
        Status: u.status, Active: u.isActive ? "Yes" : "No",
        "QS Ranking": u.qsRanking ?? "", "Times Ranking": u.timesRanking ?? "",
        "Shanghai Ranking": u.shanghaiRanking ?? "", "CWTS Leiden Ranking": u.cwtsLeidenRanking ?? "",
        Address: u.address ?? "", "Logo URL": u.logoUrl ?? "",
        "Online Payment URL": u.onlinePaymentUrl ?? "", "CRICOS Link": u.cricosLink ?? "",
        "Documents Link": u.documentsLink ?? "", "Current Fee List Link": u.currentFeeListLink ?? "",
        "Initial Deposit Options": u.initialDepositOptions ?? "", "Admission Process": u.admissionProcess ?? "",
        "Contact Person": u.contactPersonName ?? "", "Contact Phone": u.contactPersonPhone ?? "",
        "Contact Email": u.contactPersonEmail ?? "", Description: u.description ?? "",
        "Source Metadata JSON": JSON.stringify(u.sourceMetadata ?? {}),
        ...catalogSourceColumns(u.sourceMetadata, SOURCE_FIELDS.university),
      }));
      await exportToExcel(rows, "Universities", `universities-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch {}
  }

  const { data: allCountriesResp } = useQuery({
    queryKey: ["all-countries-uni"],
    queryFn: () => api("/api/countries?limit=500"),
  });
  const allCountries: Country[] = allCountriesResp?.data ?? [];

  const { data: uniCountriesResp } = useQuery({
    queryKey: ["uni-countries-distinct"],
    queryFn: () => api("/api/universities/countries"),
  });
  const uniCountries: string[] = Array.isArray(uniCountriesResp) ? uniCountriesResp : [];

  const { data: uniCitiesResp } = useQuery({
    queryKey: ["uni-cities-distinct"],
    queryFn: () => api("/api/universities/cities"),
  });
  const uniCities: string[] = Array.isArray(uniCitiesResp) ? uniCitiesResp : [];

  const formCitiesQuery = useQuery({
    queryKey: ["form-cities-uni", selCountryId],
    queryFn: () => fetchAllRows<City>(`/api/cities?countryId=${selCountryId}`, 1000),
    enabled: form !== null && selCountryId != null,
  });
  const formCountryCode = allCountries.find(country => country.id === selCountryId)?.code;
  const formCityOptions = useMemo(() => {
    const options = [
      { value: "__none__", label: t("catalogPage.noCity") },
      ...(formCitiesQuery.data ?? []).map(city => ({ value: city.name, label: city.name })),
    ];
    if (form?.city && !options.some(option => option.value === form.city)) {
      options.push({ value: form.city, label: form.city });
    }
    return options;
  }, [form?.city, formCitiesQuery.data, t]);

  useEffect(() => {
    if (!form?.country || selCountryId != null || allCountries.length === 0) return;
    const country = findCatalogCountry(allCountries, form.country);
    if (country) setSelCountryId(country.id);
  }, [allCountries, form?.country, selCountryId]);

  const save = useMutation({
    mutationFn: async (f: Partial<University>) => {
      const { applicationPeriods = [], applicationPeriodsRevision, universityType, ...universityPayload } = f;
      // A legacy value without a catalogue match reads as blank. Preserve the
      // stored value when staff edit the rest of the university record.
      const payload = JSON.stringify({ ...universityPayload, universityType: universityType ?? undefined });
      const university = f.id
        ? await api(`/api/universities/${f.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: payload })
        : await api("/api/universities", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
      await api(`/api/universities/${university.id}/application-periods`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ periods: applicationPeriods, revision: applicationPeriodsRevision }),
      });
      return university;
    },
    onSuccess: () => {
      invalidateUniversityCatalog(qc);
      setForm(null);
      toast({ title: t("common.saved"), description: t("catalogPage.universitySaved") });
    },
    onError: (error: unknown) => toast({
      title: t("catalogPage.saveFailed"),
      description: error instanceof CatalogRequestError && error.code === "INVALID_UNIVERSITY_TYPE"
        ? t("catalogPage.selectType")
        : error instanceof Error ? error.message : String(error),
      variant: "destructive",
    }),
  });

  const del = useMutation({
    mutationFn: (id: number) => apiDelete(`/api/universities/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["universities"] }); setDelId(null); },
  });

  const handleBulkImport = async (
    rows: Record<string, string>[],
    onProgress: (progress: BulkImportProgress) => void,
  ) => {
    const res = await importRowsInChunks("/api/universities/bulk", rows, onProgress).catch(error => {
      if (error instanceof CatalogRequestError && error.code === "INVALID_UNIVERSITY_TYPE") throw new Error(t("catalogPage.selectType"));
      throw error;
    });
    invalidateUniversityCatalog(qc);
    return res;
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Reset immediately so choosing the same file again still fires change.
    e.target.value = "";
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      toast({ title: t("catalogPage.saveFailed"), description: translateUi(uiLanguage, "Logo must be a PNG, JPG or WebP image."), variant: "destructive" });
      return;
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) {
      toast({ title: t("catalogPage.saveFailed"), description: translateUi(uiLanguage, "Logo must be smaller than 5 MB."), variant: "destructive" });
      return;
    }
    setLogoUploading(true);
    try {
      const upload = await api("/api/storage/uploads/request-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          size: file.size,
          contentType: file.type,
          prefix: "branding/university-logo",
        }),
      }) as { uploadURL?: string; objectPath?: string };
      if (!upload.uploadURL || !upload.objectPath) throw new Error("Upload URL could not be created");
      const result = await uploadAndFinalizeObject(upload.uploadURL, upload.objectPath, {
        body: file,
        headers: { "Content-Type": file.type },
      });
      if (!result.ok) throw new Error("Logo upload failed");
      const relativePath = upload.objectPath.replace(/^\/objects\//, "");
      if (relativePath === upload.objectPath || !relativePath.startsWith("branding/university-logo/")) {
        throw new Error("Unexpected uploaded logo path");
      }
      setForm(f => ({ ...f, logoUrl: `/api/storage/objects/${relativePath}` }));
    } catch (error: any) {
      toast({
        title: t("catalogPage.saveFailed"),
        description: String(error?.message || error),
        variant: "destructive",
      });
    } finally {
      setLogoUploading(false);
    }
  };

  const setF = (updates: Partial<University>) => setForm(f => ({ ...f, ...updates } as Partial<University>));

  const setApplicationPeriod = (index: number, patch: Partial<ApplicationPeriod>) => setForm(current => ({
    ...current,
    applicationPeriods: (current?.applicationPeriods ?? []).map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row),
  }));

  const openReminderPreview = async (period: ApplicationPeriod, daysBefore: number) => {
    if (!form?.id || !period.id) return;
    setReminderPreviewLoading(true);
    try {
      setReminderPreview(await api(`/api/universities/${form.id}/application-periods/${period.id}/reminder-preview?daysBefore=${daysBefore}`));
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" });
    } finally { setReminderPreviewLoading(false); }
  };

  const openEditUniversity = async (id: number) => {
    try {
      const [university, periods] = await Promise.all([
        api(`/api/universities/${id}`),
        api(`/api/universities/${id}/application-periods`),
      ]);
      setForm({ ...university, applicationPeriods: periods.data ?? [], applicationPeriodsRevision: periods.revision });
      setSelCountryId(findCatalogCountry(allCountries, university.country)?.id ?? null);
    } catch (error: any) {
      toast({
        title: t("common.error"),
        description: String(error?.message || error),
        variant: "destructive",
      });
    }
  };
  useOpenCatalogEntry("universities", universities, university => { void openEditUniversity(university.id); });

  const templateRows = [
    { name: "Istanbul University", country: "Turkey", city: "Istanbul", website: "https://www.istanbul.edu.tr", description: "Leading state university", ranking: 351, universityType: "Public", taxType: "KDV", taxPercent: 18, qsRanking: 501, timesRanking: 601, shanghaiRanking: 401, cwtsLeidenRanking: 0, address: "Beyazıt, 34452 Fatih/İstanbul", logoUrl: "", onlinePaymentUrl: "", cricosLink: "", documentsLink: "", currentFeeListLink: "", initialDepositOptions: "Bank Transfer", admissionProcess: "Online application via portal", contactPersonName: "Ahmet Yılmaz", contactPersonPhone: "+90 212 440 0000", contactPersonEmail: "intl@istanbul.edu.tr", status: "open", isActive: "Yes", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.university) },
    { name: "Middle East Technical University", country: "Turkey", city: "Ankara", website: "https://www.metu.edu.tr", description: "Top technical university", ranking: 601, universityType: "Public", taxType: "KDV", taxPercent: 18, qsRanking: 336, timesRanking: 401, shanghaiRanking: 501, cwtsLeidenRanking: 0, address: "Üniversiteler Mah. Dumlupınar Blv. No:1, 06800 Çankaya/Ankara", logoUrl: "", onlinePaymentUrl: "", cricosLink: "", documentsLink: "", currentFeeListLink: "", initialDepositOptions: "Credit Card, Bank Transfer", admissionProcess: "Apply through international office", contactPersonName: "Elif Demir", contactPersonPhone: "+90 312 210 2000", contactPersonEmail: "intl@metu.edu.tr", status: "open", isActive: "Yes" },
    { name: "King's College London", country: "United Kingdom", city: "London", website: "https://www.kcl.ac.uk", description: "Russell Group university", ranking: 35, universityType: "Private", taxType: "VAT", taxPercent: 20, qsRanking: 40, timesRanking: 35, shanghaiRanking: 47, cwtsLeidenRanking: 55, address: "Strand, London WC2R 2LS, UK", logoUrl: "", onlinePaymentUrl: "https://pay.kcl.ac.uk", cricosLink: "", documentsLink: "https://docs.kcl.ac.uk", currentFeeListLink: "https://www.kcl.ac.uk/study/fees", initialDepositOptions: "Credit Card, Bank Transfer", admissionProcess: "UCAS application required", contactPersonName: "James Smith", contactPersonPhone: "+44 20 7836 5454", contactPersonEmail: "admissions@kcl.ac.uk", status: "open", isActive: "Yes" },
  ];

  if (onboardingId != null) return <UniversityOnboarding key={onboardingId} universityId={onboardingId} year={String(season)} preferPending onBack={() => setOnboardingId(null)} />;

  return (
    <>
    <div className="space-y-4">
      <div className={CATALOG_TOOLBAR}>
        <div className={CATALOG_SEARCH}>
          <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input placeholder={t("catalogPage.searchUniversities")} className="ps-8" value={search} onChange={e => { setSearch(e.target.value); setPage(1); setSelected(new Set()); }} />
        </div>
        {canChangeUniversityStatus && selected.size > 0 && <>
          <Button variant="outline" size="sm" disabled={universityStatusBusy || selected.size > 5000} onClick={() => void changeUniversityStatus(true)} data-testid="university-bulk-activate"><Check className="h-4 w-4 me-2" />{t("common.active")} ({selected.size})</Button>
          <Button variant="outline" size="sm" disabled={universityStatusBusy || selected.size > 5000} onClick={() => void changeUniversityStatus(false)} data-testid="university-bulk-deactivate"><X className="h-4 w-4 me-2" />{t("common.inactive")} ({selected.size})</Button>
        </>}
        <BulkSelectionBar count={selected.size}>
          <Button variant="destructive" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => setBulkDelOpen(true)}>
            <Trash2 className="h-4 w-4 mr-2" />{t("catalogPage.deleteSelected", { n: selected.size })}
          </Button>
          <Button variant="outline" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => runExport(true)}>
            <Download className="h-4 w-4 mr-2" />{t("catalogPage.exportSelected", { n: selected.size })}
          </Button>
        </BulkSelectionBar>
        <Button variant="outline" onClick={() => setBulkOpen(true)}><Upload className="h-4 w-4 mr-2" />{t("catalogPage.importExcel")}</Button>
        <Button variant="outline" onClick={() => runExport(false)}><Download className="h-4 w-4 mr-2" />{t("catalogPage.exportExcel")}</Button>
        <Button onClick={() => { setForm({ isActive: true, status: "open", applicationPeriods: [] }); setSelCountryId(null); }}><Plus className="h-4 w-4 mr-2" />{t("catalogPage.addUniversity")}</Button>
      </div>

      <CatalogFilterPanel values={advanced} onApply={next => { setAdvanced(next); setPage(1); setSelected(new Set()); }} fields={[
        { key: "duplicates", label: label("Duplicate records", "Mükerrer kayıtlar"), emptyLabel: label("Main catalogue", "Ana katalog"), options: [
          { value: "review", label: label("Review duplicate groups", "Mükerrer grupları incele") },
          { value: "all", label: label("Include every record", "Tüm kayıtları göster") },
        ] },
        { key: "activity", label: label("Record status", "Kayıt durumu"), options: [
          { value: "active", label: t("common.active") }, { value: "inactive", label: t("common.inactive") },
        ] },
        { key: "logo", label: label("Logo", "Logo"), options: presence },
        { key: "website", label: label("Website", "Web sitesi"), options: presence },
      ]} />
      <TableScrollArea label={t("adminCatalog.tabUniversities")} className="rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="px-4 py-2 w-8">
                <RowSelectionCheckbox aria-label={t("common.selectAll")} checked={pageSelectionState(sorted.map(row => row.id), id => selected.has(id))} disabled={!sorted.length || selectingAll} onCheckedChange={toggleAll} />
              </th>
              <ColumnHeader asTh label={t("catalogPage.university")}
                sort={{ sortKey: "name", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "text", value: fName, onChange: v => { setFName(v); setPage(1); setSelected(new Set()); }, placeholder: t("catalogPage.filterByName"), label: t("catalogPage.university") }} />
              <ColumnHeader asTh label={t("catalogPage.country")}
                sort={{ sortKey: "country", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "searchable-select", value: fCountry || "all", onChange: v => { setFCountry(v === "all" ? "" : v); setPage(1); setSelected(new Set()); },
                  options: uniCountries.map(c => ({ value: c, label: c })), allLabel: t("catalogPage.allCountries"), allValue: "all", label: t("catalogPage.country"), placeholder: t("catalogPage.filterByName") }} />
              <ColumnHeader asTh label={t("catalogPage.city")}
                sort={{ sortKey: "city", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "searchable-select", value: fCity || "all", onChange: v => { setFCity(v === "all" ? "" : v); setPage(1); setSelected(new Set()); },
                  options: uniCities.map(c => ({ value: c, label: c })), allLabel: t("catalogPage.allCities"), allValue: "all", label: t("catalogPage.city"), placeholder: t("catalogPage.filterByCity") }} />
              <ColumnHeader asTh label={t("catalogPage.type")}
                sort={{ sortKey: "type", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "select", value: fType || "all", onChange: v => { setFType(v === "all" ? "" : v); setPage(1); setSelected(new Set()); },
                   options: uniTypeOpts.map(ut => ({ value: ut, label: ut })), allLabel: t("catalogPage.allTypes"), label: t("catalogPage.type") }} />
              <ColumnHeader asTh label={t("catalogPage.qs")}
                sort={{ sortKey: "qs", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "text", value: fQs, onChange: v => { setFQs(v.replace(/[^\d]/g, "")); setPage(1); setSelected(new Set()); }, placeholder: t("catalogPage.exactQsRank"), label: t("catalogPage.qsRanking") }} />
              <ColumnHeader asTh label={t("common.status")}
                sort={{ sortKey: "status", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "select", value: fStatus || "all", onChange: v => { setFStatus(v === "all" ? "" : v); setPage(1); setSelected(new Set()); },
                  options: [{ value: "open", label: t("catalogPage.open") }, { value: "closed", label: t("catalogPage.closed") }], allLabel: t("common.all"), label: t("common.status") }} />
              <th scope="col" className="px-4 py-2 text-end text-xs font-medium text-muted-foreground">{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {sorted.length === 0 && (
              <tr><td colSpan={8} className="text-center py-8 text-muted-foreground">{t("catalogPage.noUniversitiesFound")}</td></tr>
            )}
            {sorted.map(u => (
              <tr key={u.id} className={`hover:bg-muted/20 transition-colors ${selected.has(u.id) ? "bg-primary/5" : ""}`}>
                <td className="px-4 py-2.5">
                  <RowSelectionCheckbox aria-label={t("agentStudents.selectRow") + " " + u.name} checked={selected.has(u.id)} onCheckedChange={() => toggleOne(u.id)} />
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    {u.logoUrl
                      ? <img src={u.logoUrl} alt={u.name} loading="lazy" decoding="async" className="w-7 h-7 rounded object-contain border bg-white" />
                      : <div className="w-7 h-7 rounded border bg-muted flex items-center justify-center"><Building2 className="h-3.5 w-3.5 text-muted-foreground" /></div>
                    }
                    <div>
                      <div className="font-medium">{u.name}</div>
                      {u.website && <a href={u.website} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline">{u.website}</a>}
                    </div>
                  </div>
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">{u.country ?? "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground">{u.city ?? "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground text-xs">{u.universityType ?? "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground">{u.qsRanking ?? "—"}</td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-col gap-0.5">
                    <Badge variant={u.status === "open" ? "default" : "secondary"} className="text-xs w-fit">
                      {u.status === "open" ? t("catalogPage.open") : t("catalogPage.closed")}
                    </Badge>
                    {!u.isActive && <Badge variant="outline" className="text-xs w-fit text-muted-foreground">{t("common.inactive")}</Badge>}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-end">
                  <TableRowActions recordLabel={u.name}>
                    <DropdownMenuItem onSelect={() => setOnboardingId(u.id)}><FileText /> {t("universityOnboarding.title")}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openEditUniversity(u.id)}><Pencil /> {t("common.edit")}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDelId(u.id)}><Trash2 /> {t("common.delete")}</DropdownMenuItem>
                  </TableRowActions>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScrollArea>
      {allSelected && total > sorted.length && (
        <SelectAllBanner
          selectedCount={selected.size}
          total={total}
          allMatchingSelected={allMatchingSelected}
          selecting={selectingAll}
          onSelectAllMatching={selectAllMatching}
          onClear={() => setSelected(new Set())}
        />
      )}
      <Pagination page={page} totalPages={totalPages} onPage={p => { setPage(p); setSelected(new Set()); }} />

      <Dialog open={form !== null} onOpenChange={o => !o && setForm(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? t("catalogPage.editUniversity") : t("catalogPage.newUniversity")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-5">

            {/* ── Logo ──────────────────────────────── */}
            <div className="flex items-center gap-4">
              <div className="w-20 h-20 rounded-lg border-2 border-dashed bg-muted flex items-center justify-center overflow-hidden shrink-0">
                {form?.logoUrl
                  ? <img src={form.logoUrl} alt="logo" className="w-full h-full object-contain" />
                  : <ImageIcon className="h-8 w-8 text-muted-foreground" />
                }
              </div>
              <div className="flex-1">
                <Label className="text-sm font-medium">{t("catalogPage.universityLogo")}</Label>
                <p className="text-xs text-muted-foreground mt-0.5 mb-2">{t("catalogPage.uploadLogoHint")}</p>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={logoUploading} onClick={() => logoInputRef.current?.click()}>
                    {logoUploading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Upload className="h-3.5 w-3.5 mr-1.5" />}{t("catalogPage.chooseFile")}
                  </Button>
                  {form?.logoUrl && (
                    <Button type="button" variant="ghost" size="sm" className="text-destructive" disabled={logoUploading} onClick={() => setF({ logoUrl: null })}>
                      {t("catalogPage.remove")}
                    </Button>
                  )}
                </div>
                <input ref={logoInputRef} type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
                <div className="mt-2">
                  <Input placeholder={t("catalogPage.pasteLogoUrl")} className="text-xs h-8"
                    value={form?.logoUrl?.startsWith("data:") ? "" : form?.logoUrl ?? ""}
                    onChange={e => setF({ logoUrl: e.target.value || null })}
                  />
                </div>
              </div>
            </div>

            {/* ── Basic Information ───────────────────── */}
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">{t("catalogPage.basicInformation")}</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <Label>{t("catalogPage.universityNameReq")}</Label>
                  <Input className="mt-1" value={form?.name ?? ""} onChange={e => setF({ name: e.target.value })} />
                </div>
                <div>
                  <Label>{t("catalogPage.countryReq")}</Label>
                  <SearchableSelect
                    className="mt-1"
                    value={form?.country ?? ""}
                    onValueChange={v => {
                      const found = findCatalogCountry(allCountries, v);
                      setF({ country: v, city: null });
                      setSelCountryId(found?.id ?? null);
                    }}
                    placeholder={t("catalogPage.selectCountry")}
                    options={allCountries.map(c => ({
                      value: c.name,
                      label: c.name,
                      icon: c.code ? <CountryFlag code={c.code} size="sm" /> : undefined,
                    }))}
                  />
                </div>
                <div>
                  <Label>{t("catalogPage.city")}</Label>
                  <SearchableSelect
                    className="mt-1"
                    value={form?.city ?? ""}
                    onValueChange={v => setF({ city: v === "__none__" ? null : (v || null) })}
                    disabled={!selCountryId || formCitiesQuery.isLoading || (formCitiesQuery.isError && !formCitiesQuery.data)}
                    placeholder={selCountryId
                      ? t(formCitiesQuery.isLoading ? "common.loading" : "catalogPage.selectCity")
                      : t("catalogPage.selectCountryFirst")}
                    searchPlaceholder={t("common.searchPlaceholder")}
                    emptyMessage={t("common.noResults")}
                    options={formCityOptions}
                    filterOptions={(options, search) => filterUniversityCityOptions(options, search, formCountryCode)}
                  />
                  {selCountryId && formCitiesQuery.isError && (
                    <Button type="button" variant="link" className="h-auto px-0" onClick={() => void formCitiesQuery.refetch()}>
                      {t("common.retry")}
                    </Button>
                  )}
                </div>
                <div>
                  <Label htmlFor="catalog-university-type">{t("catalogPage.universityType")}</Label>
                  <Select value={form?.universityType ?? ""} onValueChange={value => setF({ universityType: value })}>
                    <SelectTrigger id="catalog-university-type" className="mt-1"><SelectValue placeholder={t("catalogPage.selectType")} /></SelectTrigger>
                    <SelectContent>
                      {uniTypeOpts.map(type => <SelectItem key={type} value={type}>{type}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>{t("catalogPage.applicationStatus")}</Label>
                  <Select value={form?.status ?? "open"} onValueChange={v => setF({ status: v })}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="open">{t("catalogPage.open")}</SelectItem>
                      <SelectItem value="closed">{t("catalogPage.closed")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="col-span-2">
                  <Label>{t("catalogPage.address")}</Label>
                  <Input className="mt-1" placeholder={t("catalogPage.fullAddress")} value={form?.address ?? ""} onChange={e => setF({ address: e.target.value })} />
                </div>
                <div className="col-span-2">
                  <Label>{t("common.description")}</Label>
                  <Textarea className="mt-1" rows={2} value={form?.description ?? ""} onChange={e => setF({ description: e.target.value })} />
                </div>
                <div className="col-span-2 flex items-center justify-between">
                  <Label>{t("catalogPage.activeInSystem")}</Label>
                  <Switch checked={form?.isActive ?? true} onCheckedChange={v => setF({ isActive: v })} />
                </div>
              </div>
            </div>

            {/* ── Tax ───────────────────────────────── */}
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">{t("catalogPage.taxInformation")}</p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>{t("catalogPage.taxType")}</Label>
                  <Input className="mt-1" placeholder={t("catalogPage.taxTypePlaceholder")} value={form?.taxType ?? ""} onChange={e => setF({ taxType: e.target.value })} />
                </div>
                <div>
                  <Label>{t("catalogPage.taxRate")}</Label>
                  <Input className="mt-1" type="number" step="0.01" placeholder="18" value={form?.taxPercent ?? ""} onChange={e => setF({ taxPercent: e.target.value ? Number(e.target.value) : undefined })} />
                </div>
              </div>
            </div>

            {/* ── Rankings ──────────────────────────── */}
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">{t("catalogPage.worldRankings")}</p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>{t("catalogPage.qsWorldRanking")}</Label>
                  <Input className="mt-1" type="number" placeholder="—" value={form?.qsRanking ?? ""} onChange={e => setF({ qsRanking: e.target.value ? Number(e.target.value) : undefined })} />
                </div>
                <div>
                  <Label>{t("catalogPage.timesHigherEducation")}</Label>
                  <Input className="mt-1" type="number" placeholder="—" value={form?.timesRanking ?? ""} onChange={e => setF({ timesRanking: e.target.value ? Number(e.target.value) : undefined })} />
                </div>
                <div>
                  <Label>{t("catalogPage.shanghaiArwu")}</Label>
                  <Input className="mt-1" type="number" placeholder="—" value={form?.shanghaiRanking ?? ""} onChange={e => setF({ shanghaiRanking: e.target.value ? Number(e.target.value) : undefined })} />
                </div>
                <div>
                  <Label>{t("catalogPage.cwtsLeiden")}</Label>
                  <Input className="mt-1" type="number" placeholder="—" value={form?.cwtsLeidenRanking ?? ""} onChange={e => setF({ cwtsLeidenRanking: e.target.value ? Number(e.target.value) : undefined })} />
                </div>
              </div>
            </div>

            {/* ── Links ─────────────────────────────── */}
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">{t("catalogPage.linksDocuments")}</p>
              <div className="grid grid-cols-1 gap-3">
                <div>
                  <Label>{t("catalogPage.website")}</Label>
                  <div className="flex gap-2 mt-1">
                    <Input placeholder="https://university.edu" value={form?.website ?? ""} onChange={e => setF({ website: e.target.value })} />
                    {form?.website && <a href={form.website} target="_blank" rel="noopener noreferrer"><Button type="button" variant="ghost" size="icon"><ExternalLink className="h-4 w-4" /></Button></a>}
                  </div>
                </div>
                <div>
                  <Label>{t("catalogPage.onlinePaymentLink")}</Label>
                  <Input className="mt-1" placeholder="https://…" value={form?.onlinePaymentUrl ?? ""} onChange={e => setF({ onlinePaymentUrl: e.target.value })} />
                </div>
                <div>
                  <Label>{t("catalogPage.cricosLink")}</Label>
                  <Input className="mt-1" placeholder="https://cricos.education.gov.au/…" value={form?.cricosLink ?? ""} onChange={e => setF({ cricosLink: e.target.value })} />
                </div>
                <div>
                  <Label>{t("catalogPage.documentsLink")}</Label>
                  <Input className="mt-1" placeholder="https://…" value={form?.documentsLink ?? ""} onChange={e => setF({ documentsLink: e.target.value })} />
                </div>
                <div>
                  <Label>{t("catalogPage.currentFeeList")}</Label>
                  <Input className="mt-1" placeholder="https://…" value={form?.currentFeeListLink ?? ""} onChange={e => setF({ currentFeeListLink: e.target.value })} />
                </div>
              </div>
            </div>

            {/* ── Admission Process ─────────────────── */}
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">{t("catalogPage.admissionProcess")}</p>
              <div className="space-y-3">
                <div>
                  <Label>{t("catalogPage.initialDepositOptions")}</Label>
                  <Textarea className="mt-1" rows={2} placeholder={t("catalogPage.depositOptionsPlaceholder")} value={form?.initialDepositOptions ?? ""} onChange={e => setF({ initialDepositOptions: e.target.value })} />
                </div>
                <div>
                  <Label>{t("catalogPage.admissionProcessDesc")}</Label>
                  <Textarea className="mt-1" rows={3} placeholder={t("catalogPage.admissionProcessPlaceholder")} value={form?.admissionProcess ?? ""} onChange={e => setF({ admissionProcess: e.target.value })} />
                </div>
              </div>
            </div>

            {form?.id && <DeadlineReminderSettings universityId={form.id} />}
            {/* Institution calendar: application windows and teaching dates
                are intentionally separate; unknown values stay blank. */}
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-indigo-700 uppercase tracking-wider">{translateUi(uiLanguage, "Başvuru Takvimi")}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{translateUi(uiLanguage, "Doğrulanmış okul dönemleri programlara varsayılan olarak yansır. Bilinmeyen tarihlere tahmin girmeyin; ders başlangıç/bitişi başvuru tarihinden ayrıdır.")}</p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => setF({ applicationPeriods: [
                  ...(form?.applicationPeriods ?? []),
                  { termName: "", academicYear: new Date().getFullYear(), campusName: "", applicationsOpenAt: "", applicationDeadlineAt: "", classesStartOn: "", classesEndOn: "", sourceTimezone: "Europe/Istanbul", sourceUrl: "", verifiedAt: new Date().toISOString().slice(0, 10), isActive: true },
                ] })}><Plus className="h-3.5 w-3.5 mr-1" />{translateUi(uiLanguage, "Dönem ekle")}</Button>
              </div>
              {(form?.applicationPeriods ?? []).length === 0 && <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">{translateUi(uiLanguage, "Henüz doğrulanmış bir dönem eklenmedi.")}</p>}
              {(form?.applicationPeriods ?? []).map((period, index) => <div key={period.id ?? `new-${index}`} className="rounded-lg border bg-background p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">{translateUi(uiLanguage, "Dönem")} {index + 1}{period.id ? ` · #${period.id}` : translateUi(uiLanguage, " · yeni")}</p>
                  <Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => setF({ applicationPeriods: (form?.applicationPeriods ?? []).filter((_, rowIndex) => rowIndex !== index) })}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Dönem adı *")}</Label><Input className="mt-1" value={period.termName} onChange={e => setApplicationPeriod(index, { termName: e.target.value })} placeholder={translateUi(uiLanguage, "Mart dönemi")} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Akademik yıl *")}</Label><Input className="mt-1" type="number" min="2000" max="2200" value={period.academicYear} onChange={e => setApplicationPeriod(index, { academicYear: Number(e.target.value) })} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Kampüs (varsa)")}</Label><Input className="mt-1" value={period.campusName ?? ""} onChange={e => setApplicationPeriod(index, { campusName: e.target.value })} placeholder={translateUi(uiLanguage, "Gdańsk")} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Okul saat dilimi *")}</Label><Input className="mt-1" value={period.sourceTimezone} onChange={e => setApplicationPeriod(index, { sourceTimezone: e.target.value })} placeholder={translateUi(uiLanguage, "Europe/Warsaw")} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Başvurular açılır")}</Label><Input className="mt-1" type="date" value={period.applicationsOpenAt?.slice(0, 10) ?? ""} onChange={e => setApplicationPeriod(index, { applicationsOpenAt: e.target.value })} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Son başvuru")}</Label><Input className="mt-1" type="date" value={period.applicationDeadlineAt?.slice(0, 10) ?? ""} onChange={e => setApplicationPeriod(index, { applicationDeadlineAt: e.target.value })} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Ders başlangıcı (ayrı)")}</Label><Input className="mt-1" type="date" value={period.classesStartOn?.slice(0, 10) ?? ""} onChange={e => setApplicationPeriod(index, { classesStartOn: e.target.value })} /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Ders bitişi (ayrı)")}</Label><Input className="mt-1" type="date" value={period.classesEndOn?.slice(0, 10) ?? ""} onChange={e => setApplicationPeriod(index, { classesEndOn: e.target.value })} /></div>
                  <div className="xl:col-span-3"><Label className="text-xs">{translateUi(uiLanguage, "Kaynak URL *")}</Label><Input className="mt-1" type="url" value={period.sourceUrl} onChange={e => setApplicationPeriod(index, { sourceUrl: e.target.value })} placeholder="https://…" /></div>
                  <div><Label className="text-xs">{translateUi(uiLanguage, "Doğrulama tarihi *")}</Label><Input className="mt-1" type="date" value={period.verifiedAt?.slice(0, 10) ?? ""} onChange={e => setApplicationPeriod(index, { verifiedAt: e.target.value })} /></div>
                </div>
                {period.id && form?.id && <DeadlineReminderPreview universityId={form.id} disabled={reminderPreviewLoading || !period.applicationDeadlineAt || !period.isActive} onPreview={day=>void openReminderPreview(period,day)} />}
              </div>)}
            </div>

            <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-4 space-y-3">
              <div>
                <p className="text-xs font-semibold text-blue-700 uppercase tracking-wider">{translateUi(uiLanguage, "Student matching eligibility")}</p>
                <p className="text-xs text-muted-foreground mt-1">{translateUi(uiLanguage, "These are university-wide defaults. Programs may override them. Rules without current evidence are never treated as a confirmed match.")}</p>
              </div>
              <div>
                <Label>{translateUi(uiLanguage, "Nationality policy")}</Label>
                <Select value={form?.nationalityPolicy ?? "unknown"} onValueChange={v => setF({ nationalityPolicy: v as University["nationalityPolicy"], acceptedNationalityCodes: v === "restricted" ? (form?.acceptedNationalityCodes ?? []) : [] })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="unknown">{translateUi(uiLanguage, "Not verified")}</SelectItem><SelectItem value="open">{translateUi(uiLanguage, "Open to all nationalities")}</SelectItem><SelectItem value="restricted">{translateUi(uiLanguage, "Only selected nationalities")}</SelectItem></SelectContent>
                </Select>
              </div>
              {form?.nationalityPolicy === "restricted" && <div>
                <Label>{translateUi(uiLanguage, "Accepted nationalities")}</Label>
                <div className="mt-2 max-h-40 overflow-y-auto rounded-md border bg-background p-2 grid grid-cols-2 gap-1">
                  {allCountries.filter(country => country.isActive).map(country => {
                    const selected = (form?.acceptedNationalityCodes ?? []).includes(country.code);
                    return <label key={country.code} className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted"><Checkbox checked={selected} onCheckedChange={checked => setF({ acceptedNationalityCodes: checked ? [...new Set([...(form?.acceptedNationalityCodes ?? []), country.code])] : (form?.acceptedNationalityCodes ?? []).filter(value => value !== country.code) })} /><CountryFlag code={country.code} size="sm" /> {country.name}</label>;
                  })}
                </div>
              </div>}
              <div className="grid grid-cols-2 gap-3">
                <div><Label>{translateUi(uiLanguage, "Required previous education")}</Label><Select value={form?.defaultRequiredEducationLevel ?? "none"} onValueChange={v => setF({ defaultRequiredEducationLevel: v === "none" ? null : v })}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">{translateUi(uiLanguage, "Not verified")}</SelectItem><SelectItem value="high_school">{translateUi(uiLanguage, "High school")}</SelectItem><SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem><SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem></SelectContent></Select></div>
                <div className="sm:col-span-2"><Label>{translateUi(uiLanguage, "Minimum grade")}</Label><GradeValueInput value={form?.defaultMinGradeValue} scale={form?.defaultGradeScale} onChange={(defaultMinGradeValue,defaultGradeScale)=>setF({defaultMinGradeValue,defaultGradeScale})}/></div>
                <div className="flex items-center justify-between rounded border px-3 mt-5"><Label>{translateUi(uiLanguage, "Conditional language admission")}</Label><Switch checked={form?.defaultConditionalAdmission ?? false} onCheckedChange={v => setF({ defaultConditionalAdmission: v })} /></div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between"><Label>{translateUi(uiLanguage, "Default accepted language tests")}</Label><Button type="button" size="sm" variant="outline" onClick={() => setF({ defaultLanguageRequirements: [...(form?.defaultLanguageRequirements ?? []), { test: "", overall: NaN }] })}><Plus className="h-3 w-3 mr-1" /> {translateUi(uiLanguage, "Add")}</Button></div>
                {(form?.defaultLanguageRequirements ?? []).map((rule,index)=><div key={index} className="flex items-start gap-2"><div className="min-w-0 flex-1"><ExamPairInput test={rule.test} overall={rule.overall} onChange={next=>setF({defaultLanguageRequirements:(form?.defaultLanguageRequirements??[]).map((item,i)=>i===index?{...item,...next}:item)})}/></div><Button type="button" size="icon" variant="ghost" onClick={()=>setF({defaultLanguageRequirements:(form?.defaultLanguageRequirements??[]).filter((_,i)=>i!==index)})}><Trash2 className="h-4 w-4"/></Button></div>)}
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div><Label>{translateUi(uiLanguage, "Official source URL")}</Label><Input className="mt-1" type="url" placeholder="https://…" value={form?.admissionSourceUrl ?? ""} onChange={e => setF({ admissionSourceUrl: e.target.value || null })} /></div>
                <div><Label>{translateUi(uiLanguage, "Last verified")}</Label><Input className="mt-1" type="date" value={form?.admissionVerifiedAt?.slice(0, 10) ?? ""} onChange={e => setF({ admissionVerifiedAt: e.target.value ? new Date(`${e.target.value}T00:00:00.000Z`).toISOString() : null })} /></div>
                <div><Label>{translateUi(uiLanguage, "Valid until")}</Label><Input className="mt-1" type="date" value={form?.admissionValidUntil?.slice(0, 10) ?? ""} onChange={e => setF({ admissionValidUntil: e.target.value ? new Date(`${e.target.value}T23:59:59.999Z`).toISOString() : null })} /></div>
              </div>
            </div>

            <SourceMetadataEditor value={form?.sourceMetadata} fields={SOURCE_FIELDS.university} onChange={sourceMetadata => setForm(f => ({ ...f, sourceMetadata }))} />

            {/* ── Contact Person (Super Admin only) ─── */}
            {isSuperAdmin && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Lock className="h-4 w-4 text-amber-600" />
                  <p className="text-xs font-semibold text-amber-700 uppercase tracking-wider">{t("catalogPage.contactPersonSuperAdmin")}</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <Label>{t("catalogPage.fullName")}</Label>
                    <Input className="mt-1 bg-white" placeholder={t("catalogPage.fullNamePlaceholder")} value={form?.contactPersonName ?? ""} onChange={e => setF({ contactPersonName: e.target.value })} />
                  </div>
                  <div>
                    <Label>{t("common.phone")}</Label>
                    <Input className="mt-1 bg-white" placeholder="+1 555 000 0000" value={form?.contactPersonPhone ?? ""} onChange={e => setF({ contactPersonPhone: e.target.value })} />
                  </div>
                  <div>
                    <Label>{t("common.email")}</Label>
                    <Input className="mt-1 bg-white" type="email" placeholder={translateUi(uiLanguage, "contact@university.edu")} value={form?.contactPersonEmail ?? ""} onChange={e => setF({ contactPersonEmail: e.target.value })} />
                  </div>
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setForm(null)}>{t("common.cancel")}</Button>
            <Button onClick={() => save.mutate(form!)} disabled={save.isPending || logoUploading || !form?.name || !form?.country}>
              {(save.isPending || logoUploading) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {logoUploading ? t("common.saving") : save.isPending ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reminderPreview !== null} onOpenChange={open => !open && setReminderPreview(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{translateUi(uiLanguage, "Son tarih bildirim önizlemesi ·")} {reminderPreview?.daysBefore} {translateUi(uiLanguage, "gün")}</DialogTitle></DialogHeader>
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <p className="font-medium text-amber-900">{translateUi(uiLanguage, "Sentetik güvenlik testi — gerçek gönderim kapalı")}</p>
            <p className="mt-1 text-xs text-amber-800">{translateUi(uiLanguage, "Tamamlanan başvurular, izni olmayanlar, listeden çıkanlar ve yakın zamanda aynı hatırlatmayı alanlar otomatik dışlanır. Tarih değişirse bekleyen eski niyetler iptal edilir.")}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{translateUi(uiLanguage, "Uygun")}</p><p className="text-2xl font-bold text-emerald-700">{reminderPreview?.summary?.eligible ?? 0}</p></div>
            <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{translateUi(uiLanguage, "Dışlanan")}</p><p className="text-2xl font-bold text-amber-700">{reminderPreview?.summary?.excluded ?? 0}</p></div>
          </div>
          <TableScrollArea label={t("deadlineReminders.title")} className="rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50"><tr><th className="px-3 py-2 text-left">{translateUi(uiLanguage, "Sentetik kayıt")}</th><th className="px-3 py-2 text-left">{translateUi(uiLanguage, "Kanal")}</th><th className="px-3 py-2 text-left">{translateUi(uiLanguage, "Sonuç")}</th><th className="px-3 py-2 text-left">{translateUi(uiLanguage, "Neden")}</th></tr></thead>
              <tbody className="divide-y">{(reminderPreview?.data ?? []).map((row: any) => <tr key={row.reference}><td className="px-3 py-2 font-mono text-xs">{row.reference}</td><td className="px-3 py-2">{row.channel ?? "—"}</td><td className="px-3 py-2"><Badge variant="outline" className={row.eligible ? "border-emerald-300 text-emerald-700" : "border-amber-300 text-amber-700"}>{row.eligible ? translateUi(uiLanguage, "Uygun") : translateUi(uiLanguage, "Dışlandı")}</Badge></td><td className="px-3 py-2 text-xs text-muted-foreground">{row.reason}</td></tr>)}</tbody>
            </table>
          </TableScrollArea>
          {reminderPreview?.timing&&<p className="text-sm"><span>{t('deadlineReminders.scheduledOn')}: </span><bdi dir="ltr">{reminderPreview.timing.scheduledOn} · {reminderPreview.timing.timezone}</bdi></p>}
          <DialogFooter><Button variant="outline" onClick={() => setReminderPreview(null)}>{translateUi(uiLanguage, "Kapat")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={delId !== null} onOpenChange={o => !o && setDelId(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.deleteUniversity")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmDeleteUniversity")}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelId(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={() => del.mutate(delId!)} disabled={del.isPending}>{t("common.delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkDelOpen} onOpenChange={o => !o && setBulkDelOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.bulkDelete")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmBulkDeleteUniversities", { n: selected.size })}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDelOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={handleBulkDelete} disabled={bulkDeleting}>
              {bulkDeleting ? t("catalogPage.deleting") : t("catalogPage.deleteNUniversities", { n: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BulkImportModal open={bulkOpen} onClose={() => setBulkOpen(false)} title={t("adminCatalog.tabUniversities")} templateRows={templateRows.map(row => ({ ...row, ...catalogSourceColumns(undefined, SOURCE_FIELDS.university) }))} notesRows={catalogSourceNotes(SOURCE_FIELDS.university)} onImport={handleBulkImport} />
    </div>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════
   PROGRAMS TAB
══════════════════════════════════════════════════════════ */
function catalogProgramScholarship(program: Pick<Program, "tuitionFee" | "discountedFee"> | null) {
  const { tuitionFee, discountedFee } = program ?? {};
  if (tuitionFee == null || discountedFee == null) return null;
  if (!Number.isFinite(tuitionFee) || !Number.isFinite(discountedFee) || discountedFee < 0 || discountedFee > tuitionFee) return null;
  return Number((tuitionFee - discountedFee).toFixed(2));
}

function hasCatalogPriceChange(program: Partial<Program>, original: Program | null) {
  return !original || program.id !== original.id
    || (program.tuitionFee ?? null) !== (original.tuitionFee ?? null)
    || (program.discountedFee ?? null) !== (original.discountedFee ?? null);
}

function ProgramsTab() {
  const { lang: uiLanguage } = useUiLanguage();
  const { label } = useCatalogFilterLanguage();
  const { lang, t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const { season } = useSeason();
  const resolveProposalDocMeta = useResolveDocMeta();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(() => catalogEntry("programs").q);
  const [filterUni, setFilterUni] = useState("all");
  const dSearch = useDebounce(search);
  const [form, setForm] = useState<Partial<Program> | null>(null);
  const originalProgram = useRef<Program | null>(null);
  const priceChanged = form ? hasCatalogPriceChange(form, originalProgram.current) : false;
  const [bulkOpen, setBulkOpen] = useState(false);
  const [delId, setDelId] = useState<number | null>(null);
  const [sort, setSort] = useState<SortState>({ col: "name", dir: "asc" });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkDelOpen, setBulkDelOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkStatusUpdating, setBulkStatusUpdating] = useState<boolean | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const [delAllOpen, setDelAllOpen] = useState(false);
  const [delAllInProgress, setDelAllInProgress] = useState(false);
  const [translationProgram, setTranslationProgram] = useState<Program | null>(null);
  const [generatingPdf, setGeneratingPdf] = useState<"selected" | "results" | null>(null);
  const [exporting, setExporting] = useState(false);
  const [advanced, setAdvanced] = useState<CatalogFilterValues>({});
  const advancedFiltersRef = useRef<HTMLDetailsElement>(null);

  const { data: unisData } = useQuery({
    queryKey: ["university-options"],
    queryFn: () => api("/api/universities/options"),
  });
  const universities: UniversityOption[] = unisData?.data ?? [];
  const { data: destinations } = useQuery({
    queryKey: ["all-countries-cities"],
    queryFn: () => api("/api/countries?limit=500"),
  });
  const destinationOptions = ((destinations?.data ?? []) as Country[]).map(country => ({
    value: country.name, label: country.name,
  }));
  const uniMap: Record<number, UniversityOption> = Object.fromEntries(universities.map(u => [u.id, u]));
  const { data: programPeriodsResp } = useQuery({
    queryKey: ["university-application-periods", form?.universityId],
    queryFn: () => api(`/api/universities/${form!.universityId}/application-periods`),
    enabled: Boolean(form?.universityId),
  });
  const programPeriods: ApplicationPeriod[] = (programPeriodsResp?.data ?? []).filter((period: ApplicationPeriod) => period.isActive !== false);

  const { data: catOptsResp } = useQuery({ queryKey: ["catalog-options"], queryFn: () => api("/api/catalog-options") });
  const catOpts: Record<string, CatalogOption[]> = (catOptsResp as any)?.grouped || {};
  const activeOpts = (key: string) => (catOpts[key] || []).filter(o => o.isActive).map(o => o.value);

  const [fName, setFName] = useState("");
  const [fDegree, setFDegree] = useState("");
  const [fLanguage, setFLanguage] = useState("");
  const [fField, setFField] = useState("");
  const [fStatus, setFStatus] = useState("all");
  const dfName = useDebounce(fName);

  function programFilterParams(pageValue?: number, limitValue?: number) {
    const params = new URLSearchParams();
    if (pageValue != null) params.set("page", String(pageValue));
    if (limitValue != null) params.set("limit", String(limitValue));
    if (dSearch) params.set("search", dSearch);
    if (filterUni !== "all") params.set("universityId", filterUni);
    if (dfName) params.set("name", dfName);
    if (fDegree) params.set("degree", fDegree);
    if (fLanguage) params.set("language", fLanguage);
    if (fField) params.set("field", fField);
    if (fStatus !== "all") params.set("status", fStatus);
    return appendCatalogFilters(params, advanced);
  }

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["programs", page, dSearch, filterUni, dfName, fDegree, fLanguage, fField, fStatus, advanced],
    queryFn: () => {
      const params = programFilterParams(page, 30);
      return api(`/api/programs?${params.toString()}`);
    },
    placeholderData: undefined,
  });
  const programs: Program[] = data?.data ?? [];
  useOpenCatalogEntry("programs", programs, setForm);
  const totalPages = data?.meta?.totalPages ?? 1;

  const translationDetails = useQuery<{ sourceLocale: string; targetLocales: string[]; data: ProgramTranslationRow[] }>({
    queryKey: ["program-translations", translationProgram?.id],
    queryFn: () => api(`/api/programs/${translationProgram!.id}/translations`),
    enabled: translationProgram !== null,
  });

  const retryTranslations = useMutation({
    mutationFn: (programId: number) => api(`/api/programs/${programId}/translations/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["programs"] }),
        qc.invalidateQueries({ queryKey: ["program-translations", translationProgram?.id] }),
      ]);
      toast({ title: t("common.success"), description: t("catalogPage.translationsQueued") });
    },
  });

  const retryAllFailed = useMutation({
    mutationFn: () => api("/api/programs/translations/retry-failed", { method: "POST" }),
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: ["programs"] });
      toast({
        title: t("common.success"),
        description: t("catalogPage.failedTranslationsQueued", { n: result?.queued ?? 0 }),
      });
    },
  });

  const { data: enrolledCounts = {} } = useQuery<Record<number, number>>({
    queryKey: ["programs-enrolled-counts", season],
    queryFn: () => api(`/api/programs/enrolled-counts?season=${encodeURIComponent(season)}`),
    staleTime: 60_000,
  });

  const sorted = useMemo(() => {
    return [...programs].sort((a, b) => {
      if (sort.col === "university") {
        const an = a.universityName ?? uniMap[a.universityId]?.name ?? "";
        const bn = b.universityName ?? uniMap[b.universityId]?.name ?? "";
        const cmp = an.localeCompare(bn, "tr", { sensitivity: "base" });
        return sort.dir === "asc" ? cmp : -cmp;
      }
      if (sort.col === "degree") return sortCompare(a, b, "degree" as keyof Program, sort.dir);
      if (sort.col === "field") return sortCompare(a, b, "field" as keyof Program, sort.dir);
      if (sort.col === "language") return sortCompare(a, b, "language" as keyof Program, sort.dir);
      if (sort.col === "fee") return sortCompare(a, b, "tuitionFee" as keyof Program, sort.dir);
      if (sort.col === "commission") return sortCompare(a, b, "commissionRate" as keyof Program, sort.dir);
      return sortCompare(a, b, "name" as keyof Program, sort.dir);
    });
  }, [programs, sort, uniMap]);

  function handleSort(col: string) {
    setSort(s => s.col === col ? { col, dir: s.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" });
  }

  const allSelected = sorted.length > 0 && sorted.every(p => selected.has(p.id));
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(sorted.map(p => p.id)));
  }
  function toggleOne(id: number) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  async function handleBulkDelete() {
    setBulkDeleting(true);
    const count = selected.size;
    const failures = await bulkDelete([...selected], id => `/api/programs/${id}`);
    setSelected(new Set());
    setBulkDelOpen(false);
    setBulkDeleting(false);
    qc.invalidateQueries({ queryKey: ["programs"] });
    if (failures > 0) toast({ title: t("catalogPage.bulkDeleteFailed"), description: t("catalogPage.bulkDeleteFailedDesc", { failed: failures, total: count }), variant: "destructive" });
  }

  async function handleBulkStatus(isActive: boolean) {
    if (selected.size === 0) return;
    setBulkStatusUpdating(isActive);
    try {
      const result = await api("/api/programs/bulk-status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selected], isActive }),
      });
      setSelected(new Set());
      await qc.invalidateQueries({ queryKey: ["programs"] });
      toast({
        title: t("common.success"),
        description: `${result.updated} ${t("adminCatalog.tabPrograms")} · ${isActive ? t("common.active") : t("common.inactive")}`,
      });
    } catch (error) {
      toast({
        title: t("common.error"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    } finally {
      setBulkStatusUpdating(null);
    }
  }

  const total = data?.meta?.total ?? 0;
  const allMatchingSelected = total > 0 && selected.size >= total;
  const selectionScope = useRef("");
  selectionScope.current = JSON.stringify([page, search, filterUni, fName, fDegree, fLanguage, fField, fStatus, advanced]);
  async function selectAllMatching() {
    const scope = selectionScope.current;
    setSelectingAll(true);
    try {
      const params = programFilterParams(undefined, 100);
      const ids = await fetchAllIds(`/api/programs?${params.toString()}`);
      if (scope === selectionScope.current) setSelected(new Set(ids));
    } catch {} finally { setSelectingAll(false); }
  }
  async function runExport(onlySelected: boolean) {
    if (exporting || (onlySelected && selected.size === 0)) return;
    setExporting(true);
    try {
      const list = onlySelected
        ? await fetchSelectedPrograms<Program>(selected, api)
        : await fetchAllRows<Program>(`/api/programs?${programFilterParams()}`);
      const rows = list.map((p: Program) => ({
        Program: p.name, University: p.universityName ?? uniMap[p.universityId]?.name ?? "",
        Description: p.description ?? "",
        Degree: p.degree ?? "", Field: p.field ?? "", Language: p.language ?? "",
        Duration: p.duration ?? "", "Fee Type": p.feeType ?? "",
        "Tuition Fee": p.tuitionFee ?? "", Currency: p.currency ?? "",
        ...fullProgramFeeWorkbook(p, true),
        "Commission %": p.commissionRate ?? "", "Scholarship": p.scholarship ?? "",
        Intakes: p.intakes ?? "", "Application Fee": p.applicationFee ?? "", "Enrolment Fee": p.enrollmentFee ?? "", "Adaptation Fee": p.adaptationFee ?? "", "Refund Process": p.refundProcess ?? "",
        "Advance Fee": p.advancedFee ?? "", "Deposit Fee": p.depositFee ?? "",
        "Service Fee": p.serviceFeeAmount ?? "", "Discounted Fee": p.discountedFee ?? "",
        "Language Fee": p.languageFee ?? "", "Min GPA": p.minGpa ?? "",
        "Min Language Score": p.minLanguageScore ?? "", "Quota": p.quota ?? "",
        "Price Valid From": p.priceValidFrom ?? "", "Price Valid Until": p.priceValidUntil ?? "", "Finance Notes": p.financeNotes ?? "",
        "School Period ID": p.universityApplicationPeriodId ?? "", "Applications Open Override": p.applicationsOpenOverrideAt?.slice(0, 10) ?? "", "Application Deadline Override": p.applicationDeadlineOverrideAt?.slice(0, 10) ?? "", "Classes Start Override": p.classesStartOverrideOn ?? "", "Classes End Override": p.classesEndOverrideOn ?? "",
        Active: p.isActive ? "Yes" : "No",
        Requirements: p.requirements ?? "",
        "Source Metadata JSON": JSON.stringify(p.sourceMetadata ?? {}),
        ...catalogSourceColumns(p.sourceMetadata, SOURCE_FIELDS.program),
      }));
      await exportToExcel(rows, "Programs", `programs-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch {
      toast({ title: t("exportImport.exportFailed"), variant: "destructive" });
    } finally {
      setExporting(false);
    }
  }

  async function runProposalPdf(onlySelected: boolean) {
    const mode = onlySelected ? "selected" : "results";
    setGeneratingPdf(mode);
    try {
      let list: Program[];
      if (onlySelected) {
        list = await Promise.all(
          Array.from(selected, programId => api(`/api/programs/${programId}`) as Promise<Program>),
        );
      } else {
        if (total > MAX_PROPOSAL_PDF_PROGRAMS) {
          toast({
            title: t("catalogPage.proposalPdfLimitTitle"),
            description: t("catalogPage.proposalPdfLimitDescription", {
              limit: MAX_PROPOSAL_PDF_PROGRAMS,
              total,
            }),
            variant: "destructive",
          });
          return;
        }
        const params = programFilterParams();
        const sourceUrl = `/api/programs${params.size ? `?${params.toString()}` : ""}`;
        list = await fetchAllRows<Program>(sourceUrl);
      }
      if (list.length === 0) {
        toast({
          title: t("courseFinderPage.noProgramsSelected"),
          description: onlySelected
            ? t("courseFinderPage.noProgramsSelectedDesc")
            : t("catalogPage.noProgramsFound"),
          variant: "destructive",
        });
        return;
      }

      const programsForProposal: ProposalProgramData[] = list.map(program => ({
        id: program.id,
        name: program.name,
        degree: program.degree,
        field: program.field,
        language: program.language,
        duration: program.duration,
        tuitionFee: program.tuitionFee,
        ...fullProgramFeePayload(program),
        currency: program.currency,
        scholarship: program.scholarship,
        intakes: program.intakes,
        commissionRate: program.commissionRate,
        applicationFee: program.applicationFee,
        enrollmentFee: program.enrollmentFee,
        discountedFee: program.discountedFee,
        feeType: program.feeType,
        serviceFeeAmount: program.serviceFeeAmount,
        universityName: program.universityName ?? uniMap[program.universityId]?.name ?? `#${program.universityId}`,
        universityStatus: program.isActive ? "Open" : "Inactive",
      }));

      const studyLevels = collectProposalStudyLevels(programsForProposal);
      const [settings, documentResult] = await Promise.all([
        api("/api/settings/client") as Promise<ProposalBrandingSettings & {
          pdfPrimaryColor?: string | null;
          pdfAccentColor?: string | null;
          themePrimary?: string | null;
          themeSecondary?: string | null;
          themeAccent?: string | null;
          themeSuccess?: string | null;
        }>,
        loadProposalDocumentRequirements({
          studyLevels,
          fetchRequirements: async studyLevel => {
            try {
              return await api(`/api/degrees/by-value/${encodeURIComponent(studyLevel)}/document-requirements`);
            } catch {
              return [];
            }
          },
          resolveLabel: documentType => resolveProposalDocMeta(documentType).label,
        }),
      ]);
      const branding = resolveProposalBranding(user?.role, settings, undefined);
      await generateProposalPdf({
        programs: programsForProposal,
        documentRequirements: documentResult.documentRequirements,
        logoDataUrl: "/api/settings/branding/logo?variant=pdf",
        companyName: branding.companyName,
        companyEmail: branding.companyEmail,
        companyPhone: branding.companyPhone,
        companyWebsite: branding.companyWebsite || window.location.origin,
        showCommission: false,
        primaryColor: settings.pdfPrimaryColor || settings.themePrimary || undefined,
        secondaryColor: settings.themeSecondary || settings.themePrimary || undefined,
        accentColor: settings.pdfAccentColor || settings.themeAccent || undefined,
        successColor: settings.themeSuccess || undefined,
      });
      toast({
        title: t("courseFinderPage.pdfGenerated"),
        description: t("courseFinderPage.proposalDownloaded", { n: programsForProposal.length }),
      });
    } catch (error) {
      toast({
        title: t("courseFinderPage.pdfGenerationFailed"),
        description: error instanceof Error ? error.message : t("courseFinderPage.unknownError"),
        variant: "destructive",
      });
    } finally {
      setGeneratingPdf(null);
    }
  }

  async function handleDeleteAll() {
    setDelAllInProgress(true);
    try {
      await apiDelete("/api/programs");
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ["programs"] });
    } catch {}
    setDelAllInProgress(false);
    setDelAllOpen(false);
  }

  const [docReqs, setDocReqs] = useState<Record<string, "mandatory" | "optional" | "none">>({});
  const [docSearch, setDocSearch] = useState("");
  const docReqsInitRef = useRef<number | "new" | null>(null);

  useEffect(() => {
    if (form === null) { docReqsInitRef.current = null; return; }
    const key = form.id ?? "new";
    if (docReqsInitRef.current === key) return;
    const map: Record<string, "mandatory" | "optional" | "none"> = {};
    for (const dt of PROGRAM_DOC_TYPE_KEYS) map[dt] = "none";
    const list = (form as any).documentRequirements as { documentType: string; mandatory: boolean }[] | undefined;
    if (Array.isArray(list)) {
      for (const r of list) {
        if (map[r.documentType] !== undefined) map[r.documentType] = r.mandatory ? "mandatory" : "optional";
      }
    }
    setDocReqs(map);
    docReqsInitRef.current = key;
  }, [form]);

  function updateProgramPrice(key: "tuitionFee" | "discountedFee", value: string) {
    setForm(current => current && { ...current, [key]: value === "" ? null : Number(value) });
  }

  const save = useMutation({
    mutationFn: async (f: Partial<Program>) => {
      const { documentRequirements: _drop, tuitionFee, discountedFee, scholarship: _scholarship, ...rest } = (f as Partial<Program> & { documentRequirements?: unknown });
      const payload = hasCatalogPriceChange(f, originalProgram.current)
        ? { ...rest, tuitionFee, discountedFee, scholarship: catalogProgramScholarship(f) }
        : rest;
      const saved = f.id
        ? await api(`/api/programs/${f.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await api("/api/programs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const programId = saved?.id ?? f.id;
      if (programId) {
        const requirements = PROGRAM_DOC_TYPE_KEYS
          .map((dt, idx) => {
            const v = docReqs[dt];
            if (v === "mandatory") return { documentType: dt, mandatory: true, sortOrder: idx };
            if (v === "optional") return { documentType: dt, mandatory: false, sortOrder: idx };
            return null;
          })
          .filter(Boolean);
        await api(`/api/programs/${programId}/document-requirements`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requirements }),
        });
      }
      return saved;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["programs"] });
      toast({ title: t("common.success"), description: t("catalogPage.autoTranslationQueued") });
      setForm(null);
    },
    onError: (error: Error) => toast({
      title: t("catalogPage.saveFailed"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const del = useMutation({
    mutationFn: (id: number) => apiDelete(`/api/programs/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["programs"] }); setDelId(null); },
  });

  const handleBulkImport = async (
    rows: Record<string, string>[],
    onProgress: (progress: BulkImportProgress) => void,
    previewRevision?: string,
  ) => {
    const collisions = findProgramIdentityCollisions(rows);
    if (collisions.extraRows > 0) {
      const samples = collisions.sampleRows
        .map(({ firstRow, duplicateRow }) => `${firstRow}↔${duplicateRow}`)
        .join(", ");
      throw new Error(t("catalogPage.programIdentityCollisions", {
        groups: collisions.groups,
        rows: collisions.extraRows,
        samples,
      }));
    }

    onProgress({ total: rows.length, completed: 0 });
    const res: BulkImportResult = await api("/api/programs/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(previewRevision ? { "X-Program-Import-Preview": previewRevision } : {}) },
      body: JSON.stringify(rows),
    });
    onProgress({ total: rows.length, completed: rows.length });
    qc.invalidateQueries({ queryKey: ["programs"] });
    return res;
  };

  const handleBulkPreview = async (rows: Record<string, string>[]): Promise<BulkPreviewResult> => {
    return api("/api/programs/bulk/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rows),
    });
  };

  const docColumnsAll = (val: string) =>
    Object.fromEntries(PROGRAM_DOC_TYPE_KEYS.map(k => [k, val])) as Record<string, string>;

  // Clean template seeded from REAL programs already in this system so admins
  // see the exact value formats (university spelling, degree label, duration
  // syntax, intake codes, fee shape, doc-requirement mix) that the importer
  // accepts. One row per education level (Associate / Bachelor / Master).
  // Empty doc cells default to "not required" — fill with "mandatory" or
  // "optional" only for the document types that program actually needs. The
  // Instructions sheet documents every column and accepted value.
  const templateRows = [
    {
      universityName: "Antalya Bilim University", name: "Associate of Cookery (Turkish)",
      description: "A practice-focused associate programme in professional cookery.",
      degree: "Associate", field: "Business", language: "Turkish", duration: "24 Months",
      tuitionFee: 5200, currency: "USD", scholarship: 2860, intakes: "Sep",
      requirements: "High school diploma", refundProcess: "", commissionRate: 13, applicationFee: 0, enrollmentFee: "", adaptationFee: "",
      advancedFee: 0, depositFee: 1000, serviceFeeAmount: 0, discountedFee: 2340,
      languageFee: 0, feeType: "Per Year", minGpa: 0, minLanguageScore: 0, quota: "",
      priceValidFrom: "", priceValidUntil: "", financeNotes: "", applicationPeriodTermName: "", applicationPeriodAcademicYear: "", applicationPeriodCampusName: "", applicationsOpenAt: "", applicationDeadlineAt: "", applicationPeriodTimezone: "", applicationPeriodSourceUrl: "",
      isActive: "Yes", sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.program),
      ...docColumnsAll(""),
      passport: "mandatory", high_school_diploma_translation: "mandatory",
      class_12th_hsc_marks_sheet: "mandatory", photo: "mandatory",
    },
    {
      universityName: "Antalya Bilim University", name: "Bachelor of Dentistry (Turkish)",
      description: "A five-year dentistry programme combining clinical and scientific education.",
      degree: "Bachelor", field: "Medicine", language: "Turkish", duration: "60 Months",
      tuitionFee: 14000, currency: "USD", scholarship: 2100, intakes: "Sep",
      requirements: "High school diploma, TR-YOS or equivalent",
      refundProcess: "", commissionRate: 9, applicationFee: 0, enrollmentFee: "", adaptationFee: "", advancedFee: 0, depositFee: 2000,
      serviceFeeAmount: 0, discountedFee: 11900, languageFee: 0, feeType: "Per Year",
      priceValidFrom: "", priceValidUntil: "", financeNotes: "", applicationPeriodTermName: "", applicationPeriodAcademicYear: "", applicationPeriodCampusName: "", applicationsOpenAt: "", applicationDeadlineAt: "", applicationPeriodTimezone: "", applicationPeriodSourceUrl: "", minGpa: 0, minLanguageScore: 0, quota: "", isActive: "Yes",
      sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.program),
      ...docColumnsAll(""),
      passport: "mandatory", high_school_diploma_translation: "mandatory",
      class_12th_hsc_marks_sheet: "mandatory", photo: "mandatory",
    },
    {
      universityName: "Antalya Bilim University",
      name: "Master of Business Administration (Thesis) (English)",
      description: "An advanced business administration programme with a research thesis.",
      degree: "Master", field: "Business", language: "English", duration: "12 Months",
      tuitionFee: 5400, currency: "USD", scholarship: 810, intakes: "Feb, Sep",
      requirements: "Bachelor's degree, English proficiency",
      refundProcess: "", commissionRate: 13, applicationFee: 0, enrollmentFee: "", adaptationFee: "", advancedFee: 0, depositFee: 1000,
      serviceFeeAmount: 0, discountedFee: 4590, languageFee: 0, feeType: "Per Year",
      priceValidFrom: "", priceValidUntil: "", financeNotes: "", applicationPeriodTermName: "", applicationPeriodAcademicYear: "", applicationPeriodCampusName: "", applicationsOpenAt: "", applicationDeadlineAt: "", applicationPeriodTimezone: "", applicationPeriodSourceUrl: "", minGpa: 0, minLanguageScore: 0, quota: "", isActive: "Yes",
      sourceMetadataJson: "{}", ...catalogSourceColumns(undefined, SOURCE_FIELDS.program),
      ...docColumnsAll(""),
      passport: "mandatory", bachelors_certificate: "mandatory",
      bachelors_transcript: "mandatory", photo: "mandatory",
      ielts_pte_gre_gmat_toefl_duolingo: "optional",
    },
  ];

  const notesRows: Record<string, string>[] = [
    { Column: "universityName", Required: "Yes", Notes: "Exact name as it appears in the Universities tab. Case-insensitive but spelling must match." },
    { Column: "name", Required: "Yes", Notes: "Program name (e.g. Computer Engineering)." },
    { Column: "country", Required: "No", Notes: "Used when auto-creating a missing university (for example, Turkey)." },
    { Column: "description", Required: "No", Notes: "Canonical English description. Saving automatically queues all configured target translations." },
    { Column: "degree", Required: "No", Notes: "BSc, MSc, MBA, PhD, Diploma, etc." },
    { Column: "field", Required: "No", Notes: "Field of study (Engineering, Business, Arts, ...)." },
    { Column: "language", Required: "No", Notes: "Language of instruction (English, Turkish, ...)." },
    { Column: "duration", Required: "No", Notes: "Free text: '4 years', '2 years', '18 months'." },
    { Column: fullProgramFeeFields.map(([key]) => key).join(" / "), Required: "No", Notes: "Full-program amounts. Blank keeps the existing amount; zero is explicit." },
    { Column: "tuitionFee", Required: "No", Notes: "Numeric value only (no currency symbol)." },
    { Column: "currency", Required: "When any fee is present", Notes: "ISO 4217 code such as PLN, USD, EUR, TRY or GBP. Blank is never converted to USD." },
    { Column: "scholarship", Required: "No", Notes: "Numeric — scholarship amount in the chosen currency." },
    { Column: "intakes", Required: "No", Notes: "Comma-separated: 'Fall, Spring, Summer'." },
    { Column: "requirements", Required: "No", Notes: "Free text shown to students." },
    { Column: "commissionRate", Required: "No", Notes: "Agent commission percent (numeric, e.g. 10)." },
    { Column: "applicationFee / enrollmentFee / adaptationFee / advancedFee / depositFee / serviceFeeAmount / discountedFee / languageFee", Required: "No", Notes: "All numeric (no currency symbol). Blank means unknown/not supplied; zero is an explicit zero." },
    { Column: "priceValidFrom / priceValidUntil", Required: "No", Notes: "Price-list validity in YYYY-MM-DD format." },
    { Column: "applicationPeriodTermName / applicationPeriodAcademicYear / applicationPeriodCampusName", Required: "No", Notes: "Institution period identity. Unknown dates must remain blank; class dates are managed separately." },
    { Column: "applicationsOpenAt / applicationDeadlineAt", Required: "No", Notes: "Verified YYYY-MM-DD application dates." },
    { Column: "applicationPeriodTimezone / applicationPeriodSourceUrl", Required: "With application period", Notes: "IANA timezone and public HTTPS source URL." },
    { Column: "financeNotes", Required: "No", Notes: "Internal-only commission/payment notes; never student-facing." },
    { Column: "refundProcess", Required: "No", Notes: "Refund conditions and procedure. Line breaks and paragraphs are preserved." },
    { Column: "feeType", Required: "No", Notes: "Free text: 'per year', 'per semester', 'one-time'." },
    { Column: "minGpa", Required: "No", Notes: "Numeric on a 4.0 scale (e.g. 2.5, 3.0)." },
    { Column: "minLanguageScore", Required: "No", Notes: "Numeric — IELTS / TOEFL / Duolingo equivalent." },
    { Column: "quota", Required: "No", Notes: "Integer — number of seats per intake." },
    { Column: "isActive", Required: "No", Notes: "Yes / No (defaults to Yes)." },
    ...catalogSourceNotes(SOURCE_FIELDS.program),
    { Column: "— Document columns —", Required: "", Notes: "Every column from 'passport' onwards is a required-document marker." },
    { Column: "Allowed cell values", Required: "", Notes: "'mandatory' = student MUST upload before applying. 'optional' = shown but not required. (blank) = not requested." },
    { Column: "Removed columns", Required: "", Notes: "Any document column that you delete from the sheet is left UNCHANGED on existing programs (only filled cells overwrite)." },
  ];

  function resetProgramSelection() {
    setPage(1);
    setSelected(new Set());
  }

  function applyAdvanced(next: CatalogFilterValues) {
    setAdvanced(next);
    resetProgramSelection();
  }

  function clearProgramFilters() {
    setSearch("");
    setFName("");
    setFilterUni("all");
    setFDegree("");
    setFLanguage("");
    setFField("");
    setFStatus("all");
    applyAdvanced({});
  }

  const programControls = {
    university: { key: "university", label: t("catalogPage.university"), value: filterUni, allLabel: t("catalogPage.allUniversities"),
      options: universities.map(u => ({ value: String(u.id), label: u.name })),
      onChange: value => { setFilterUni(value); resetProgramSelection(); } },
    degree: { key: "degree", label: t("catalogPage.degree"), value: fDegree, allLabel: t("common.all"),
      options: activeOpts("degree").map(value => ({ value, label: value })),
      onChange: value => { setFDegree(value === "all" ? "" : value); resetProgramSelection(); } },
    language: { key: "language", label: t("catalogPage.language"), value: fLanguage, allLabel: t("common.all"),
      options: activeOpts("language").map(value => ({ value, label: value })),
      onChange: value => { setFLanguage(value === "all" ? "" : value); resetProgramSelection(); } },
    field: { key: "field", label: t("catalogPage.field"), value: fField, allLabel: t("common.all"),
      options: activeOpts("field").map(value => ({ value, label: value })),
      onChange: value => { setFField(value === "all" ? "" : value); resetProgramSelection(); } },
    status: { key: "status", label: t("common.status"), value: fStatus, allLabel: t("common.all"),
      options: [{ value: "active", label: t("common.active") }, { value: "inactive", label: t("common.inactive") }],
      onChange: value => { setFStatus(value); resetProgramSelection(); } },
  } satisfies Record<string, ProgramFilterControl>;
  const quickFilters = Object.values(programControls);
  const advancedFields = [
    { key: "country", label: t("catalogPage.country"), options: destinationOptions },
    { key: "intake", label: t("catalogPage.optIntake"), options: activeOpts("intake").map(value => ({ value, label: value })) },
    { key: "currency", label: t("catalogPage.currency"), options: [...new Set([...activeOpts("currency"), "USD", "EUR", "GBP", "TRY", "PLN", "CAD", "AED"])].map(value => ({ value, label: value })) },
    { key: "tuitionMin", label: label("Minimum listed tuition", "En düşük liste ücreti"), number: true, requires: "currency" },
    { key: "tuitionMax", label: label("Maximum listed tuition", "En yüksek liste ücreti"), number: true, requires: "currency" },
  ];
  const chips = quickFilters.filter(control => control.value && control.value !== "all").map(control => ({
    key: control.key,
    label: control.label,
    value: control.options.find(option => option.value === control.value)?.label ?? control.value,
    onClear: () => control.onChange("all"),
  }));
  if (search.trim()) chips.unshift({ key: "search", label: t("common.search"), value: search.trim(),
    onClear: () => { setSearch(""); resetProgramSelection(); } });
  if (fName.trim()) chips.push({ key: "name", label: t("catalogPage.program"), value: fName.trim(),
    onClear: () => { setFName(""); resetProgramSelection(); } });
  for (const field of advancedFields) {
    if (!advanced[field.key]) continue;
    chips.push({
      key: field.key, label: field.label,
      value: field.options?.find(option => option.value === advanced[field.key])?.label
        ?? (field.requires ? advanced[field.key] + " " + advanced[field.requires] : advanced[field.key]),
      onClear: () => {
        const next = { ...advanced };
        delete next[field.key];
        if (field.key === "currency") {
          delete next.tuitionMin;
          delete next.tuitionMax;
        }
        applyAdvanced(next);
      },
    });
  }

  function openFeeFilters() {
    const panel = advancedFiltersRef.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector("summary")?.focus();
  }

  function programColumnSelect(key: keyof typeof programControls) {
    const field = programControls[key];
    return {
      type: "searchable-select" as const, value: field.value || "all", options: field.options,
      label: field.label, placeholder: t("common.searchPlaceholder"), onChange: field.onChange,
      allLabel: field.allLabel ?? t("common.all"),
    };
  }

  return (
    <>
    <div className="space-y-4">
      <ProgramCatalogFilters search={search} onSearch={value => { setSearch(value); resetProgramSelection(); }}
        controls={quickFilters} chips={chips} onClear={clearProgramFilters}
        total={isPending || isError || search !== dSearch || fName !== dfName ? undefined : total}
        advanced={<CatalogFilterPanel fields={advancedFields} values={advanced}
          onApply={applyAdvanced} embedded detailsRef={advancedFiltersRef} />} />
      <div className={CATALOG_TOOLBAR}>
        <BulkSelectionBar count={selected.size}>
          <Button
            variant="outline"
            size="sm"
            className="border-emerald-300 text-emerald-700 hover:bg-emerald-50"
            onClick={() => handleBulkStatus(true)}
            disabled={bulkStatusUpdating !== null}
          >
            {bulkStatusUpdating === true
              ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              : <Check className="h-4 w-4 mr-2" />}
            {t("common.active")} ({selected.size})
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="border-amber-300 text-amber-700 hover:bg-amber-50"
            onClick={() => handleBulkStatus(false)}
            disabled={bulkStatusUpdating !== null}
          >
            {bulkStatusUpdating === false
              ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              : <X className="h-4 w-4 mr-2" />}
            {t("common.inactive")} ({selected.size})
          </Button>
          <Button variant="destructive" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => setBulkDelOpen(true)}>
            <Trash2 className="h-4 w-4 mr-2" />{t("catalogPage.deleteSelected", { n: selected.size })}
          </Button>
          <Button variant="outline" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => runExport(true)} disabled={exporting}>
            <Download className="h-4 w-4 mr-2" />{t("catalogPage.exportSelected", { n: selected.size })}
          </Button>
          <Button variant="outline" size="sm" className="h-8 rounded-full gap-1.5" onClick={() => runProposalPdf(true)} disabled={generatingPdf !== null}>
            {generatingPdf === "selected"
              ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              : <FileDown className="h-4 w-4 mr-2" />}
            {t("catalogPage.downloadSelectedProposalPdf", { n: selected.size })}
          </Button>
        </BulkSelectionBar>
        <Button variant="destructive" size="sm" className="gap-1.5" onClick={() => setDelAllOpen(true)}>
          <Trash2 className="h-4 w-4" />{t("catalogPage.deleteAll")}
        </Button>
        <Button variant="outline" onClick={() => setBulkOpen(true)}><Upload className="h-4 w-4 mr-2" />{t("catalogPage.importExcel")}</Button>
        <Button variant="outline" onClick={() => runExport(false)} disabled={exporting}><Download className="h-4 w-4 mr-2" />{t("catalogPage.exportExcel")}</Button>
        <Button variant="outline" onClick={() => runProposalPdf(false)} disabled={generatingPdf !== null || total === 0}>
          {generatingPdf === "results"
            ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            : <FileDown className="h-4 w-4 mr-2" />}
          {t("catalogPage.downloadResultsProposalPdf", { n: total })}
        </Button>
        <Button
          variant="outline"
          onClick={() => retryAllFailed.mutate()}
          disabled={retryAllFailed.isPending}
        >
          {retryAllFailed.isPending
            ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            : <RefreshCw className="h-4 w-4 mr-2" />}
          {t("catalogPage.retryFailedTranslations")}
        </Button>
        <Button onClick={() => { originalProgram.current = null; setForm({ isActive: true, currency: "USD" }); }}><Plus className="h-4 w-4 mr-2" />{t("catalogPage.addProgram")}</Button>
      </div>

      <TableScrollArea label={t("adminCatalog.tabPrograms")} className="rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="px-4 py-2 w-8">
                <RowSelectionCheckbox aria-label={t("common.selectAll")} checked={pageSelectionState(sorted.map(row => row.id), id => selected.has(id))} disabled={!sorted.length || selectingAll} onCheckedChange={toggleAll} />
              </th>
              <ColumnHeader asTh catalog label={t("catalogPage.program")}
                sort={{ sortKey: "name", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filter={{ type: "text", value: fName, onChange: value => { setFName(value); resetProgramSelection(); }, placeholder: t("catalogPage.filterByName") }} />
              {(["university", "degree", "field", "language"] as const).map(sortKey => (
                <ColumnHeader key={sortKey} asTh catalog label={programControls[sortKey].label}
                  sort={{ sortKey, current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                  filter={programColumnSelect(sortKey)} />
              ))}
              <ColumnHeader asTh catalog label={t("common.fee")}
                sort={{ sortKey: "fee", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }}
                filterAction={{ active: Boolean(advanced.currency || advanced.tuitionMin || advanced.tuitionMax), onClick: openFeeFilters }} />
              <ColumnHeader asTh catalog label={t("catalogPage.commission")}
                sort={{ sortKey: "commission", current: { key: sort.col, dir: sort.dir }, onSort: handleSort }} />
              <th scope="col" className="px-4 py-2 text-xs font-medium text-start">{t("catalogPage.quota")}</th>
              <ColumnHeader asTh catalog label={t("common.status")} filter={programColumnSelect("status")} />
              <th scope="col" className="px-4 py-2 text-end text-xs font-medium text-muted-foreground">{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {sorted.length === 0 && (
              <tr><td colSpan={11} className="py-8 text-center text-muted-foreground">
                {isPending ? t("common.loading") : isError ? (
                  <div className="space-y-2" role="alert">
                    <p>{t("common.error")}</p>
                    <Button variant="outline" size="sm" onClick={() => void refetch()}>{t("common.retry")}</Button>
                  </div>
                ) : t("catalogPage.noProgramsFound")}
              </td></tr>
            )}
            {sorted.map(p => (
              <tr key={p.id} className={`hover:bg-muted/20 transition-colors ${selected.has(p.id) ? "bg-primary/5" : ""}`}>
                <td className="px-4 py-2.5">
                  <RowSelectionCheckbox aria-label={t("agentStudents.selectRow") + " " + p.name} checked={selected.has(p.id)} onCheckedChange={() => toggleOne(p.id)} />
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <div className="font-medium">{p.name}</div>
                    {p.translationSummary && (
                      <button
                        type="button"
                        onClick={() => setTranslationProgram(p)}
                        title={t("catalogPage.translationStatus")}
                        className="shrink-0"
                      >
                        <Badge
                          variant="outline"
                          className={p.translationSummary.published === p.translationSummary.target
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : p.translationSummary.failed > 0
                              ? "border-red-200 bg-red-50 text-red-700"
                              : "border-amber-200 bg-amber-50 text-amber-700"}
                        >
                          <Languages className="h-3 w-3 mr-1" />
                          {p.translationSummary.published}/{p.translationSummary.target}
                        </Badge>
                      </button>
                    )}
                  </div>
                  {p.duration && <span className="text-xs text-muted-foreground">{p.duration}</span>}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground text-xs">{p.universityName ?? uniMap[p.universityId]?.name ?? `#${p.universityId}`}</td>
                <td className="px-4 py-2.5 text-muted-foreground text-xs">{p.degree || "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground text-xs">{p.field || "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground text-xs">{p.language || "—"}</td>
                <td className="px-4 py-2.5 text-xs">{p.tuitionFee == null ? "—" : `${p.tuitionFee.toLocaleString()} ${p.currency ?? ""}`.trim()}<FullProgramPrices program={p} compact /></td>
                <td className="px-4 py-2.5 text-xs">{p.commissionRate != null ? `%${p.commissionRate}` : "—"}</td>
                <td className="px-4 py-2.5 text-xs">
                  {p.quota != null
                    ? <span className={(enrolledCounts[p.id] ?? 0) >= p.quota ? "text-destructive font-semibold" : ""}>{enrolledCounts[p.id] ?? 0}/{p.quota}</span>
                    : "∞"}
                </td>
                <td className="px-4 py-2.5 text-xs">
                  <Badge
                    variant="outline"
                    className={p.isActive
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-slate-200 bg-slate-50 text-slate-500"}
                  >
                    {p.isActive ? t("common.active") : t("common.inactive")}
                  </Badge>
                </td>
                <td className="px-4 py-2.5 text-end">
                  <TableRowActions recordLabel={p.name}>
                    <DropdownMenuItem onSelect={() => { originalProgram.current = p; setForm(p); }}><Pencil /> {t("common.edit")}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDelId(p.id)}><Trash2 /> {t("common.delete")}</DropdownMenuItem>
                  </TableRowActions>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScrollArea>
      {allSelected && total > sorted.length && (
        <SelectAllBanner
          selectedCount={selected.size}
          total={total}
          allMatchingSelected={allMatchingSelected}
          selecting={selectingAll}
          onSelectAllMatching={selectAllMatching}
          onClear={() => setSelected(new Set())}
        />
      )}
      <Pagination page={page} totalPages={totalPages} onPage={p => { setPage(p); setSelected(new Set()); }} />

      <Dialog open={form !== null} onOpenChange={o => !o && setForm(null)}>
        <DialogContent className="max-w-2xl max-h-[85dvh]">
          <DialogHeader><DialogTitle>{form?.id ? t("catalogPage.editProgram") : t("catalogPage.newProgram")}</DialogTitle></DialogHeader>
          <div className="min-w-0 space-y-3">
            <div>
              <Label>{t("catalogPage.universityRequired")}</Label>
              <Select value={form?.universityId ? String(form.universityId) : ""} onValueChange={v => setForm(f => ({ ...f, universityId: Number(v) }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder={t("catalogPage.selectUniversity")} /></SelectTrigger>
                <SelectContent>{universities.map(u => <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>

            <div><Label>{t("catalogPage.programNameRequired")}</Label><Input className="mt-1" value={form?.name ?? ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></div>
            <div><Label>{t("catalogPage.programDescriptionEnglish")}</Label><Textarea className="mt-1" rows={4} value={form?.description ?? ""} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder={t("catalogPage.programDescriptionPlaceholder")} /></div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label>{t("catalogPage.degree")}</Label>
                <Select value={form?.degree ?? ""} onValueChange={v => setForm(f => ({ ...f, degree: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder={t("catalogPage.select")} /></SelectTrigger>
                  <SelectContent>
                    {activeOpts("degree").map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("catalogPage.field")}</Label>
                <Select value={form?.field ?? ""} onValueChange={v => setForm(f => ({ ...f, field: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder={t("catalogPage.select")} /></SelectTrigger>
                  <SelectContent>
                    {activeOpts("field").map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("catalogPage.language")}</Label>
                <Select value={form?.language ?? ""} onValueChange={v => setForm(f => ({ ...f, language: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder={t("catalogPage.select")} /></SelectTrigger>
                  <SelectContent>
                    {activeOpts("language").map(l => <SelectItem key={l} value={l}>{l}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("catalogPage.duration")}</Label>
                <Select value={form?.duration ?? ""} onValueChange={v => setForm(f => ({ ...f, duration: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder={t("catalogPage.select")} /></SelectTrigger>
                  <SelectContent>
                    {activeOpts("duration").map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="catalog-program-tuition">{t("courseFinderPage.tuitionFee")}</Label>
                <Input id="catalog-program-tuition" className="mt-1" type="number" value={form?.tuitionFee ?? ""} onChange={e => updateProgramPrice("tuitionFee", e.target.value)} />
              </div>
              <div>
                <Label htmlFor="catalog-program-discounted-fee">{t("catalogPage.discountedFee")}</Label>
                <Input id="catalog-program-discounted-fee" className="mt-1" type="number" value={form?.discountedFee ?? ""} onChange={e => updateProgramPrice("discountedFee", e.target.value)} />
              </div>
              <div>
                <Label>{t("catalogPage.currency")}</Label>
                <Select value={form?.currency ?? "USD"} onValueChange={v => setForm(f => ({ ...f, currency: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[...new Set([...(activeOpts("currency").length > 0 ? activeOpts("currency") : ["USD", "EUR", "GBP", "TRY", "AED"]), "PLN"])].map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("catalogPage.feeType")}</Label>
                <Select value={form?.feeType ?? ""} onValueChange={v => setForm(f => ({ ...f, feeType: v || null }))}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder={t("catalogPage.select")} /></SelectTrigger>
                  <SelectContent>
                    {[...new Set([...activeOpts("fee_type"), "Full Program"])].map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="catalog-program-scholarship">{t("catalogPage.scholarship")}</Label>
                <Input id="catalog-program-scholarship" className="mt-1" type="number" readOnly value={(priceChanged ? catalogProgramScholarship(form) : form?.scholarship) ?? ""} />
                <p className="mt-1 text-xs text-muted-foreground">{priceChanged
                  ? label("Tuition fee minus discounted fee", "Öğrenim ücreti eksi indirimli ücret")
                  : label("Recalculated when tuition or discounted fee changes", "Öğrenim ücreti veya indirimli ücret değiştiğinde yeniden hesaplanır")}</p>
              </div>
              <div><Label>{t("catalogPage.commissionPercent")}</Label><Input className="mt-1" type="number" value={form?.commissionRate ?? ""} onChange={e => setForm(f => ({ ...f, commissionRate: e.target.value ? Number(e.target.value) : null }))} /></div>
            </div>

            <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:grid-cols-2">
              {fullProgramFeeFields.map(([key, en, tr]) => (
                <div key={key}>
                  <Label htmlFor={key}>{lang.startsWith("tr") ? tr : en}</Label>
                  <Input id={key} className="mt-1" type="number" min="0" step="any" value={form?.[key] ?? ""}
                    onChange={e => setForm(f => ({ ...f, [key]: e.target.value === "" ? null : Number(e.target.value) }))} />
                </div>
              ))}
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-3">
              <p className="text-xs font-semibold text-amber-600 uppercase tracking-wide">{t("catalogPage.minimumRequirements")}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">{t("catalogPage.minDiplomaGpa")}</Label>
                  <p className="mt-1 border rounded-lg p-2 text-sm">{form?.minGpa ?? "—"}</p><p className="text-xs text-muted-foreground">{t("grades.legacyThreshold")}</p>
                </div>
                <div>
                  <Label className="text-xs">{t("catalogPage.minLanguageScore")}</Label>
                  <p className="mt-1 rounded-lg border p-2 text-sm">{form?.minLanguageScore ?? "—"}</p><p className="text-xs text-muted-foreground">{t("exams.legacyRequirement")}</p>
                </div>
                <div>
                  <Label className="text-xs">{t("catalogPage.quota")}</Label>
                  <Input className="mt-1" type="number" step="1" min="1" placeholder={t("catalogPage.quotaPlaceholder")} value={form?.quota ?? ""} onChange={e => setForm(f => ({ ...f, quota: e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : null }))} />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-amber-200 pt-3">
                <div>
                  <Label className="text-xs">{translateUi(uiLanguage, "Required previous education")}</Label>
                  <Select value={form?.requiredEducationLevel ?? "none"} onValueChange={v => setForm(f => ({ ...f, requiredEducationLevel: v === "none" ? null : v }))}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{translateUi(uiLanguage, "Not verified")}</SelectItem>
                      <SelectItem value="high_school">{translateUi(uiLanguage, "High school")}</SelectItem>
                      <SelectItem value="bachelor">{translateUi(uiLanguage, "Bachelor")}</SelectItem>
                      <SelectItem value="master">{translateUi(uiLanguage, "Master")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div><Label className="text-xs">{translateUi(uiLanguage, "Minimum grade")}</Label><GradeValueInput value={form?.minGradeValue} scale={form?.gradeScale} onChange={(minGradeValue,gradeScale)=>setForm(f=>({...f,minGradeValue,gradeScale}))}/></div>
                <div className="flex items-center justify-between rounded border px-3 mt-5"><Label className="text-xs">{translateUi(uiLanguage, "Conditional language admission")}</Label><Switch checked={form?.conditionalAdmission ?? false} onCheckedChange={v => setForm(f => ({ ...f, conditionalAdmission: v }))} /></div>
              </div>
              <div className="border-t border-amber-200 pt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2"><Label className="text-xs">{translateUi(uiLanguage, "Accepted language tests")}</Label><Button type="button" size="sm" variant="outline" onClick={() => setForm(f => ({ ...f, languageRequirements: [...(f?.languageRequirements ?? []), { test: "", overall: NaN }] }))}><Plus className="h-3 w-3 mr-1" /> {translateUi(uiLanguage, "Add")}</Button></div>
                {(form?.languageRequirements??[]).map((rule,index)=><div key={index} className="flex items-start gap-2"><div className="min-w-0 flex-1"><ExamPairInput test={rule.test} overall={rule.overall} onChange={next=>setForm(f=>({...f,languageRequirements:(f?.languageRequirements??[]).map((item,i)=>i===index?{...item,...next}:item)}))}/></div><Button type="button" size="icon" variant="ghost" onClick={()=>setForm(f=>({...f,languageRequirements:(f?.languageRequirements??[]).filter((_,i)=>i!==index)}))}><Trash2 className="h-4 w-4"/></Button></div>)}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 border-t border-amber-200 pt-3">
                <div><Label className="text-xs">{translateUi(uiLanguage, "Official source URL")}</Label><Input className="mt-1" type="url" value={form?.admissionSourceUrl ?? ""} onChange={e => setForm(f => ({ ...f, admissionSourceUrl: e.target.value || null }))} /></div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Last verified")}</Label><Input className="mt-1" type="date" value={form?.admissionVerifiedAt?.slice(0, 10) ?? ""} onChange={e => setForm(f => ({ ...f, admissionVerifiedAt: e.target.value ? new Date(`${e.target.value}T00:00:00.000Z`).toISOString() : null }))} /></div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Valid until")}</Label><Input className="mt-1" type="date" value={form?.admissionValidUntil?.slice(0, 10) ?? ""} onChange={e => setForm(f => ({ ...f, admissionValidUntil: e.target.value ? new Date(`${e.target.value}T23:59:59.999Z`).toISOString() : null }))} /></div>
              </div>
            </div>

            {/* ── Additional Fees ────────────────────────────── */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">{t("catalogPage.additionalFees")} ({form?.currency ?? "USD"})</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="catalog-programme-application-fee" className="text-xs">{t("catalogPage.applicationFee")}</Label>
                  <Input id="catalog-programme-application-fee" className="mt-1" type="number" placeholder={t("catalogPage.zeroNone")} value={form?.applicationFee ?? ""} onChange={e => setForm(f => ({ ...f, applicationFee: e.target.value ? Number(e.target.value) : null }))} />
                </div>
                <div>
                  <Label className="text-xs">{t("catalogPage.enrollmentFee")}</Label>
                  <Input className="mt-1" type="number" min="0" placeholder={t("catalogPage.zeroNone")} value={form?.enrollmentFee ?? ""} onChange={e => setForm(f => ({ ...f, enrollmentFee: e.target.value ? Number(e.target.value) : null }))} />
                </div>
                <div>
                  <Label className="text-xs">{translateUi(uiLanguage, "Adaptasyon Ücreti")}</Label>
                  <Input className="mt-1" type="number" min="0" placeholder={translateUi(uiLanguage, "Boş = bilinmiyor / uygulanmıyor değil")} value={form?.adaptationFee ?? ""} onChange={e => setForm(f => ({ ...f, adaptationFee: e.target.value === "" ? null : Number(e.target.value) }))} />
                </div>
                <div>
                  <Label className="text-xs">{t("catalogPage.advancedFee")}</Label>
                  <Input className="mt-1" type="number" placeholder={t("catalogPage.zeroNone")} value={form?.advancedFee ?? ""} onChange={e => setForm(f => ({ ...f, advancedFee: e.target.value ? Number(e.target.value) : null }))} />
                </div>
                <div>
                  <Label htmlFor="catalog-programme-deposit-fee" className="text-xs">{t("catalogPage.depositFee")}</Label>
                  <Input id="catalog-programme-deposit-fee" className="mt-1" type="number" placeholder={t("catalogPage.zeroNone")} value={form?.depositFee ?? ""} onChange={e => setForm(f => ({ ...f, depositFee: e.target.value ? Number(e.target.value) : null }))} />
                </div>
                <div>
                  <Label className="text-xs">{t("catalogPage.serviceFee")}</Label>
                  <Input className="mt-1" type="number" placeholder={t("catalogPage.zeroNone")} value={form?.serviceFeeAmount ?? ""} onChange={e => setForm(f => ({ ...f, serviceFeeAmount: e.target.value ? Number(e.target.value) : null }))} />
                </div>
                <div>
                  <Label className="text-xs">{t("catalogPage.languageFee")}</Label>
                  <Input className="mt-1" type="number" placeholder={t("catalogPage.zeroNone")} value={form?.languageFee ?? ""} onChange={e => setForm(f => ({ ...f, languageFee: e.target.value ? Number(e.target.value) : null }))} />
                </div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Fiyat yürürlük başlangıcı")}</Label><Input className="mt-1" type="date" value={form?.priceValidFrom ?? ""} onChange={e => setForm(f => ({ ...f, priceValidFrom: e.target.value || null }))} /></div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Fiyat yürürlük bitişi")}</Label><Input className="mt-1" type="date" value={form?.priceValidUntil ?? ""} onChange={e => setForm(f => ({ ...f, priceValidUntil: e.target.value || null }))} /></div>
              </div>
              <div><Label className="text-xs">{translateUi(uiLanguage, "Finans notları (yalnız iç kullanım)")}</Label><Textarea className="mt-1" rows={2} value={form?.financeNotes ?? ""} onChange={e => setForm(f => ({ ...f, financeNotes: e.target.value || null }))} placeholder={translateUi(uiLanguage, "Komisyon koşulları, ödeme yöntemi veya partner notu…")} /></div>
            </div>

            <div>
              <Label>{t("catalogPage.intakePeriods")}</Label>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {activeOpts("intake").map(ip => {
                  const selected = (form?.intakes ?? "").split(",").map(s => s.trim()).filter(Boolean).includes(ip);
                  return (
                    <Badge
                      key={ip}
                      variant={selected ? "default" : "outline"}
                      className={`cursor-pointer text-xs ${selected ? "" : "opacity-60 hover:opacity-100"}`}
                      onClick={() => {
                        const current = (form?.intakes ?? "").split(",").map(s => s.trim()).filter(Boolean);
                        const next = selected ? current.filter(c => c !== ip) : [...current, ip];
                        setForm(f => ({ ...f, intakes: next.join(", ") }));
                      }}
                    >{ip}</Badge>
                  );
                })}
              </div>
            </div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-3">
              <div><p className="text-xs font-semibold text-indigo-700 uppercase tracking-wide">{translateUi(uiLanguage, "Doğrulanmış okul dönemi")}</p><p className="mt-1 text-[11px] text-muted-foreground">{translateUi(uiLanguage, "Program seçilen okul dönemini varsayılan olarak kullanır. Yalnız program gerçekten farklıysa aşağıdaki override alanlarını doldurun.")}</p></div>
              <Select value={form?.universityApplicationPeriodId ? String(form.universityApplicationPeriodId) : "none"} onValueChange={value => setForm(current => ({ ...current, universityApplicationPeriodId: value === "none" ? null : Number(value) }))}>
                <SelectTrigger><SelectValue placeholder={translateUi(uiLanguage, "Okul dönemi seçin")} /></SelectTrigger>
                <SelectContent><SelectItem value="none">{translateUi(uiLanguage, "Bağlı doğrulanmış dönem yok")}</SelectItem>{programPeriods.map(period => <SelectItem key={period.id} value={String(period.id)}>{period.termName} · {period.academicYear}{period.campusName ? ` · ${period.campusName}` : ""}</SelectItem>)}</SelectContent>
              </Select>
              {form?.universityApplicationPeriodId && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div><Label className="text-xs">{translateUi(uiLanguage, "Başvuru açılış override")}</Label><Input className="mt-1" type="date" value={form.applicationsOpenOverrideAt?.slice(0, 10) ?? ""} onChange={e => setForm(current => ({ ...current, applicationsOpenOverrideAt: e.target.value || null }))} /></div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Son başvuru override")}</Label><Input className="mt-1" type="date" value={form.applicationDeadlineOverrideAt?.slice(0, 10) ?? ""} onChange={e => setForm(current => ({ ...current, applicationDeadlineOverrideAt: e.target.value || null }))} /></div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Ders başlangıç override")}</Label><Input className="mt-1" type="date" value={form.classesStartOverrideOn ?? ""} onChange={e => setForm(current => ({ ...current, classesStartOverrideOn: e.target.value || null }))} /></div>
                <div><Label className="text-xs">{translateUi(uiLanguage, "Ders bitiş override")}</Label><Input className="mt-1" type="date" value={form.classesEndOverrideOn ?? ""} onChange={e => setForm(current => ({ ...current, classesEndOverrideOn: e.target.value || null }))} /></div>
              </div>}
            </div>
            <div><Label>{t("catalogPage.requirements")}</Label><Textarea className="mt-1" rows={2} placeholder={t("catalogPage.requirementsPlaceholder")} value={form?.requirements ?? ""} onChange={e => setForm(f => ({ ...f, requirements: e.target.value }))} /></div>
            <div><Label>{t("catalogPage.refundProcess")}</Label><Textarea className="mt-1" rows={5} placeholder={t("catalogPage.refundProcessPlaceholder")} value={form?.refundProcess ?? ""} onChange={e => setForm(f => ({ ...f, refundProcess: e.target.value }))} /></div>

            <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide">{t("catalogPage.requiredDocuments")}</p>
                <p className="text-[11px] text-muted-foreground">
                  {t("catalogPage.docReqSummary", { req: Object.values(docReqs).filter(v => v !== "none").length, mand: Object.values(docReqs).filter(v => v === "mandatory").length })}
                </p>
              </div>
              <p className="text-[11px] text-muted-foreground">{t("catalogPage.docReqHelp")}</p>
              <Input
                value={docSearch}
                onChange={e => setDocSearch(e.target.value)}
                placeholder={t("catalogPage.searchDocuments")}
                className="h-8 text-xs"
              />
              <div className="max-h-[260px] overflow-y-auto rounded border bg-background">
                <table className="w-full text-xs">
                  <tbody className="divide-y">
                    {(() => {
                      const q = docSearch.trim().toLowerCase();
                      const filtered = q
                        ? PROGRAM_DOC_TYPE_KEYS.filter(dt =>
                            dt.toLowerCase().includes(q) ||
                            (DEGREE_DOC_TYPE_LABELS[dt] ?? "").toLowerCase().includes(q),
                          )
                        : PROGRAM_DOC_TYPE_KEYS;
                      if (filtered.length === 0) {
                        return (
                          <tr><td className="px-2 py-3 text-center text-muted-foreground">{t("catalogPage.noDocsMatch", { q: docSearch })}</td></tr>
                        );
                      }
                      return filtered.map(dt => {
                      const v = docReqs[dt] ?? "none";
                      return (
                        <tr key={dt} className="hover:bg-muted/30">
                          <td className="px-2 py-1.5 break-words">{DEGREE_DOC_TYPE_LABELS[dt]}</td>
                          <td className="px-2 py-1.5 w-[210px] text-right whitespace-nowrap">
                            <div className="inline-flex rounded-md border overflow-hidden">
                              {(["none", "optional", "mandatory"] as const).map(opt => (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() => setDocReqs(prev => ({ ...prev, [dt]: opt }))}
                                  className={`px-2 py-0.5 text-[11px] transition-colors ${
                                    v === opt
                                      ? opt === "mandatory" ? "bg-red-600 text-white"
                                        : opt === "optional" ? "bg-blue-600 text-white"
                                        : "bg-muted text-foreground"
                                      : "bg-background hover:bg-muted/50 text-muted-foreground"
                                  }`}
                                >{opt === "none" ? t("catalogPage.none") : opt === "optional" ? t("common.optional") : t("catalogPage.mandatory")}</button>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    });
                    })()}
                  </tbody>
                </table>
              </div>
            </div>

            <SourceMetadataEditor value={form?.sourceMetadata} fields={SOURCE_FIELDS.program} onChange={sourceMetadata => setForm(f => ({ ...f, sourceMetadata }))} />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>{t("common.active")}</Label>
              <Switch checked={form?.isActive ?? true} onCheckedChange={v => setForm(f => ({ ...f, isActive: v }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>{t("common.cancel")}</Button>
            <Button onClick={() => save.mutate(form!)} disabled={save.isPending || !form?.name || !form?.universityId}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {save.isPending ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={delId !== null} onOpenChange={o => !o && setDelId(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{t("catalogPage.deleteProgram")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmDeleteProgram")}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelId(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={() => del.mutate(delId!)} disabled={del.isPending}>{t("common.delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={translationProgram !== null} onOpenChange={open => !open && setTranslationProgram(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Languages className="h-5 w-5 text-primary" />
              {t("catalogPage.translationStatus")} · {translationProgram?.name}
            </DialogTitle>
          </DialogHeader>
          <TableScrollArea label={t("catalogPage.translationStatus")} className="rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="px-3 py-2 text-left">{t("catalogPage.translationLanguage")}</th>
                  <th className="px-3 py-2 text-left">{t("common.status")}</th>
                  <th className="px-3 py-2 text-left">{t("catalogPage.translationAttempts")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {translationDetails.isLoading && (
                  <tr><td colSpan={3} className="px-3 py-8 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></td></tr>
                )}
                {translationDetails.data?.data.map((row: ProgramTranslationRow) => {
                  const meta = (LANGUAGE_META as Record<string, { flag: string; nativeName: string }>)[row.locale];
                  const statusLabel = row.status === "published"
                    ? t("catalogPage.translationPublished")
                    : row.status === "failed"
                      ? t("catalogPage.translationFailed")
                      : row.status === "stale_manual"
                        ? t("catalogPage.translationManualReview")
                        : t("catalogPage.translationPending");
                  return (
                    <tr key={row.locale}>
                      <td className="px-3 py-2.5 font-medium">{meta?.flag} {meta?.nativeName || row.locale.toUpperCase()}</td>
                      <td className="px-3 py-2.5">
                        <Badge variant="outline" className={row.status === "published"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : row.status === "failed"
                            ? "border-red-200 bg-red-50 text-red-700"
                            : "border-amber-200 bg-amber-50 text-amber-700"}
                        >
                          {statusLabel}{row.isManual ? ` · ${t("catalogPage.translationManual")}` : ""}
                        </Badge>
                        {row.errorCode && <div className="mt-1 text-[11px] text-destructive font-mono">{row.errorCode}</div>}
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">{row.attempts}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTranslationProgram(null)}>{t("common.close")}</Button>
            <Button
              onClick={() => translationProgram && retryTranslations.mutate(translationProgram.id)}
              disabled={!translationProgram || retryTranslations.isPending}
            >
              {retryTranslations.isPending
                ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                : <RefreshCw className="h-4 w-4 mr-2" />}
              {t("catalogPage.retryTranslations")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkDelOpen} onOpenChange={o => !o && setBulkDelOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.bulkDelete")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmBulkDeletePrograms", { n: selected.size })}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDelOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={handleBulkDelete} disabled={bulkDeleting}>
              {bulkDeleting ? t("catalogPage.deleting") : t("catalogPage.deleteNPrograms", { n: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BulkImportModal open={bulkOpen} onClose={() => setBulkOpen(false)} title={t("adminCatalog.tabPrograms")} templateRows={templateRows} notesRows={notesRows} onImport={handleBulkImport} onPreview={handleBulkPreview} partnerProgramWorkbook />

      <Dialog open={delAllOpen} onOpenChange={o => !o && setDelAllOpen(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{t("catalogPage.deleteAllPrograms")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("catalogPage.confirmDeleteAllPrograms")}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelAllOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={handleDeleteAll} disabled={delAllInProgress}>
              {delAllInProgress ? t("catalogPage.deleting") : t("catalogPage.deleteAllPrograms")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════
   OPTIONS TAB
══════════════════════════════════════════════════════════ */

type CatalogOptionMetadata = { label?: string; icon?: string; accept?: string } | null;
type CatalogOption = { id: number; category: string; value: string; sortOrder: number; isActive: boolean; metadata?: CatalogOptionMetadata };

const OPTION_CATEGORIES = [
  { key: "grading_systems", labelKey: "grades.title", descKey: "grades.description" },
  { key: "exams", labelKey: "exams.title", descKey: "exams.description" },
  { key: "academic_exams", labelKey: "exams.title", descKey: "exams.description" },
  { key: "degree", labelKey: "catalogPage.optDegree", descKey: "catalogPage.optDegreeDesc" },
  { key: "language", labelKey: "catalogPage.optLanguage", descKey: "catalogPage.optLanguageDesc" },
  { key: "duration", labelKey: "catalogPage.optDuration", descKey: "catalogPage.optDurationDesc" },
  { key: "fee_type", labelKey: "catalogPage.optFeeType", descKey: "catalogPage.optFeeTypeDesc" },
  { key: "intake", labelKey: "catalogPage.optIntake", descKey: "catalogPage.optIntakeDesc" },
  { key: "field", labelKey: "catalogPage.optField", descKey: "catalogPage.optFieldDesc" },
  { key: "university_type", labelKey: "catalogPage.optUniversityType", descKey: "catalogPage.optUniversityTypeDesc" },
  { key: "documents", labelKey: "catalogPage.optDocuments", descKey: "catalogPage.optDocumentsDesc" },
  { key: "currency", labelKey: "catalogPage.optCurrency", descKey: "catalogPage.optCurrencyDesc" },
];

const OPTIONS_PANEL_CATEGORIES = [
  ...OPTION_CATEGORIES,
  {
    key: "public_catalog",
    labelKey: "adminCatalog.publicCatalogTitle",
    descKey: "adminCatalog.publicCatalogDesc",
  },
  {
    key: "weather",
    labelKey: "adminCatalog.weatherTitle",
    descKey: "adminCatalog.weatherDesc",
  },
];


const PROGRAM_DOC_TYPE_KEYS = [
  "high_school_diploma_translation", "class_10th_ssc_marks_sheet",
  "class_12th_hsc_certificate", "class_12th_hsc_marks_sheet",
  "diploma_certificate", "diploma_transcript",
  "bachelors_certificate", "bachelors_transcript",
  "bachelors_provisional_certificate", "bachelors_transcript_all_semesters",
  "masters_certificate", "masters_transcript",
  "masters_provisional_certificate", "masters_transcript_all_semesters",
  "passport", "cv", "lor", "sop", "essay", "experience_letters",
  "other_certificates_documents", "ielts_pte_gre_gmat_toefl_duolingo",
  "photo", "diploma_recognition",
  // A. Akademik
  "portfolio", "research_proposal", "publication_list", "writing_sample",
  "subject_specific_test_score", "transcript_evaluation_report",
  "medium_of_instruction_letter", "predicted_grades",
  "gap_year_explanation_letter", "academic_reference_form",
  // B. Finansal
  "bank_statement", "financial_evidence_28_days", "financial_documents_3_months",
  "gic_certificate", "sponsor_letter", "affidavit_of_support",
  "sponsor_id_proof", "sponsor_relationship_proof", "sponsor_employment_letter",
  "sponsor_tax_returns", "scholarship_award_letter", "proof_of_tuition_payment",
  "education_loan_approval_letter", "fixed_deposit_receipt",
  // C. Sağlık
  "medical_examination_report", "hiv_test_certificate", "tb_test_certificate",
  "hepatitis_b_test", "hepatitis_c_test", "vaccination_record",
  "covid_vaccination_certificate", "panel_physician_medical_exam",
  "mental_health_clearance", "physical_fitness_certificate",
  // D. Vize ve Göçmenlik
  "visa_application_form", "i20_form", "ds160_confirmation", "sevis_fee_receipt",
  "cas_letter", "atas_certificate", "pal_tal_letter", "letter_of_acceptance_dli",
  "biometrics_appointment_receipt", "previous_visa_copies", "visa_refusal_history",
  "travel_history", "residence_permit", "police_clearance_certificate",
  "good_conduct_certificate",
  // E. Kimlik
  "birth_certificate", "national_id_card", "family_book", "marriage_certificate",
  "name_change_affidavit", "passport_size_photo_specifications",
  // F. Çalışma ve Ara Yıl
  "no_objection_certificate", "employer_letter", "work_experience_certificate",
  "internship_certificates", "professional_license", "business_registration",
  // G. Ülkeye Özel
  "military_status_document", "yos_score_report", "sat_score_report",
  "gaokao_score_report", "abitur_certificate", "a_level_certificate",
  "ib_diploma", "olympiad_certificates",
  // H. Konaklama ve Refakatçi
  "accommodation_proof", "custodian_declaration", "parental_consent",
  "dependents_documents",
  // I. Dil ve Beyan
  "ukvi_approved_english_test", "statement_of_finance", "personal_statement",
  "diversity_statement", "ai_usage_declaration", "gdpr_consent_form",
  "fraud_declaration",
] as const;

const DEGREE_DOC_TYPE_LABELS: Record<string, string> = {
  high_school_diploma_translation: "High School Diploma (Translation)",
  class_10th_ssc_marks_sheet: "Class 10th/SSC Marks Sheet",
  class_12th_hsc_certificate: "Class 12th/+2/HSC Certificate",
  class_12th_hsc_marks_sheet: "Class 12th/+2/HSC Marks Sheet",
  diploma_certificate: "Diploma Certificate",
  diploma_transcript: "Diploma Transcript",
  bachelors_certificate: "Bachelors Certificate",
  bachelors_transcript: "Bachelors Transcript",
  bachelors_provisional_certificate: "Bachelors Provisional Certificate",
  bachelors_transcript_all_semesters: "Bachelors Transcript (All Semesters)",
  masters_certificate: "Masters Certificate",
  masters_transcript: "Masters Transcript",
  masters_provisional_certificate: "Masters Provisional Certificate",
  masters_transcript_all_semesters: "Masters Transcript (All Semesters)",
  passport: "Passport",
  cv: "CV",
  lor: "LOR",
  sop: "SOP",
  essay: "Essay",
  experience_letters: "Experience Letters",
  other_certificates_documents: "Other Certificates/Documents",
  ielts_pte_gre_gmat_toefl_duolingo: "IELTS/PTE/GRE/GMAT/TOEFL/Duolingo",
  photo: "Photo",
  diploma_recognition: "Diploma Recognition",
  portfolio: "Portfolio",
  research_proposal: "Research Proposal",
  publication_list: "Publication List",
  writing_sample: "Writing Sample",
  subject_specific_test_score: "Subject-Specific Test Score (SAT/ACT/GRE/GMAT/LSAT/MCAT/BMAT)",
  transcript_evaluation_report: "Transcript Evaluation Report (WES/ENIC-NARIC)",
  medium_of_instruction_letter: "Medium of Instruction Letter",
  predicted_grades: "Predicted Grades (UK)",
  gap_year_explanation_letter: "Gap Year Explanation Letter",
  academic_reference_form: "Academic Reference Form",
  bank_statement: "Bank Statement",
  financial_evidence_28_days: "Financial Evidence (28 Days, UK)",
  financial_documents_3_months: "Financial Documents (3 Months, USA)",
  gic_certificate: "GIC Certificate (Canada SDS)",
  sponsor_letter: "Sponsor Letter",
  affidavit_of_support: "Affidavit of Support (I-134/I-864)",
  sponsor_id_proof: "Sponsor ID / Passport",
  sponsor_relationship_proof: "Sponsor Relationship Proof",
  sponsor_employment_letter: "Sponsor Employment Letter",
  sponsor_tax_returns: "Sponsor Tax Returns",
  scholarship_award_letter: "Scholarship Award Letter",
  proof_of_tuition_payment: "Proof of Tuition Payment",
  education_loan_approval_letter: "Education Loan Approval Letter",
  fixed_deposit_receipt: "Fixed Deposit Receipt",
  medical_examination_report: "Medical Examination Report",
  hiv_test_certificate: "HIV Test Certificate",
  tb_test_certificate: "TB Test Certificate",
  hepatitis_b_test: "Hepatitis B Test",
  hepatitis_c_test: "Hepatitis C Test",
  vaccination_record: "Vaccination Record",
  covid_vaccination_certificate: "COVID-19 Vaccination Certificate",
  panel_physician_medical_exam: "Panel Physician Medical Exam (Canada)",
  mental_health_clearance: "Mental Health Clearance",
  physical_fitness_certificate: "Physical Fitness Certificate",
  visa_application_form: "Visa Application Form",
  i20_form: "I-20 Form (USA F-1)",
  ds160_confirmation: "DS-160 Confirmation (USA)",
  sevis_fee_receipt: "SEVIS I-901 Fee Receipt",
  cas_letter: "CAS Letter (UK)",
  atas_certificate: "ATAS Certificate (UK)",
  pal_tal_letter: "PAL / TAL Letter (Canada)",
  letter_of_acceptance_dli: "Letter of Acceptance from DLI (Canada)",
  biometrics_appointment_receipt: "Biometrics Appointment Receipt",
  previous_visa_copies: "Previous Visa Copies",
  visa_refusal_history: "Visa Refusal History / Explanation",
  travel_history: "Travel History",
  residence_permit: "Residence Permit",
  police_clearance_certificate: "Police Clearance Certificate",
  good_conduct_certificate: "Good Conduct Certificate",
  birth_certificate: "Birth Certificate",
  national_id_card: "National ID Card",
  family_book: "Family Book",
  marriage_certificate: "Marriage Certificate",
  name_change_affidavit: "Name Change Affidavit",
  passport_size_photo_specifications: "Passport-Size Photo (Spec-Compliant)",
  no_objection_certificate: "No Objection Certificate (NOC)",
  employer_letter: "Employer Letter",
  work_experience_certificate: "Work Experience Certificate",
  internship_certificates: "Internship Certificates",
  professional_license: "Professional License",
  business_registration: "Business Registration",
  military_status_document: "Military Status Document (Türkiye)",
  yos_score_report: "YÖS Score Report (Türkiye)",
  sat_score_report: "SAT Score Report",
  gaokao_score_report: "Gaokao Score Report (China)",
  abitur_certificate: "Abitur Certificate (Germany)",
  a_level_certificate: "A-Level Certificate (UK)",
  ib_diploma: "IB Diploma",
  olympiad_certificates: "Olympiad Certificates",
  accommodation_proof: "Accommodation Proof",
  custodian_declaration: "Custodian Declaration",
  parental_consent: "Parental Consent",
  dependents_documents: "Dependents' Documents",
  ukvi_approved_english_test: "UKVI-Approved English Test",
  statement_of_finance: "Statement of Finance",
  personal_statement: "Personal Statement",
  diversity_statement: "Diversity Statement",
  ai_usage_declaration: "AI Usage Declaration",
  gdpr_consent_form: "GDPR Consent Form",
  fraud_declaration: "Fraud Declaration",
};
type DeleteBlockedDocPayload = {
  message?: string;
  category: "documents";
  value: string;
  programs: { id: number; name: string; universityName: string; mandatory: boolean }[];
  degrees: { id: number; value: string; mandatory: boolean }[];
  totals: { programs: number; degrees: number; total: number };
};
type DeleteBlockedDegreePayload = {
  message?: string;
  category: "degree";
  value: string;
  documents: { documentType: string; mandatory: boolean; sortOrder: number }[];
  totals: { documents: number };
};
type DeleteBlockedCurrencyPayload = {
  message?: string;
  category: "currency";
  value: string;
  usage: { programs: number; commissions: number; serviceFees: number; total: number };
};
type DeleteBlockedPayload = DeleteBlockedDocPayload | DeleteBlockedDegreePayload | DeleteBlockedCurrencyPayload;

function OptionsTab() {
  const { lang: uiLanguage } = useUiLanguage();
  const { label } = useCatalogFilterLanguage();
  const { t } = useI18n();
  const { toast } = useToast();
  const [activeCategory, setActiveCategory] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get("optionCategory");
    return OPTIONS_PANEL_CATEGORIES.some((category) => category.key === requested)
      ? requested!
      : OPTIONS_PANEL_CATEGORIES[0].key;
  });
  const [editItem, setEditItem] = useState<CatalogOption | null>(null);
  const [newValue, setNewValue] = useState("");
  const [addMode, setAddMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [docsForOption, setDocsForOption] = useState<CatalogOption | null>(null);
  const [docMetaItem, setDocMetaItem] = useState<CatalogOption | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CatalogOption | null>(null);
  const [deleteBlocked, setDeleteBlocked] = useState<DeleteBlockedPayload | null>(null);
  const [orphanModalOpen, setOrphanModalOpen] = useState(false);
  const [optionFilters, setOptionFilters] = useState<CatalogFilterValues>({});
  const qc = useQueryClient();

  const { data: optionsResp, isLoading } = useQuery({
    queryKey: ["catalog-options"],
    queryFn: () => api("/api/catalog-options"),
  });

  const grouped: Record<string, CatalogOption[]> = (optionsResp as any)?.grouped || {};
  const items = grouped[activeCategory] || [];
  const optionSearch = (optionFilters.search ?? "").toLocaleLowerCase(uiLanguage);
  const visibleItems = items.filter(item => {
    if (optionFilters.activity && item.isActive !== (optionFilters.activity === "active")) return false;
    return !optionSearch || [item.value, item.metadata?.label].some(value =>
      typeof value === "string" && value.toLocaleLowerCase(uiLanguage).includes(optionSearch));
  }).sort((a, b) => optionFilters.order === "name"
    ? a.value.localeCompare(b.value, uiLanguage)
    : a.sortOrder - b.sortOrder);
  const catMeta = OPTIONS_PANEL_CATEGORIES.find(c => c.key === activeCategory)!;
  const optionTitle = (category: (typeof OPTIONS_PANEL_CATEGORIES)[number]) =>
    category.key === "academic_exams" ? label("Academic exams", "Akademik sınavlar") : t(category.labelKey);
  const catLabel = optionTitle(catMeta);
  const isPublicCatalog = activeCategory === "public_catalog";
  const isWeather = activeCategory === "weather";
  const optionFilterPanel = <CatalogFilterPanel key={activeCategory} values={optionFilters} onApply={setOptionFilters} fields={[
    { key: "search", label: label("Search options", "Seçeneklerde ara") },
    { key: "activity", label: label("Status", "Durum"), options: [
      { value: "active", label: t("common.active") }, { value: "inactive", label: t("common.inactive") },
    ] },
    { key: "order", label: label("Order", "Sıralama"), emptyLabel: label("Catalogue order", "Katalog sırası"), options: [
      { value: "name", label: label("Name (A–Z)", "Ada göre (A–Z)") },
    ] },
  ]} />;

  async function handleAdd() {
    const trimmed = newValue.trim();
    if (!trimmed) return;
    const duplicate = items.some(o => o.value.trim().toLowerCase() === trimmed.toLowerCase());
    if (duplicate) {
      toast({ title: t("catalogPage.duplicateValue"), description: t("catalogPage.duplicateValueDesc", { value: trimmed, category: catLabel }), variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const created: any = await api("/api/catalog-options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: activeCategory, value: trimmed, sortOrder: items.length + 1 }),
      });
      setNewValue("");
      setAddMode(false);
      qc.invalidateQueries({ queryKey: ["catalog-options"] });
      qc.invalidateQueries({ queryKey: ["catalog-options", "degree"] });
      if (activeCategory === "university_type") invalidateUniversityCatalog(qc);
      toast({ title: t("catalogPage.added"), description: t("catalogPage.addedDesc", { value: trimmed, category: catLabel }) });
    } catch (err: any) {
      toast({ title: t("catalogPage.addFailed"), description: err?.message || t("catalogPage.tryAgain"), variant: "destructive" });
    }
    setSaving(false);
  }

  async function handleUpdate(item: CatalogOption, updates: Partial<CatalogOption>) {
    try {
      await api(`/api/catalog-options/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      qc.invalidateQueries({ queryKey: ["catalog-options"] });
      if (item.category === "university_type") invalidateUniversityCatalog(qc);
      setEditItem(null);
      toast({ title: t("common.saved"), description: t("catalogPage.optionUpdated", { category: catLabel }) });
    } catch (err: any) {
      toast({ title: t("catalogPage.updateFailed"), description: err?.message || t("catalogPage.tryAgain"), variant: "destructive" });
    }
  }

  async function handleDelete(item: CatalogOption) {
    // We bypass the throw-on-error `api()` helper so we can inspect the
    // structured 409 payload the backend returns when a delete is blocked
    // by existing program/degree references.
    try {
      const r = await apiFetch(`/api/catalog-options/${item.id}`, { method: "DELETE" });
      if (r.status === 409) {
        const body = await r.json().catch(() => null) as DeleteBlockedPayload | null;
        if (body && (body.category === "documents" || body.category === "degree" || body.category === "currency")) {
          setDeleteBlocked(body);
          setConfirmDelete(null);
          return;
        }
        toast({ title: t("catalogPage.couldNotDelete"), description: t("catalogPage.recordInUse"), variant: "destructive" });
        return;
      }
      if (!r.ok) {
        const text = await r.text().catch(() => "");
        throw new Error(text || `HTTP ${r.status}`);
      }
      qc.invalidateQueries({ queryKey: ["catalog-options"] });
      if (item.category === "university_type") invalidateUniversityCatalog(qc);
      qc.invalidateQueries({ queryKey: ["catalog-orphans"] });
      qc.invalidateQueries({ queryKey: ["document-type-catalog"] });
      setConfirmDelete(null);
      toast({ title: t("catalogPage.deleted"), description: t("catalogPage.removedFromList", { category: catLabel }) });
    } catch (err: any) {
      toast({ title: t("catalogPage.deleteFailed"), description: err?.message || t("catalogPage.tryAgain"), variant: "destructive" });
    }
  }

  if (isLoading) return <div className="flex items-center justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>;

  return (
    <>
    <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)]">
      {isWeather && <div className="md:hidden">
        <CatalogFilterSelect label={t("adminCatalog.optionsTitle")} value={activeCategory}
          onChange={value => { setActiveCategory(value); setAddMode(false); setEditItem(null); }}
          options={OPTIONS_PANEL_CATEGORIES.map(cat => ({ value: cat.key, label: optionTitle(cat) }))} />
      </div>}
      <div className={cn("space-y-1", isWeather && "hidden md:block")}>
        {OPTIONS_PANEL_CATEGORIES.map(cat => (
          <button
            key={cat.key}
            onClick={() => { setActiveCategory(cat.key); setAddMode(false); setEditItem(null); }}
            className={`w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${cat.key === "public_catalog" ? "mt-3 border-t pt-4" : ""} ${activeCategory === cat.key ? "bg-primary/10 text-primary" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
          >
            {optionTitle(cat)}
            {!['public_catalog', 'weather'].includes(cat.key) && (
              <span className="ml-2 text-xs opacity-60">({(grouped[cat.key] || []).length})</span>
            )}
          </button>
        ))}
      </div>

      {activeCategory === "grading_systems" || activeCategory === "exams" || activeCategory === "academic_exams" ? (
        <div className="min-w-0 space-y-3">
          {optionFilterPanel}
          {activeCategory === "grading_systems" ? <GradeCatalogPanel visibleIds={visibleItems.map(item => item.id)} />
            : <ExamCatalogPanel key={activeCategory} category={activeCategory} visibleIds={visibleItems.map(item => item.id)} />}
        </div>
      ) : isPublicCatalog || isWeather ? (
        <div className="min-w-0 rounded-lg border p-3 sm:p-4">
          <div className="mb-4 border-b pb-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              {isWeather ? <RefreshCw className="h-4 w-4 text-primary" /> : <Eye className="h-4 w-4 text-primary" />}
              {catLabel}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">{t(catMeta.descKey)}</p>
          </div>
          {isWeather ? <WeatherOptionsPanel /> : <PublicCatalogSettingsTab />}
        </div>
      ) : (
      <div className="border rounded-lg">
        <div className="flex items-center justify-between px-4 py-3 border-b bg-muted/30">
            <div>
            <h3 className="text-sm font-semibold">{catLabel}</h3>
            <p className="text-xs text-muted-foreground">{t(catMeta.descKey)}</p>
          </div>
          <div className="flex items-center gap-2">
            {activeCategory === "documents" && (
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    const r = await apiFetch("/api/programs/import-template");
                    if (!r.ok) {
                      const txt = await r.text().catch(() => "");
                      throw new Error(txt || `HTTP ${r.status}`);
                    }
                    const blob = await r.blob();
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `programs_template_${new Date().toISOString().slice(0, 10)}.xlsx`;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    URL.revokeObjectURL(url);
                    toast({ title: t("catalogPage.templateDownloaded"), description: t("catalogPage.templateReady") });
                  } catch (err: any) {
                    toast({
                      title: t("catalogPage.templateDownloadFailed"),
                      description: err?.message || t("catalogPage.tryAgain"),
                      variant: "destructive",
                    });
                  }
                }}
              >
                <Download className="w-4 h-4 mr-1" /> {t("catalogPage.downloadProgramTemplate")}
              </Button>
            )}
            <Button size="sm" onClick={() => { setAddMode(true); setNewValue(""); }} disabled={addMode}>
              <Plus className="w-4 h-4 mr-1" /> {t("common.add")}
            </Button>
          </div>
        </div>

        {addMode && (
          <div className="flex items-center gap-2 px-4 py-3 border-b bg-green-50/50">
            <Input
              autoFocus
              value={newValue}
              onChange={e => setNewValue(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleAdd(); if (e.key === "Escape") setAddMode(false); }}
              placeholder={t("catalogPage.enterNewValue", { category: catLabel.toLowerCase() })}
              className="flex-1"
            />
            <Button size="sm" onClick={handleAdd} disabled={saving || !newValue.trim()}>
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAddMode(false)}>
              <X className="w-4 h-4" />
            </Button>
          </div>
        )}

        <div className="p-3">{optionFilterPanel}</div>
        <div className="divide-y">
          {visibleItems.length === 0 && !addMode && (
            <p className="text-center text-muted-foreground text-sm py-8">
              {items.length ? label("No options match these filters", "Filtrelerle eşleşen seçenek yok") : t("catalogPage.noOptionsYet")}
            </p>
          )}
          {visibleItems.map((item, idx) => {
            const isDoc = activeCategory === "documents";
            const docLabel = isDoc ? (item.metadata?.label || item.value) : item.value;
            const docIcon = isDoc ? (item.metadata?.icon || "📄") : null;
            const docAccept = isDoc ? (item.metadata?.accept || ".pdf,.jpg,.jpeg,.png") : null;
            return (
            <div key={item.id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/30 group">
              <span className="text-xs text-muted-foreground w-6 text-center">{idx + 1}</span>
              {isDoc && docIcon && <span className="text-lg leading-none w-6 text-center shrink-0">{docIcon}</span>}
              {editItem?.id === item.id ? (
                <Input
                  autoFocus
                  className="flex-1 h-8"
                  value={editItem.value}
                  onChange={e => setEditItem({ ...editItem, value: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === "Enter") handleUpdate(item, { value: editItem.value });
                    if (e.key === "Escape") setEditItem(null);
                  }}
                />
              ) : (
                <span className={`flex-1 text-sm ${!item.isActive ? "line-through text-muted-foreground" : ""}`}>
                  {docLabel}
                  {isDoc && docLabel !== item.value && (
                    <span className="ml-2 text-[10px] text-muted-foreground font-mono">{item.value}</span>
                  )}
                </span>
              )}
              {isDoc && docAccept && (
                <Badge variant="outline" className="text-[10px] font-mono text-muted-foreground">{docAccept}</Badge>
              )}
              {!item.isActive && <Badge variant="outline" className="text-[10px] bg-muted">{t("common.inactive")}</Badge>}
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                {editItem?.id === item.id ? (
                  <>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => handleUpdate(item, { value: editItem.value })}><Check className="w-3.5 h-3.5 text-green-600" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditItem(null)}><X className="w-3.5 h-3.5" /></Button>
                  </>
                ) : (
                  <>
                    {activeCategory === "degree" && (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1" onClick={() => setDocsForOption(item)}>
                        <FileText className="w-3.5 h-3.5" /> {t("catalogPage.documents")}
                      </Button>
                    )}
                    {isDoc && (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1" onClick={() => setDocMetaItem(item)}>
                        <Settings2 className="w-3.5 h-3.5" /> {t("catalogPage.meta")}
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditItem({ ...item })}><Pencil className="w-3.5 h-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => handleUpdate(item, { isActive: !item.isActive })}>
                      {item.isActive ? <Lock className="w-3.5 h-3.5 text-orange-500" /> : <Check className="w-3.5 h-3.5 text-green-600" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setConfirmDelete(item)}><Trash2 className="w-3.5 h-3.5 text-destructive" /></Button>
                  </>
                )}
              </div>
            </div>
            );
          })}
        </div>
      </div>
      )}
    </div>
    {docsForOption && (
      <DegreeDocsDialog option={docsForOption} onClose={() => setDocsForOption(null)} />
    )}
    {docMetaItem && (
      <DocumentMetaDialog option={docMetaItem} onClose={() => setDocMetaItem(null)} />
    )}
    {activeCategory === "documents" && (
      <OrphanDocumentsCard
        open={orphanModalOpen}
        setOpen={setOrphanModalOpen}
      />
    )}
    <DeleteCatalogOptionDialog
      item={confirmDelete}
      onCancel={() => setConfirmDelete(null)}
      onConfirm={() => confirmDelete && handleDelete(confirmDelete)}
    />
    <DeleteBlockedDialog payload={deleteBlocked} onClose={() => setDeleteBlocked(null)} />
    </>
  );
}

function DeleteCatalogOptionDialog({ item, onCancel, onConfirm }: {
  item: CatalogOption | null; onCancel: () => void; onConfirm: () => void;
}) {
  const { t } = useI18n();
  const isDoc = item?.category === "documents";
  const isDegree = item?.category === "degree";
  const label = isDoc ? t("catalogPage.docTypeAccusative") : isDegree ? t("catalogPage.degreeAccusative") : t("catalogPage.optionAccusative");
  // Proactive usage preview: only fetched when the option is documents/degree
  // (the only two categories that can be blocked server-side). Saves the
  // admin from clicking Delete just to learn it's in use.
  const { data: usage, isLoading: usageLoading } = useQuery<{
    totals?: { total?: number; programs?: number; degrees?: number; documents?: number };
  }>({
    queryKey: ["catalog-options", item?.id, "usage"],
    queryFn: () => api(`/api/catalog-options/${item!.id}/usage`),
    enabled: !!item && (isDoc || isDegree),
    staleTime: 0,
  });
  const blockedCount = isDoc
    ? (usage?.totals?.total ?? 0)
    : isDegree
      ? (usage?.totals?.documents ?? 0)
      : 0;
  const willBeBlocked = (isDoc || isDegree) && blockedCount > 0;
  return (
    <Dialog open={item !== null} onOpenChange={o => !o && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{t("catalogPage.deleteConfirmation")}</DialogTitle></DialogHeader>
        <div className="text-sm text-muted-foreground space-y-2">
          <p>{t("catalogPage.confirmDeleteOption", { value: item?.value ?? "", label })}</p>
          {(isDoc || isDegree) && (
            usageLoading ? (
              <p className="text-xs flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> {t("catalogPage.checkingUsage")}</p>
            ) : willBeBlocked ? (
              <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" /> {isDoc ? t("catalogPage.recordUsedInPrograms", { programs: usage?.totals?.programs ?? 0, degrees: usage?.totals?.degrees ?? 0 }) : t("catalogPage.recordUsedInDocs", { count: blockedCount })}
                </div>
                <p className="mt-1">{t("catalogPage.deleteWillBeBlocked")}</p>
              </div>
            ) : (
              <p className="text-xs">{t("catalogPage.noActiveUsage")}</p>
            )
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button variant="destructive" onClick={onConfirm} disabled={usageLoading}>{t("common.delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteBlockedDialog({ payload, onClose }: {
  payload: DeleteBlockedPayload | null; onClose: () => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  return (
    <Dialog open={payload !== null} onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-500" />
            {t("catalogPage.deleteBlocked")}
          </DialogTitle>
        </DialogHeader>
        {payload && (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              {payload.message || t("catalogPage.deleteBlockedDefault")}
            </p>
            <p>
              <span className="text-muted-foreground">{t("catalogPage.keyLabel")}</span>{" "}
              <code className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded">{payload.value}</code>
            </p>
            {payload.category === "documents" && (
              <>
                {payload.programs.length > 0 && (
                  <div>
                    <p className="font-medium mb-1.5">{t("catalogPage.programsCount", { n: payload.programs.length })}</p>
                    <div className="max-h-48 overflow-auto rounded border bg-muted/30 divide-y">
                      {payload.programs.slice(0, 50).map(p => (
                        <a
                          key={p.id}
                          href={`/admin/programs?focus=${p.id}`}
                          className="flex items-center justify-between px-3 py-1.5 text-xs hover:bg-muted/60"
                          title={t("catalogPage.goToProgram")}
                        >
                          <span className="truncate text-blue-600 hover:underline">
                            <span className="text-muted-foreground">{p.universityName}</span> — {p.name}
                          </span>
                          <Badge variant={p.mandatory ? "default" : "secondary"} className="ml-2 shrink-0 text-[10px]">
                            {p.mandatory ? t("catalogPage.badgeMandatory") : t("catalogPage.badgeOptional")}
                          </Badge>
                        </a>
                      ))}
                      {payload.programs.length > 50 && (
                        <div className="px-3 py-1.5 text-[10px] text-muted-foreground italic">
                          {t("catalogPage.moreProgramsCount", { n: payload.programs.length - 50 })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {payload.degrees.length > 0 && (
                  <div>
                    <p className="font-medium mb-1.5">{t("catalogPage.academicDegreesCount", { n: payload.degrees.length })}</p>
                    <div className="rounded border bg-muted/30 divide-y">
                      {payload.degrees.map(d => (
                        <a
                          key={d.id}
                          href={`/admin/catalog?tab=options&category=degree&focus=${d.id}`}
                          className="flex items-center justify-between px-3 py-1.5 text-xs hover:bg-muted/60"
                          title={t("catalogPage.goToDegree")}
                        >
                          <span className="text-blue-600 hover:underline">{d.value}</span>
                          <Badge variant={d.mandatory ? "default" : "secondary"} className="text-[10px]">
                            {d.mandatory ? t("catalogPage.badgeMandatory") : t("catalogPage.badgeOptional")}
                          </Badge>
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
            {payload.category === "currency" && (
              <div>
                <p className="font-medium mb-1.5">{t("catalogPage.usageLocationsCount", { n: payload.usage.total })}</p>
                <div className="rounded border bg-muted/30 divide-y">
                  {payload.usage.programs > 0 && (
                    <div className="flex items-center justify-between px-3 py-1.5 text-xs">
                      <span>{t("catalogPage.usagePrograms")}</span>
                      <Badge variant="secondary" className="text-[10px]">{payload.usage.programs}</Badge>
                    </div>
                  )}
                  {payload.usage.commissions > 0 && (
                    <div className="flex items-center justify-between px-3 py-1.5 text-xs">
                      <span>{t("catalogPage.usageCommissions")}</span>
                      <Badge variant="secondary" className="text-[10px]">{payload.usage.commissions}</Badge>
                    </div>
                  )}
                  {payload.usage.serviceFees > 0 && (
                    <div className="flex items-center justify-between px-3 py-1.5 text-xs">
                      <span>{t("catalogPage.usageServiceFees")}</span>
                      <Badge variant="secondary" className="text-[10px]">{payload.usage.serviceFees}</Badge>
                    </div>
                  )}
                </div>
              </div>
            )}
            {payload.category === "degree" && (
              <div>
                <p className="font-medium mb-1.5">{t("catalogPage.docReqsForDegreeCount", { n: payload.documents.length })}</p>
                <div className="max-h-48 overflow-auto rounded border bg-muted/30 divide-y">
                  {payload.documents.map(d => (
                    <div key={d.documentType} className="flex items-center justify-between px-3 py-1.5 text-xs">
                      <code className="font-mono">{d.documentType}</code>
                      <Badge variant={d.mandatory ? "default" : "secondary"} className="text-[10px]">
                        {d.mandatory ? t("catalogPage.badgeMandatory") : t("catalogPage.badgeOptional")}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p className="text-xs text-muted-foreground border-t pt-3">
              {t("catalogPage.removeFromAboveToDelete")}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("common.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type OrphanRow = { documentType: string; programCount: number; degreeCount: number; total: number };

function OrphanDocumentsCard({ open, setOpen }: { open: boolean; setOpen: (o: boolean) => void }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<{ orphans: OrphanRow[] }>({
    queryKey: ["catalog-orphans", "documents"],
    queryFn: () => api("/api/catalog-options/orphans?category=documents"),
  });
  const orphans = data?.orphans || [];
  const [busy, setBusy] = useState<string | null>(null);

  async function act(documentType: string, action: "delete_refs" | "restore_to_catalog") {
    setBusy(documentType);
    try {
      const res = await api("/api/catalog-options/orphans/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentType, action }),
      });
      qc.invalidateQueries({ queryKey: ["catalog-orphans"] });
      qc.invalidateQueries({ queryKey: ["catalog-options"] });
      qc.invalidateQueries({ queryKey: ["document-type-catalog"] });
      if (action === "delete_refs") {
        toast({ title: t("catalogPage.orphanRefsCleared"), description: t("catalogPage.orphanRefsClearedDesc", { dt: documentType, n: res?.removed ?? 0 }) });
      } else {
        toast({ title: t("catalogPage.orphanRestored"), description: t("catalogPage.orphanRestoredDesc", { dt: documentType }) });
      }
    } catch (err: any) {
      toast({ title: t("catalogPage.operationFailed"), description: err?.message || t("catalogPage.tryAgain"), variant: "destructive" });
    }
    setBusy(null);
  }

  return (
    <>
      {orphans.length > 0 && (
        <div className="md:col-span-2 -mt-2">
          <div className="flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm">
            <div className="flex items-center gap-2 text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              <span><strong>{orphans.length}</strong> {t("catalogPage.orphanBannerText")}</span>
            </div>
            <Button size="sm" variant="outline" className="border-amber-400 text-amber-900 hover:bg-amber-100" onClick={() => setOpen(true)}>
              {t("catalogPage.review")}
            </Button>
          </div>
        </div>
      )}
      <Dialog open={open} onOpenChange={o => !o && setOpen(false)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              {t("catalogPage.orphanTitle")}
            </DialogTitle>
            <p className="text-xs text-muted-foreground">
              {t("catalogPage.orphanDesc")}
            </p>
          </DialogHeader>
          {isLoading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : orphans.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground py-8">{t("catalogPage.noOrphans")}</p>
          ) : (
            <div className="rounded-lg border divide-y max-h-[60vh] overflow-auto">
              {orphans.map(o => (
                <div key={o.documentType} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <code className="flex-1 font-mono text-xs truncate">{o.documentType}</code>
                  <Badge variant="outline" className="text-[10px]">
                    {t("catalogPage.orphanUsage", { p: o.programCount, d: o.degreeCount })}
                  </Badge>
                  <Button
                    size="sm" variant="outline" className="h-7 text-xs"
                    disabled={busy === o.documentType}
                    onClick={() => act(o.documentType, "restore_to_catalog")}
                  >
                    {t("catalogPage.addToCatalog")}
                  </Button>
                  <Button
                    size="sm" variant="destructive" className="h-7 text-xs"
                    disabled={busy === o.documentType}
                    onClick={() => act(o.documentType, "delete_refs")}
                  >
                    {busy === o.documentType ? <Loader2 className="h-3 w-3 animate-spin" /> : t("catalogPage.deleteRefs")}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{t("common.close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DocumentMetaDialog({ option, onClose }: { option: CatalogOption; onClose: () => void }) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const md = option.metadata || {};
  const [label, setLabel] = useState<string>(typeof md.label === "string" ? md.label : "");
  const [icon, setIcon] = useState<string>(typeof md.icon === "string" ? md.icon : "📄");
  const [accept, setAccept] = useState<string>(typeof md.accept === "string" ? md.accept : ".pdf,.jpg,.jpeg,.png");
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      await api(`/api/catalog-options/${option.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metadata: { label: label.trim() || option.value, icon: icon.trim() || "📄", accept: accept.trim() || ".pdf,.jpg,.jpeg,.png" } }),
      });
      qc.invalidateQueries({ queryKey: ["catalog-options"] });
      qc.invalidateQueries({ queryKey: ["document-type-catalog"] });
      toast({ title: t("catalogPage.metaSaved"), description: t("catalogPage.metaSavedDesc") });
      onClose();
    } catch (err: any) {
      toast({ title: t("catalogPage.metaSaveFailed"), description: err?.message || t("catalogPage.tryAgain"), variant: "destructive" });
    }
    setSaving(false);
  }
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("catalogPage.docMetaTitle", { value: option.value })}</DialogTitle>
          <p className="text-xs text-muted-foreground">{t("catalogPage.docMetaDesc")}</p>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div>
            <Label className="text-xs">{t("catalogPage.displayNameLabel")}</Label>
            <Input value={label} onChange={e => setLabel(e.target.value)} placeholder={t("catalogPage.egPassport")} className="h-9 text-sm" />
          </div>
          <div>
            <Label className="text-xs">{t("catalogPage.iconEmojiLabel")}</Label>
            <Input value={icon} onChange={e => setIcon(e.target.value)} maxLength={4} placeholder="📄" className="h-9 text-sm w-20" />
          </div>
          <div>
            <Label className="text-xs">{t("catalogPage.acceptedExtensionsLabel")}</Label>
            <Input value={accept} onChange={e => setAccept(e.target.value)} placeholder={translateUi(uiLanguage, ".pdf,.jpg,.jpeg,.png")} className="h-9 text-sm font-mono" />
            <p className="text-[10px] text-muted-foreground mt-1">{t("catalogPage.extensionsHint")}</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
          <Button onClick={save} disabled={saving}>{saving ? t("common.saving") : t("common.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DegreeDocsDialog({ option, onClose }: { option: CatalogOption; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t("catalogPage.requiredDocsTitle", { value: option.value })}</DialogTitle>
          <p className="text-xs text-muted-foreground">
            {t("catalogPage.degreeDocsHelp")}
          </p>
        </DialogHeader>
        <DegreeDocsEditor option={option} onSaved={onClose} variant="dialog" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("common.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DegreeDocsEditor({ option, onSaved, variant = "inline" }: { option: CatalogOption; onSaved?: () => void; variant?: "inline" | "dialog" }) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [docReqs, setDocReqs] = useState<Record<string, "none" | "optional" | "mandatory">>({});
  const [order, setOrder] = useState<string[]>([]);
  const [docSearch, setDocSearch] = useState("");
  const [saving, setSaving] = useState(false);
  // Pull the master document catalog (admin-managed). Falls back to the
  // hardcoded PROGRAM_DOC_TYPE_KEYS / DEGREE_DOC_TYPE_LABELS only if the
  // catalog API returns nothing.
  const { data: docCatalog } = useDocumentTypeCatalog();
  const catalogKeys = useMemo(() => {
    if (docCatalog && Object.keys(docCatalog).length > 0) return Object.keys(docCatalog);
    return PROGRAM_DOC_TYPE_KEYS;
  }, [docCatalog]);
  const labelFor = (dt: string) =>
    docCatalog?.[dt]?.label ?? DEGREE_DOC_TYPE_LABELS[dt] ?? dt;

  const { data: existing, isLoading } = useQuery<{ documentType: string; mandatory: boolean; sortOrder: number }[]>({
    queryKey: ["catalog-option-doc-reqs", option.id],
    queryFn: () => api(`/api/catalog-options/${option.id}/document-requirements`),
  });

  useEffect(() => {
    if (!existing) return;
    const next: Record<string, "none" | "optional" | "mandatory"> = {};
    const sorted = [...existing].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const r of sorted) next[r.documentType] = r.mandatory ? "mandatory" : "optional";
    setDocReqs(next);
    setOrder(sorted.map(r => r.documentType));
  }, [existing]);

  function setLevel(dt: string, opt: "none" | "optional" | "mandatory") {
    setDocReqs(prev => ({ ...prev, [dt]: opt }));
    setOrder(prev => {
      const inList = prev.includes(dt);
      if (opt === "none") return inList ? prev.filter(x => x !== dt) : prev;
      return inList ? prev : [...prev, dt];
    });
  }

  function move(dt: string, dir: -1 | 1) {
    setOrder(prev => {
      const i = prev.indexOf(dt);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  async function handleSave() {
    setSaving(true);
    try {
      const ordered = order
        .filter(dt => (docReqs[dt] ?? "none") !== "none")
        .map((dt, idx) => ({ documentType: dt, mandatory: docReqs[dt] === "mandatory", sortOrder: idx }));
      await api(`/api/catalog-options/${option.id}/document-requirements`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requirements: ordered }),
      });
      qc.invalidateQueries({ queryKey: ["catalog-option-doc-reqs", option.id] });
      qc.invalidateQueries({ queryKey: ["degree-doc-reqs", option.value] });
      toast({ title: t("catalogPage.docReqsSaved"), description: t("catalogPage.docReqsSavedDesc", { value: option.value }) });
      onSaved?.();
    } catch (err: any) {
      toast({ title: t("catalogPage.docReqsSaveFailed"), description: err?.message || t("catalogPage.tryAgain"), variant: "destructive" });
    }
    setSaving(false);
  }

  const matchesSearch = (dt: string) => {
    if (!docSearch.trim()) return true;
    const q = docSearch.toLowerCase();
    return dt.toLowerCase().includes(q) || labelFor(dt).toLowerCase().includes(q);
  };

  const selectedKeys = order.filter(dt => (docReqs[dt] ?? "none") !== "none" && matchesSearch(dt));
  const selectedSet = new Set(order.filter(dt => (docReqs[dt] ?? "none") !== "none"));
  const availableKeys = catalogKeys.filter(dt => !selectedSet.has(dt) && matchesSearch(dt));

  const [dragKey, setDragKey] = useState<string | null>(null);

  function moveTo(dt: string, targetDt: string) {
    setOrder(prev => {
      const from = prev.indexOf(dt);
      const to = prev.indexOf(targetDt);
      if (from < 0 || to < 0 || from === to) return prev;
      const next = [...prev];
      const [removed] = next.splice(from, 1);
      next.splice(to, 0, removed);
      return next;
    });
  }

  return (
    <div className={cn("flex flex-col gap-3 min-h-0", variant === "dialog" ? "flex-1 overflow-hidden" : "flex-1 overflow-hidden")}>
      {variant === "inline" && (
        <div className="flex items-center justify-between gap-3 pb-2 border-b">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold truncate">{t("catalogPage.docsForDegreeTitle", { value: option.value })}</h3>
            <p className="text-[11px] text-muted-foreground">
              {t("catalogPage.docsForDegreeDesc")}
            </p>
          </div>
          <Button size="sm" onClick={handleSave} disabled={saving || isLoading}>
            {saving ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Check className="w-4 h-4 mr-1" />}
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      )}
      {isLoading ? (
        <div className="flex items-center justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="flex-1 overflow-hidden flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                <strong className="text-foreground">{selectedSet.size}</strong> {t("catalogPage.selectedDocsLabel")}
              </span>
            </div>
            <Input
              value={docSearch}
              onChange={e => setDocSearch(e.target.value)}
              placeholder={t("catalogPage.searchDocs")}
              className="h-8 text-xs"
            />

            <div className="flex-1 overflow-y-auto flex flex-col gap-3">
              {/* Selected (ordered) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-foreground">
                    {t("catalogPage.selectedDocsOrder", { n: selectedKeys.length })}
                  </p>
                  <p className="text-[10px] text-muted-foreground">{t("catalogPage.dragHint1")} <GripVertical className="inline h-3 w-3" /> {t("catalogPage.dragHint2")}</p>
                </div>
                <div className="rounded-lg border-2 border-dashed border-primary/30 bg-primary/5 min-h-[60px] divide-y divide-border">
                  {selectedKeys.length === 0 ? (
                    <div className="text-[11px] text-muted-foreground text-center py-4 px-3">
                      {t("catalogPage.noDocsAddedYet")}
                    </div>
                  ) : selectedKeys.map((dt, i) => (
                    <div
                      key={dt}
                      draggable
                      onDragStart={() => setDragKey(dt)}
                      onDragOver={(e) => { e.preventDefault(); }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragKey && dragKey !== dt) moveTo(dragKey, dt);
                        setDragKey(null);
                      }}
                      onDragEnd={() => setDragKey(null)}
                      className={cn(
                        "flex items-center gap-2 px-2 py-1.5 bg-background hover:bg-muted/30 transition-colors",
                        dragKey === dt && "opacity-40"
                      )}
                    >
                      <GripVertical className="h-4 w-4 text-muted-foreground cursor-grab shrink-0" />
                      <span className="inline-block w-6 text-[11px] font-semibold text-muted-foreground tabular-nums shrink-0">{i + 1}.</span>
                      <span className="flex-1 text-xs break-words">{labelFor(dt)}</span>
                      <button
                        type="button"
                        onClick={() => setLevel(dt, docReqs[dt] === "mandatory" ? "optional" : "mandatory")}
                        title={docReqs[dt] === "mandatory" ? t("catalogPage.badgeOptional") : t("catalogPage.badgeMandatory")}
                        className={cn(
                          "shrink-0 px-2 py-0.5 text-[11px] rounded-full border font-medium transition-colors",
                          docReqs[dt] === "mandatory"
                            ? "bg-red-50 text-red-600 border-red-200 hover:bg-red-100 dark:bg-red-950 dark:text-red-400 dark:border-red-800"
                            : "bg-muted text-muted-foreground border-border hover:bg-primary/10 hover:text-primary hover:border-primary/30"
                        )}
                      >
                        {docReqs[dt] === "mandatory" ? t("catalogPage.badgeMandatory") : t("catalogPage.badgeOptional")}
                      </button>
                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => move(dt, -1)}
                          disabled={i === 0}
                          className="h-4 w-6 rounded hover:bg-primary/20 disabled:opacity-20 disabled:cursor-not-allowed flex items-center justify-center"
                          title={t("catalogPage.moveUp")}
                        ><ArrowUp className="h-3 w-3" /></button>
                        <button
                          type="button"
                          onClick={() => move(dt, 1)}
                          disabled={i === selectedKeys.length - 1}
                          className="h-4 w-6 rounded hover:bg-primary/20 disabled:opacity-20 disabled:cursor-not-allowed flex items-center justify-center"
                          title={t("catalogPage.moveDown")}
                        ><ArrowDown className="h-3 w-3" /></button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLevel(dt, "none")}
                        className="shrink-0 px-2 py-0.5 text-[11px] rounded border bg-background hover:bg-destructive/10 hover:text-destructive hover:border-destructive/40 text-muted-foreground transition-colors"
                      >{t("catalogPage.removeAction")}</button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Available */}
              {availableKeys.length > 0 && (
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                    {t("catalogPage.availableCount", { n: availableKeys.length })}
                  </p>
                  <div className="rounded-lg border bg-background divide-y divide-border">
                    {availableKeys.map(dt => (
                      <div key={dt} className="flex items-center gap-2 px-2 py-1.5 hover:bg-muted/30">
                        <span className="flex-1 text-xs text-muted-foreground break-words">{labelFor(dt)}</span>
                        <button
                          type="button"
                          onClick={() => setLevel(dt, "optional")}
                          className="shrink-0 px-2 py-0.5 text-[11px] rounded border bg-background hover:bg-primary/10 hover:text-primary hover:border-primary/40 text-muted-foreground transition-colors"
                        >{t("catalogPage.addShort")}</button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedKeys.length === 0 && availableKeys.length === 0 && (
                <div className="text-center text-muted-foreground py-6 text-xs">{t("catalogPage.noDocsMatch", { q: docSearch })}</div>
              )}
            </div>
          </div>
      )}
      {variant === "dialog" && !isLoading && (
        <div className="flex justify-end pt-2 border-t">
          <Button onClick={handleSave} disabled={saving}>{saving ? t("common.saving") : t("common.save")}</Button>
        </div>
      )}
    </div>
  );
}

type WeatherIntegration = {
  isEnabled: boolean;
  keyConfigured: boolean;
  automaticSyncEnabled: boolean;
  batchSize: number;
  updatedAt: string | null;
};

type WeatherStatus = {
  scheduler?: { requested: boolean; running: boolean; startedAt: string | null; nextRunAt: string | null };
  integration: {
    source: "database" | "environment" | "none";
    keyConfigured: boolean;
    integrationEnabled: boolean;
    liveIntegrationsAllowed: boolean;
    automaticSyncRequested: boolean;
    automaticSyncEnabled: boolean;
    batchSize: number;
    refreshIntervalHours: number;
    automaticSyncTimeZone: "Europe/Istanbul";
    automaticSyncLocalTime: "00:05";
    automaticSyncMaxBatches: number;
  };
  nextAutomaticRunAt: string | null;
  continuationNextRunAt: string | null;
  inventory: { eligible: number; coordinatesReady: number; missingCoordinates: number; fresh: number; due: number; failed: number };
  quota: {
    limit: number;
    used: number;
    remaining: number;
    windowMinutes: number;
    resetsAt: string | null;
    fullyResetsAt: string | null;
  };
  latestRun: null | {
    status: string;
    requested: number;
    refreshed: number;
    failed: number;
    startedAt: string;
    finishedAt: string | null;
  };
};

type WeatherCityRow = {
  cityId: number;
  cityName: string;
  countryName: string;
  countryCode: string;
  latitude: number | null;
  longitude: number | null;
  conditionGroup: string | null;
  description: string | null;
  temperatureC: number | null;
  fetchedAt: string | null;
  staleAfter: string | null;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  consecutiveFailures: number | null;
  status: "fresh" | "due" | "never_synced" | "missing_coordinates" | "failed" | "stale_error";
};

function WeatherOptionsPanel() {
  const { t } = useI18n();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [automaticSyncEnabled, setAutomaticSyncEnabled] = useState(false);
  const [batchSize, setBatchSize] = useState(45);
  const [citySearch, setCitySearch] = useState("");
  const [cityStatus, setCityStatus] = useState("all");
  const [cityPage, setCityPage] = useState(1);

  const loadWeatherApi = useCallback(async (url: string) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    try {
      return await api(url, { signal: controller.signal });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new Error(t("adminCatalog.weatherLoadTimeout"));
      }
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  }, [t]);

  const integrationQuery = useQuery<WeatherIntegration>({
    queryKey: ["catalog-weather-settings"],
    queryFn: () => loadWeatherApi("/api/catalog/weather/settings"),
    retry: false,
  });
  const statusQuery = useQuery<WeatherStatus>({
    queryKey: ["catalog-weather-status"],
    queryFn: () => loadWeatherApi("/api/catalog/weather/status"),
    retry: false,
    refetchInterval: 60_000,
  });
  const citiesQuery = useQuery<{ data: WeatherCityRow[] }>({
    queryKey: ["catalog-weather-cities"],
    queryFn: () => loadWeatherApi("/api/catalog/weather/cities"),
    retry: false,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    if (integrationQuery.data === undefined) return;
    const integration = integrationQuery.data;
    setEnabled(Boolean(integration.isEnabled));
    setAutomaticSyncEnabled(Boolean(integration.automaticSyncEnabled));
    setBatchSize(Math.max(1, Math.min(Number(integration.batchSize || 45), 45)));
  }, [integrationQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const alreadyConfigured = Boolean(statusQuery.data?.integration.keyConfigured || integrationQuery.data?.keyConfigured);
      if (enabled && !alreadyConfigured && !apiKey.trim()) throw new Error(t("adminCatalog.weatherKeyRequired"));
      const config: Record<string, unknown> = {
        automaticSyncEnabled,
        batchSize: Math.max(1, Math.min(Number(batchSize) || 45, 45)),
      };
      if (apiKey.trim()) config.apiKey = apiKey.trim();
      return api("/api/catalog/weather/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isEnabled: enabled,
          ...config,
        }),
      });
    },
    onSuccess: (saved: WeatherIntegration) => {
      setApiKey("");
      setEnabled(saved.isEnabled);
      setAutomaticSyncEnabled(saved.automaticSyncEnabled);
      setBatchSize(saved.batchSize);
      // The save response is authoritative. Reflect it immediately instead of
      // delaying success feedback behind two follow-up refetches.
      queryClient.setQueryData(["catalog-weather-settings"], saved);
      toast({ title: t("adminCatalog.weatherSaved"), description: t("adminCatalog.weatherSavedDesc") });
      void queryClient.invalidateQueries({ queryKey: ["catalog-weather-status"] });
    },
    onError: (error: Error) => toast({
      title: t("adminCatalog.weatherSaveFailed"),
      description: error.message,
      variant: "destructive",
    }),
  });

  const testMutation = useMutation({
    mutationFn: () => api("/api/integrations/openweather/test", { method: "POST" }),
    onSuccess: (result: { success?: boolean; simulated?: boolean; message?: string }) => toast({
      title: result.success ? t("adminCatalog.weatherTestPassed") : result.simulated ? t("adminCatalog.weatherTestSkipped") : t("adminCatalog.weatherTestFailed"),
      description: result.message,
      variant: result.success || result.simulated ? "default" : "destructive",
    }),
    onError: (error: Error) => toast({ title: t("adminCatalog.weatherTestFailed"), description: error.message, variant: "destructive" }),
  });

  const refreshMutation = useMutation({
    mutationFn: () => api("/api/catalog/weather/refresh-due", { method: "POST" }),
    onSuccess: async (result: { requested: number; refreshed: number; failed: number; skipped: number }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["catalog-weather-status"] }),
        queryClient.invalidateQueries({ queryKey: ["catalog-weather-cities"] }),
      ]);
      toast({
        title: t("adminCatalog.weatherRefreshComplete"),
        description: t("adminCatalog.weatherRefreshSummary", result),
      });
    },
    onError: (error: Error) => toast({ title: t("adminCatalog.weatherRefreshFailed"), description: error.message, variant: "destructive" }),
  });

  if (integrationQuery.isLoading || statusQuery.isLoading) {
    return <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("adminCatalog.weatherLoading")}</div>;
  }

  if (integrationQuery.isError || statusQuery.isError) {
    const error = integrationQuery.error || statusQuery.error;
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-5">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold">{t("adminCatalog.weatherLoadFailed")}</h3>
            <p className="mt-1 break-words text-sm text-muted-foreground">
              {error instanceof Error ? error.message : t("adminCatalog.weatherLoadFailedDesc")}
            </p>
            <Button
              type="button"
              variant="outline"
              className="mt-4 gap-2"
              onClick={() => {
                void integrationQuery.refetch();
                void statusQuery.refetch();
              }}
              disabled={integrationQuery.isFetching || statusQuery.isFetching}
            >
              {(integrationQuery.isFetching || statusQuery.isFetching)
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : <RefreshCw className="h-4 w-4" />}
              {t("adminCatalog.weatherRetryLoad")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const status = statusQuery.data;
  const ready = Boolean(
    status?.integration.liveIntegrationsAllowed
    && status.integration.integrationEnabled
    && status.integration.keyConfigured,
  );
  const configured = Boolean(status?.integration.keyConfigured || integrationQuery.data?.keyConfigured);
  const normalizedCitySearch = citySearch.trim().toLocaleLowerCase();
  const filteredWeatherCities = (citiesQuery.data?.data || []).filter(row => {
    const matchesSearch = !normalizedCitySearch
      || `${row.cityName} ${row.countryName} ${row.countryCode}`.toLocaleLowerCase().includes(normalizedCitySearch);
    const matchesStatus = cityStatus === "all" || row.status === cityStatus;
    return matchesSearch && matchesStatus;
  });
  const cityPageSize = 20;
  const cityPageCount = Math.max(1, Math.ceil(filteredWeatherCities.length / cityPageSize));
  const safeCityPage = Math.min(cityPage, cityPageCount);
  const visibleWeatherCities = filteredWeatherCities.slice((safeCityPage - 1) * cityPageSize, safeCityPage * cityPageSize);
  const weatherStatusLabel = (value: WeatherCityRow["status"]) => t(`adminCatalog.weatherCityStatus_${value}`);
  const weatherStatusVariant = (value: WeatherCityRow["status"]): "default" | "secondary" | "destructive" | "outline" => {
    if (value === "fresh") return "default";
    if (value === "failed" || value === "stale_error") return "destructive";
    if (value === "due") return "secondary";
    return "outline";
  };

  return (
    <div className="min-w-0 space-y-4 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:h-auto [&_button]:min-h-9">
      {!status?.integration.liveIntegrationsAllowed && (
        <div className="flex gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div><strong>{t("adminCatalog.weatherOutboundClosed")}</strong><p className="mt-1 text-xs opacity-80">{t("adminCatalog.weatherOutboundClosedDesc")}</p></div>
        </div>
      )}

      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {[
          [t("adminCatalog.weatherEligibleCities"), status?.inventory.eligible ?? 0],
          [t("adminCatalog.weatherMissingCoordinates"), status?.inventory.missingCoordinates ?? 0],
          [t("adminCatalog.weatherFreshCities"), status?.inventory.fresh ?? 0],
          [t("adminCatalog.weatherDueCities"), status?.inventory.due ?? 0],
          [t("adminCatalog.weatherFailedCities"), status?.inventory.failed ?? 0],
        ].map(([label, value]) => (
          <div key={String(label)} className="min-w-0 rounded-lg border bg-muted/20 px-3 py-2.5">
            <div className="text-xl font-semibold tabular-nums">{value}</div>
            <div className="mt-1 text-xs text-muted-foreground">{label}</div>
          </div>
        ))}
      </div>

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-3">
        <div>
          <div className="text-sm font-semibold">{t("adminCatalog.weatherHourlyQuota")}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("adminCatalog.weatherHourlyQuotaHelp", {
              used: status?.quota.used ?? 0,
              limit: status?.quota.limit ?? 50,
              remaining: status?.quota.remaining ?? 50,
            })}
          </p>
        </div>
        <Badge variant={(status?.quota.remaining ?? 50) === 0 ? "destructive" : "outline"} className="tabular-nums">
          {status?.quota.used ?? 0} / {status?.quota.limit ?? 50}
        </Badge>
        {status?.quota.resetsAt && (
          <div className="w-full text-xs text-muted-foreground">
            {t("adminCatalog.weatherQuotaResetsAt", {
              date: new Date(status.quota.resetsAt).toLocaleString(),
              fullDate: new Date(status.quota.fullyResetsAt ?? status.quota.resetsAt).toLocaleString(),
            })}
          </div>
        )}
      </div>

      <details className="group min-w-0 rounded-lg border">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-lg bg-muted/20 px-3 py-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <Settings2 className="h-4 w-4 shrink-0 text-primary" />
          <span className="font-semibold">{t("dashboard.settings")}</span>
          <Badge variant={configured ? "secondary" : "outline"} className="text-xs">{configured ? t("adminCatalog.weatherConfiguredState") : t("adminCatalog.weatherNotConfiguredState")}</Badge>
          <ChevronDown className="ms-auto h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-4 border-t p-3 sm:p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Label className="text-sm font-semibold">{t("adminCatalog.weatherProviderEnabled")}</Label>
            <p className="mt-1 text-xs text-muted-foreground">{t("adminCatalog.weatherProviderEnabledHelp")}</p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t("adminCatalog.weatherProviderEnabled")} />
        </div>

        <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(12rem,1fr)]">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="openweather-api-key">{t("adminCatalog.weatherApiKey")}</Label>
              <Badge variant={configured ? "default" : "outline"} className="gap-1">
                {configured && <Check className="h-3 w-3" />}
                {configured ? t("adminCatalog.weatherConfiguredState") : t("adminCatalog.weatherNotConfiguredState")}
              </Badge>
            </div>
            <Input
              id="openweather-api-key"
              type="password"
              autoComplete="new-password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={configured ? t("adminCatalog.weatherKeyConfigured") : t("adminCatalog.weatherKeyPlaceholder")}
            />
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Lock className="h-3.5 w-3.5 shrink-0" />{t("adminCatalog.weatherKeySecurity")}</p>
            {integrationQuery.data?.updatedAt && (
              <p className="text-xs text-muted-foreground">{t("adminCatalog.weatherSavedAt", { date: new Date(integrationQuery.data.updatedAt).toLocaleString() })}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="weather-batch-size">{t("adminCatalog.weatherBatchSize")}</Label>
            <Input
              id="weather-batch-size"
              type="number"
              min={1}
              max={45}
              value={batchSize}
              onChange={(event) => setBatchSize(Math.max(1, Math.min(Number(event.target.value) || 1, 45)))}
            />
            <p className="text-xs text-muted-foreground">{t("adminCatalog.weatherBatchSizeHelp")}</p>
          </div>
        </div>

        <div className="flex items-start justify-between gap-3 rounded-md bg-muted/40 p-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Label className="text-sm font-semibold">{t("adminCatalog.weatherAutomaticRefresh")}</Label>
              {status?.scheduler && <Badge variant="outline">{status.scheduler.running && status.integration.automaticSyncEnabled ? t("common.active") : t("common.inactive")}</Badge>}
            </div>
            {automaticSyncEnabled && status?.scheduler?.running === false && <p role="status" className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t("adminCatalog.weatherSchedulerPaused")}</p>}
            <p className="mt-1 text-xs text-muted-foreground">{t("adminCatalog.weatherAutomaticRefreshHelp")}</p>
            {status?.continuationNextRunAt && <p className="mt-1 text-xs font-semibold text-primary">{t("adminCatalog.weatherNextContinuationRun", { date: new Date(status.continuationNextRunAt).toLocaleString() })}</p>}
            {status?.nextAutomaticRunAt && <p className="mt-1 text-xs font-medium text-foreground">{t("adminCatalog.weatherNextAutomaticRun", { date: new Date(status.nextAutomaticRunAt).toLocaleString() })}</p>}
          </div>
          <Switch checked={automaticSyncEnabled} onCheckedChange={setAutomaticSyncEnabled} disabled={!enabled} aria-label={t("adminCatalog.weatherAutomaticRefresh")} />
        </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="text-xs text-muted-foreground">
          {status?.latestRun
            ? t("adminCatalog.weatherLastRun", { date: new Date(status.latestRun.startedAt).toLocaleString(), refreshed: status.latestRun.refreshed, failed: status.latestRun.failed })
            : t("adminCatalog.weatherNeverRun")}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => testMutation.mutate()} disabled={!configured || testMutation.isPending || (status?.quota.remaining ?? 1) <= 0}>
            {testMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t("adminCatalog.weatherTest")}
          </Button>
          <Button type="button" variant="outline" onClick={() => refreshMutation.mutate()} disabled={!ready || refreshMutation.isPending || (status?.quota.remaining ?? 1) <= 0}>
            <RefreshCw className={cn("mr-2 h-4 w-4", refreshMutation.isPending && "animate-spin")} />{t("adminCatalog.weatherRefreshDue")}
          </Button>
          <Button type="button" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t("adminCatalog.weatherSave")}
          </Button>
        </div>
      </div>
        </div>
      </details>

      <section className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t("adminCatalog.weatherCityListTitle")}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{t("adminCatalog.weatherCityListDesc", { count: filteredWeatherCities.length })}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void citiesQuery.refetch()} disabled={citiesQuery.isFetching}>
            <RefreshCw className={cn("mr-2 h-4 w-4", citiesQuery.isFetching && "animate-spin")} />
            {t("adminCatalog.weatherCityListReload")}
          </Button>
        </div>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={citySearch} onChange={event => { setCitySearch(event.target.value); setCityPage(1); }} placeholder={t("adminCatalog.weatherCitySearch")} className="ps-9" />
          </div>
          <CatalogFilterSelect label={t("adminCatalog.weatherCityStatusFilter")} value={cityStatus}
            onChange={value => { setCityStatus(value); setCityPage(1); }}
            options={[
              { value: "all", label: t("adminCatalog.weatherCityStatusAll") },
              ...(["fresh", "due", "never_synced", "missing_coordinates", "failed", "stale_error"] as WeatherCityRow["status"][])
                .map(value => ({ value, label: weatherStatusLabel(value) })),
            ]} />
        </div>

        {citiesQuery.isError ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{t("adminCatalog.weatherCityListError")}</div>
        ) : citiesQuery.isLoading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("adminCatalog.weatherCityListLoading")}</div>
        ) : visibleWeatherCities.length === 0 ? (
          <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">{t("adminCatalog.weatherCityListEmpty")}</div>
        ) : (
          <TableScrollArea label={t("adminCatalog.weatherCityListTitle")} className="max-h-[32rem] overflow-y-auto rounded-lg border">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="sticky top-0 z-10 bg-muted text-start text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5 font-medium">{t("adminCatalog.weatherCityColumnCity")}</th>
                  <th className="px-3 py-2.5 font-medium">{t("adminCatalog.weatherCityColumnStatus")}</th>
                  <th className="px-3 py-2.5 font-medium">{t("adminCatalog.weatherCityColumnWeather")}</th>
                  <th className="px-3 py-2.5 font-medium">{t("adminCatalog.weatherCityColumnFetched")}</th>
                  <th className="px-3 py-2.5 font-medium">{t("adminCatalog.weatherCityColumnNext")}</th>
                  <th className="px-3 py-2.5 font-medium">{t("adminCatalog.weatherCityColumnError")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visibleWeatherCities.map(row => (
                  <tr key={row.cityId} className="align-top hover:bg-muted/30">
                    <td className="px-3 py-2.5"><div className="font-medium">{row.cityName}</div><div className="text-xs text-muted-foreground">{row.countryName} · {row.countryCode}</div></td>
                    <td className="px-3 py-2.5"><Badge variant={weatherStatusVariant(row.status)}>{weatherStatusLabel(row.status)}</Badge></td>
                    <td className="px-3 py-2.5"><div className="font-medium tabular-nums">{row.temperatureC == null ? "—" : `${Math.round(row.temperatureC)}°C`}</div><div className="max-w-40 truncate text-xs capitalize text-muted-foreground">{row.description || row.conditionGroup || "—"}</div></td>
                    <td className="px-3 py-2.5 text-xs tabular-nums">{row.fetchedAt ? new Date(row.fetchedAt).toLocaleString() : "—"}</td>
                    <td className="px-3 py-2.5 text-xs tabular-nums">{row.staleAfter ? new Date(row.staleAfter).toLocaleString() : "—"}</td>
                    <td className="px-3 py-2.5"><div className={cn("max-w-48 break-words text-xs", row.lastErrorCode ? "text-destructive" : "text-muted-foreground")}>{row.lastErrorCode || "—"}</div>{(row.consecutiveFailures || 0) > 0 && <div className="mt-1 text-[11px] text-muted-foreground">{t("adminCatalog.weatherCityFailureCount", { count: row.consecutiveFailures || 0 })}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScrollArea>
        )}
        {filteredWeatherCities.length > cityPageSize && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>{t("adminCatalog.weatherCityPageSummary", { page: safeCityPage, pages: cityPageCount })}</span>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setCityPage(page => Math.max(1, page - 1))} disabled={safeCityPage <= 1}><ChevronLeft className="h-4 w-4" /><span className="sr-only">{t("common.previous")}</span></Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setCityPage(page => Math.min(cityPageCount, page + 1))} disabled={safeCityPage >= cityPageCount}><ChevronRight className="h-4 w-4" /><span className="sr-only">{t("common.next")}</span></Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

type PublicCatalogSettings = {
  allowedCountries: string[];
  allowedUniversityTypes: string[];
  countryRules: Record<string, string[]>;
  availableCountries: string[];
  availableUniversityTypes: string[];
};

function PublicCatalogSettingsTab() {
  const { t } = useI18n();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [universityTypes, setUniversityTypes] = useState<string[]>([]);
  const [allowedCountries, setAllowedCountries] = useState<string[]>([]);
  const [countryRules, setCountryRules] = useState<Record<string, string[]>>({});
  const [countrySearch, setCountrySearch] = useState("");

  const settingsQuery = useQuery<PublicCatalogSettings>({
    queryKey: ["public-catalog-settings"],
    queryFn: () => api("/api/course-finder/public-settings"),
  });

  useEffect(() => {
    if (!settingsQuery.data) return;
    setUniversityTypes(settingsQuery.data.allowedUniversityTypes || []);
    setAllowedCountries(settingsQuery.data.allowedCountries || []);
    const nextRules = { ...(settingsQuery.data.countryRules || {}) };
    // Preserve legacy country allow-lists when an old policy is first opened
    // in the new matrix UI: excluded countries become explicit hidden rules.
    if (
      Object.keys(nextRules).length === 0
      && (settingsQuery.data.allowedCountries || []).length > 0
    ) {
      const legacyAllowed = new Set(settingsQuery.data.allowedCountries);
      for (const country of settingsQuery.data.availableCountries || []) {
        if (!legacyAllowed.has(country)) nextRules[country] = [];
      }
    }
    setCountryRules(nextRules);
  }, [settingsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () => api("/api/course-finder/public-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        allowedCountries,
        allowedUniversityTypes: universityTypes,
        countryRules,
      }),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["public-catalog-settings"] });
      toast({ title: t("adminCatalog.publicCatalogSaved") });
    },
    onError: (error: Error) => {
      toast({
        title: t("adminCatalog.publicCatalogSaveFailed"),
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const toggle = (
    value: string,
    selected: string[],
    setSelected: (next: string[]) => void,
  ) => {
    setSelected(
      selected.includes(value)
        ? selected.filter((item) => item !== value)
        : [...selected, value],
    );
  };

  if (settingsQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("adminCatalog.publicCatalogLoading")}
      </div>
    );
  }

  const data = settingsQuery.data;
  const filteredCountries = (data?.availableCountries || []).filter((country) =>
    country.toLocaleLowerCase().includes(countrySearch.trim().toLocaleLowerCase())
  );

  const setCountryRule = (country: string, rule: string[] | undefined) => {
    setCountryRules((current) => {
      const next = { ...current };
      if (rule === undefined) delete next[country];
      else next[country] = rule;
      return next;
    });
  };

  const toggleCountryType = (country: string, universityType: string) => {
    const current = Object.prototype.hasOwnProperty.call(countryRules, country)
      ? countryRules[country]
      : universityTypes;
    const next = current.includes(universityType)
      ? current.filter((value) => value !== universityType)
      : [...current, universityType];
    setCountryRule(country, next);
  };

  return (
    <div className="space-y-6">
      <div className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
        {t("adminCatalog.publicCatalogPrivateOnlyNote")}
      </div>

      <section className="space-y-3">
        <div>
          <Label className="text-sm font-semibold">{t("adminCatalog.publicCatalogDefaultTypes")}</Label>
          <p className="mt-1 text-xs text-muted-foreground">{t("adminCatalog.publicCatalogDefaultTypesHelp")}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(data?.availableUniversityTypes || []).map((value) => (
            <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm hover:bg-muted/50">
              <Checkbox
                checked={universityTypes.includes(value)}
                onCheckedChange={() => toggle(value, universityTypes, setUniversityTypes)}
              />
              <span>{value}</span>
            </label>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <Label className="text-sm font-semibold">{t("adminCatalog.publicCatalogCountryRules")}</Label>
          <p className="mt-1 text-xs text-muted-foreground">{t("adminCatalog.publicCatalogCountryRulesHelp")}</p>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={countrySearch}
            onChange={(event) => setCountrySearch(event.target.value)}
            placeholder={t("adminCatalog.publicCatalogCountrySearch")}
            className="pl-9"
          />
        </div>
        <div className="max-h-[34rem] space-y-2 overflow-y-auto pr-1">
          {filteredCountries.map((country) => {
            const hasRule = Object.prototype.hasOwnProperty.call(countryRules, country);
            const rule = hasRule ? countryRules[country] : undefined;
            const effectiveTypes = rule ?? universityTypes;
            const isHidden = hasRule && effectiveTypes.length === 0;
            return (
              <div
                key={country}
                className="grid gap-3 rounded-lg border p-3 lg:grid-cols-[minmax(10rem,1fr)_auto_minmax(18rem,2fr)] lg:items-center"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{country}</div>
                  <Badge variant="outline" className="mt-1 text-[10px]">
                    {!hasRule
                      ? t("adminCatalog.publicCatalogDefaultBadge")
                      : isHidden
                        ? t("adminCatalog.publicCatalogHidden")
                        : t("adminCatalog.publicCatalogCustom")}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={!hasRule ? "default" : "outline"}
                    onClick={() => setCountryRule(country, undefined)}
                  >
                    {t("adminCatalog.publicCatalogUseDefault")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={isHidden ? "destructive" : "outline"}
                    onClick={() => setCountryRule(country, [])}
                  >
                    {t("adminCatalog.publicCatalogHidden")}
                  </Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(data?.availableUniversityTypes || []).map((universityType) => (
                    <label
                      key={universityType}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-md border p-2 text-sm hover:bg-muted/50",
                        effectiveTypes.includes(universityType) && "border-primary/40 bg-primary/5",
                      )}
                    >
                      <Checkbox
                        checked={effectiveTypes.includes(universityType)}
                        onCheckedChange={() => toggleCountryType(country, universityType)}
                      />
                      <span>{universityType}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="flex justify-end border-t pt-4">
        <Button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending || universityTypes.length === 0}
        >
          {saveMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t("adminCatalog.publicCatalogSave")}
        </Button>
      </div>
    </div>
  );
}


/* ═══════════════════════════════════════════════════════════
   MAIN PAGE
══════════════════════════════════════════════════════════ */
export default function AdminCatalog() {
  const { t } = useI18n();
  const tabs = [
    { value: "countries", label: t("adminCatalog.tabCountries"), icon: Globe },
    { value: "cities", label: t("adminCatalog.tabCities"), icon: Building2 },
    { value: "universities", label: t("adminCatalog.tabUniversities"), icon: GraduationCap },
    { value: "programs", label: t("adminCatalog.tabPrograms"), icon: BookOpen },
    { value: "options", label: t("adminCatalog.tabOptions"), icon: Settings2 },
  ];

  return (
    <>
      <div className="mb-6">
        <AdminPageTitle>{t("adminCatalog.title")}</AdminPageTitle>
        <AdminPageDescription>{t("adminCatalog.subtitle")}</AdminPageDescription>
      </div>
      <Tabs defaultValue={parseCatalogEntryNavigation(window.location.search).tab} className="space-y-4">
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-5">
          {tabs.map(tab => (
            <TabsTrigger key={tab.value} value={tab.value} className="min-w-0 items-center gap-1.5 whitespace-normal px-2 py-1.5">
              <tab.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{tab.label}</span>
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="countries">
          <Card className="p-4">
            <div className="mb-4">
              <h2 className="text-base font-semibold flex items-center gap-2"><Globe className="h-4 w-4 text-primary" />{t("adminCatalog.countriesTitle")}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t("adminCatalog.countriesDesc")}</p>
            </div>
            <CountriesTab />
          </Card>
        </TabsContent>

        <TabsContent value="cities">
          <Card className="p-4">
            <div className="mb-4">
              <h2 className="text-base font-semibold flex items-center gap-2"><Building2 className="h-4 w-4 text-primary" />{t("adminCatalog.citiesTitle")}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t("adminCatalog.citiesDesc")}</p>
            </div>
            <CitiesTab />
          </Card>
        </TabsContent>

        <TabsContent value="universities">
          <Card className="p-4">
            <div className="mb-4">
              <h2 className="text-base font-semibold flex items-center gap-2"><GraduationCap className="h-4 w-4 text-primary" />{t("adminCatalog.universitiesTitle")}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t("adminCatalog.universitiesDesc")}</p>
            </div>
            <UniversitiesTab />
          </Card>
        </TabsContent>

        <TabsContent value="programs">
          <Card className="p-4">
            <div className="mb-4">
              <h2 className="text-base font-semibold flex items-center gap-2"><BookOpen className="h-4 w-4 text-primary" />{t("adminCatalog.programsTitle")}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t("adminCatalog.programsDesc")}</p>
            </div>
            <ProgramsTab />
          </Card>
        </TabsContent>

        <TabsContent value="options">
          <Card className="p-4">
            <div className="mb-4">
              <h2 className="text-base font-semibold flex items-center gap-2"><Settings2 className="h-4 w-4 text-primary" />{t("adminCatalog.optionsTitle")}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t("adminCatalog.optionsDesc")}</p>
            </div>
            <OptionsTab />
          </Card>
        </TabsContent>

      </Tabs>
    </>
  );
}
