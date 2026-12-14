import { useAuth } from "@/hooks/use-auth";
import { useDocumentAiDisclosure } from "@/components/DocumentAiDisclosure";
import { applicationAnalysisDocuments, applicationDocumentFields, type ApplicationDocumentResponse } from "@/lib/applicationDocumentReview";
import { splitGpa } from "@workspace/api-zod/grades";
import { GpaPairInput } from "@/components/GpaInput";
import { ExamScoreInput } from "@/components/ExamScoreInput";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useId, useState, useCallback, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCreateStudent, type Student } from "@workspace/api-client-react";
import { createDocumentRecord, uploadDocumentFile } from "@/lib/uploadDocumentFile";
import { useStudyLevels } from "@/hooks/useStudyLevels";
import { useCountrySearch } from "@/hooks/use-countries";
import { useToast } from "@/hooks/use-toast";
import { useI18n } from "@/hooks/use-i18n";
import { isNonLatinNameError } from "@/lib/latinNameError";
import { MAX_DOCUMENT_PARTS, isSingleImageDocumentType, mergeDocumentParts } from "@/lib/documentPartMerge";
import { APPLICATION_DOCUMENT_HELP_TEXT, sanitizeFileName, validateApplicationDocumentFileObj } from "@/lib/fileUploadValidation";
import { resolveCountryInput, validateStudentIntakeForm } from "@/lib/studentIntakeValidation";
import { CountryFlag } from "@/components/CountryFlag";
import { cn } from "@/lib/utils";
import { PhoneCodePicker } from "@/components/ui/phone-code-picker";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sparkles, ChevronLeft, User, GraduationCap, X, CheckCircle2,
  AlertCircle, FileUp, Loader2,
} from "lucide-react";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

const LEVEL_BADGE_COLORS = [
  "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:border-blue-700/60",
  "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-900/40 dark:text-violet-300 dark:border-violet-700/60",
  "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-700/60",
  "bg-teal-100 text-teal-700 border-teal-200 dark:bg-teal-900/40 dark:text-teal-300 dark:border-teal-700/60",
  "bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-900/40 dark:text-rose-300 dark:border-rose-700/60",
  "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-300 dark:border-emerald-700/60",
];
function levelBadgeColor(idx: number): string {
  return LEVEL_BADGE_COLORS[idx % LEVEL_BADGE_COLORS.length];
}
function isMasterOrHigher(level: string): boolean {
  const v = level.toLowerCase();
  return v.includes("master") || v.includes("ph") || v.includes("doctor");
}
function isDoctorate(level: string): boolean {
  const v = level.toLowerCase();
  return v.includes("ph") || v.includes("doctor");
}
function defaultStudyLevel(levels: Array<{ key: string; label: string }>): string {
  if (levels.length === 0) return "";
  return levels.find((level) => {
    const value = `${level.key} ${level.label}`.toLowerCase();
    return value.includes("bachelor");
  })?.key ?? levels[0].key;
}

const DOC_TYPE_META: Record<string, { label: string; icon: string; accept: string }> = {
  high_school_diploma_translation:    { label: "HS Diploma",           icon: "🎓", accept: "image/*,.pdf" },
  class_10th_ssc_marks_sheet:         { label: "10th Marks Sheet",     icon: "📋", accept: "image/*,.pdf" },
  class_12th_hsc_certificate:         { label: "12th Certificate",     icon: "📜", accept: "image/*,.pdf" },
  class_12th_hsc_marks_sheet:         { label: "12th Marks Sheet",     icon: "📋", accept: "image/*,.pdf" },
  diploma_certificate:                { label: "Diploma Certificate",  icon: "🎓", accept: "image/*,.pdf" },
  diploma_transcript:                 { label: "Diploma Transcript",   icon: "📋", accept: "image/*,.pdf" },
  bachelors_certificate:              { label: "Bachelor's Cert.",     icon: "🎓", accept: "image/*,.pdf" },
  bachelors_transcript:               { label: "Bachelor's Transcript",icon: "📋", accept: "image/*,.pdf" },
  bachelors_provisional_certificate:  { label: "Provisional Cert.",    icon: "📜", accept: "image/*,.pdf" },
  bachelors_transcript_all_semesters: { label: "All Sem. Transcript",  icon: "📋", accept: "image/*,.pdf" },
  masters_certificate:                { label: "Master's Cert.",       icon: "🎓", accept: "image/*,.pdf" },
  masters_transcript:                 { label: "Master's Transcript",  icon: "📋", accept: "image/*,.pdf" },
  masters_provisional_certificate:    { label: "Master's Provisional", icon: "📜", accept: "image/*,.pdf" },
  masters_transcript_all_semesters:   { label: "All Sem. Transcript",  icon: "📋", accept: "image/*,.pdf" },
  passport:                           { label: "Passport",             icon: "🛂", accept: "image/*,.pdf" },
  cv:                                 { label: "CV / Resume",          icon: "📄", accept: "image/*,.pdf" },
  lor:                                { label: "LOR",                  icon: "✉️", accept: "image/*,.pdf" },
  sop:                                { label: "SOP",                  icon: "✍️", accept: "image/*,.pdf" },
  essay:                              { label: "Essay",                icon: "📝", accept: "image/*,.pdf" },
  experience_letters:                 { label: "Experience Letters",   icon: "💼", accept: "image/*,.pdf" },
  other_certificates_documents:       { label: "Other Documents",      icon: "📁", accept: "image/*,.pdf" },
  ielts_pte_gre_gmat_toefl_duolingo:  { label: "Language Test",        icon: "🌐", accept: "image/*,.pdf" },
  photo:                              { label: "Photograph",           icon: "📷", accept: ".pdf,.jpg,.jpeg,.png" },
  diploma_recognition:                { label: "Diploma Recognition",  icon: "📜", accept: "image/*,.pdf" },
};

type LevelDoc = { key: string; label: string; icon: string; accept: string; required: boolean };
type AppLevel = string;
type Step = "upload" | "analyzing" | "review";

type UploadedDoc = {
  key: string;
  label: string;
  file: File;
  mediaType: string;
  isImage: boolean;
  partCount?: number;
};

const EMPTY_FORM = {
  firstName: "", lastName: "", email: "", phone: "", phoneCode: "",
  nationality: "", dateOfBirth: "", gender: "",
  passportNumber: "", passportIssueDate: "", passportExpiry: "",
  motherName: "", fatherName: "", address: "",
  highSchool: "", graduationYear: "", gpa: "", gradingSystem: "4",
  universityBachelor: "", universityMaster: "",
  languageScore: "",
  notes: "",
  interestedLevel: "",
};


const PHONE_CODES = [
  { code: "+90", country: "TR" }, { code: "+1", country: "US" }, { code: "+44", country: "GB" },
  { code: "+49", country: "DE" }, { code: "+33", country: "FR" }, { code: "+39", country: "IT" },
  { code: "+34", country: "ES" }, { code: "+31", country: "NL" }, { code: "+46", country: "SE" },
  { code: "+47", country: "NO" }, { code: "+45", country: "DK" }, { code: "+41", country: "CH" },
  { code: "+43", country: "AT" }, { code: "+48", country: "PL" }, { code: "+7", country: "RU" },
  { code: "+380", country: "UA" }, { code: "+86", country: "CN" }, { code: "+81", country: "JP" },
  { code: "+82", country: "KR" }, { code: "+91", country: "IN" }, { code: "+92", country: "PK" },
  { code: "+93", country: "AF" }, { code: "+966", country: "SA" }, { code: "+971", country: "AE" },
  { code: "+964", country: "IQ" }, { code: "+98", country: "IR" }, { code: "+962", country: "JO" },
  { code: "+961", country: "LB" }, { code: "+20", country: "EG" }, { code: "+212", country: "MA" },
  { code: "+234", country: "NG" }, { code: "+27", country: "ZA" }, { code: "+55", country: "BR" },
  { code: "+52", country: "MX" }, { code: "+54", country: "AR" }, { code: "+61", country: "AU" },
  { code: "+64", country: "NZ" }, { code: "+60", country: "MY" }, { code: "+65", country: "SG" },
  { code: "+63", country: "PH" }, { code: "+66", country: "TH" }, { code: "+84", country: "VN" },
  { code: "+62", country: "ID" }, { code: "+994", country: "AZ" }, { code: "+995", country: "GE" },
  { code: "+998", country: "UZ" }, { code: "+996", country: "KG" }, { code: "+993", country: "TM" },
  { code: "+77", country: "KZ" },
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function compressImage(file: File, maxWidth = 1600, quality = 0.78): Promise<File> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let { width, height } = img;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => {
          if (!blob) { reject(new Error("compress failed")); return; }
          const newName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
          resolve(new File([blob], newName, { type: "image/jpeg" }));
        }, "image/jpeg", quality);
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function prepareDocumentFile(file: File): Promise<{ file: File; mediaType: string; isImage: boolean }> {
  const isImage = file.type.startsWith("image/");
  if (isImage) {
    const compressed = await compressImage(file);
    return { file: compressed, mediaType: "image/jpeg", isImage: true };
  }
  return { file, mediaType: file.type || "application/pdf", isImage: false };
}

function DropZone({
  docType,
  uploaded,
  onUpload,
  onRemove,
}: {
  docType: LevelDoc;
  uploaded?: UploadedDoc;
  onUpload: (doc: UploadedDoc) => void;
  onRemove: () => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [merging, setMerging] = useState(false);
  const { toast } = useToast();

  async function handleFiles(files: File[]) {
    if (files.length === 0) return;
    const currentPartCount = uploaded?.partCount || (uploaded ? 1 : 0);
    if (isSingleImageDocumentType(docType.key) && (uploaded || files.length > 1)) {
      toast({ title: translateUi(uiLanguage, "Photograph accepts one file"), description: translateUi(uiLanguage, "Remove the current photograph before choosing another PDF or image."), variant: "destructive" });
      return;
    }
    if (currentPartCount + files.length > MAX_DOCUMENT_PARTS) {
      toast({ title: translateUi(uiLanguage, "Too many document parts"), description: translateUi(uiLanguage, "You can combine up to {value0} parts in one document box.", undefined, { value0: String(MAX_DOCUMENT_PARTS) }), variant: "destructive" });
      return;
    }
    const safeFiles: File[] = [];
    for (const file of files) {
      const validation = validateApplicationDocumentFileObj(file);
      if (!validation.valid) {
        toast({ title: translateUi(uiLanguage, "File error"), description: validation.message, variant: "destructive" });
        return;
      }
      safeFiles.push(new File([file], sanitizeFileName(file.name), { type: file.type }));
    }
    setMerging(true);
    try {
      const prepared = await Promise.all(safeFiles.map(prepareDocumentFile));
      if (!uploaded && prepared.length === 1) {
        const item = prepared[0];
        onUpload({ key: docType.key, label: docType.label, ...item, partCount: 1 });
        return;
      }
      const merged = await mergeDocumentParts({
        documentType: docType.key,
        label: docType.label,
        parts: [
          ...(uploaded ? [{ file: uploaded.file, mediaType: uploaded.mediaType }] : []),
          ...prepared.map((item) => ({ file: item.file, mediaType: item.mediaType })),
        ],
      });
      onUpload({
        key: docType.key,
        label: docType.label,
        file: merged.file,
        mediaType: merged.mediaType,
        isImage: false,
        partCount: currentPartCount + files.length,
      });
    } catch (error) {
      toast({ title: translateUi(uiLanguage, "Documents could not be combined"), description: error instanceof Error ? error.message : translateUi(uiLanguage, "Please try again."), variant: "destructive" });
    } finally {
      setMerging(false);
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    void handleFiles(Array.from(e.dataTransfer.files));
  }

  const requiredBadge = docType.required
    ? <span className="text-[10px] bg-rose-100 text-rose-600 px-1.5 py-0.5 rounded-full font-semibold border border-rose-200">{translateUi(uiLanguage, "Required")}</span>
    : <span className="text-[10px] bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded-full font-medium border border-gray-200">{translateUi(uiLanguage, "Optional")}</span>;

  if (uploaded) {
    return (
      <div className="relative flex flex-col items-center gap-1.5 p-3 border-2 border-green-300 bg-green-50 rounded-2xl text-center min-h-[120px] justify-center">
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-2 right-2 w-5 h-5 bg-destructive/10 hover:bg-destructive/20 text-destructive rounded-full flex items-center justify-center"
        >
          <X className="w-3 h-3" />
        </button>
        <CheckCircle2 className="w-6 h-6 text-green-500" />
        <div>
          <p className="text-xs font-semibold text-foreground truncate max-w-[90px]">{uploaded.file.name}</p>
          <p className="text-xs text-muted-foreground">{Math.round(uploaded.file.size / 1024)}KB</p>
          {(uploaded.partCount || 1) > 1 && <p className="text-[10px] font-medium text-green-700">{uploaded.partCount} {translateUi(uiLanguage, "parts combined")}</p>}
        </div>
        <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-medium">{docType.label}</span>
        {!isSingleImageDocumentType(docType.key) && (
          <button type="button" disabled={merging} onClick={() => inputRef.current?.click()} className="text-[10px] font-semibold text-primary hover:underline disabled:opacity-50">
            {merging ? translateUi(uiLanguage, "Combining...") : translateUi(uiLanguage, "+ Add another part")}
          </button>
        )}
        <input
          ref={inputRef}
          type="file"
          multiple={!isSingleImageDocumentType(docType.key)}
          accept={docType.accept}
          className="hidden"
          onChange={(e) => { void handleFiles(Array.from(e.target.files || [])); e.target.value = ""; }}
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col items-center gap-1.5 p-3 border-2 border-dashed rounded-2xl text-center cursor-pointer min-h-[120px] justify-center transition-all",
        dragging ? "border-primary bg-primary/10"
          : docType.required ? "border-rose-200 hover:border-rose-400 hover:bg-rose-50/50" : "border-border hover:border-primary/50 hover:bg-secondary/50"
      )}
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      <span className="text-2xl">{docType.icon}</span>
      <p className="text-xs font-semibold text-foreground leading-tight">{docType.label}</p>
      <div className="mt-0.5">{requiredBadge}</div>
      <input
        ref={inputRef}
        type="file"
        multiple={!isSingleImageDocumentType(docType.key)}
        accept={docType.accept}
        className="hidden"
        onChange={(e) => { void handleFiles(Array.from(e.target.files || [])); e.target.value = ""; }}
      />
    </div>
  );
}

function AiBadge() {
  return <span className="ml-1.5 text-xs bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full font-medium">AI ✓</span>;
}

function FormField({
  label, value, onChange, placeholder, type = "text", aiExtracted, required, latinUppercase,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  aiExtracted?: boolean;
  required?: boolean;
  latinUppercase?: boolean;
}) {
  const inputId = useId();
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let v = e.target.value;
    if (latinUppercase) v = v.toUpperCase().replace(/[^A-ZÀ-ÖØ-Þ\s'-]/g, "");
    onChange(v);
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId} className="font-semibold text-sm flex items-center">
        {label}
        {required && <span className="text-destructive ml-0.5">*</span>}
        {aiExtracted && <AiBadge />}
      </Label>
      <Input
        id={inputId} aria-required={required}
        type={type}
        value={value}
        onChange={handleChange}
        placeholder={placeholder}
        className={cn(
          "rounded-xl",
          latinUppercase && "uppercase",
          aiExtracted && "border-emerald-300 bg-emerald-50/40 focus-visible:ring-emerald-400"
        )}
      />
    </div>
  );
}

export function NationalityCombobox({ id, value, onChange, countries }: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  countries: Array<{ id: number; name: string; code?: string }>;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const [searchVal, setSearchVal] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { data: filtered = [] } = useCountrySearch(searchVal);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onChange(resolveCountryInput(searchVal, value));
        setOpen(false);
        setSearchVal("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [onChange, open, searchVal, value]);

  return (
    <div className="relative" ref={containerRef}>
      <Input id={id}
        value={open ? searchVal : value}
        onChange={e => { setSearchVal(e.target.value); if (!open) setOpen(true); }}
        onFocus={() => { setSearchVal(""); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && open) {
            event.preventDefault();
            onChange(resolveCountryInput(searchVal, value));
            setOpen(false);
            setSearchVal("");
          }
          if (event.key === "Escape") {
            setOpen(false);
            setSearchVal("");
          }
        }}
        placeholder={value || "Select or type..."}
        className="h-9 text-sm"
        autoComplete="off"
      />
      {open && (
        <div className="absolute z-[9999] mt-1 w-full bg-popover border rounded-md shadow-lg max-h-48 overflow-y-auto">
          {filtered.length === 0 && <div className="p-3 text-sm text-muted-foreground text-center">{searchVal ? translateUi(uiLanguage, "No match — custom value OK") : translateUi(uiLanguage, "No countries loaded")}</div>}
          {filtered.map(c => (
            <button key={c.id} type="button"
              className={`w-full text-left px-3 py-2 text-sm hover:bg-secondary/70 transition-colors flex items-center gap-2 ${c.name === value ? "bg-primary/10 font-medium" : ""}`}
              onMouseDown={e => { e.preventDefault(); onChange(c.name); setSearchVal(""); setOpen(false); }}>
              <CountryFlag code={c.code || ""} size="sm" />
              {c.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function buildInitialForm(prefill?: { firstName?: string; lastName?: string; email?: string; phone?: string }) {
  const form = { ...EMPTY_FORM };
  if (!prefill) return form;
  if (prefill.firstName) form.firstName = prefill.firstName;
  if (prefill.lastName) form.lastName = prefill.lastName;
  if (prefill.email) form.email = prefill.email;
  if (prefill.phone) {
    const phone = prefill.phone.trim();
    if (phone.startsWith("+")) {
      const sortedCodes = [...PHONE_CODES].sort((a, b) => b.code.length - a.code.length);
      const matched = sortedCodes.find(pc => phone.startsWith(pc.code));
      if (matched) {
        form.phoneCode = matched.code;
        form.phone = phone.slice(matched.code.length).trim();
      } else {
        form.phone = phone;
      }
    } else {
      form.phone = phone;
    }
  }
  return form;
}

export function AddStudentModal({
  open,
  onClose,
  onSuccess,
  defaultStatus,
  prefill,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  defaultStatus?: string;
  prefill?: { firstName?: string; lastName?: string; email?: string; phone?: string };
  onCreated?: (studentId: number, student: Student) => void;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const formId = useId();
  const { t } = useI18n();
  const { toast } = useToast();
  const createStudent = useCreateStudent();
  const { user } = useAuth();
  const chooseBranch = user?.role === "super_admin";
  const [branchId, setBranchId] = useState("");
  const branches = useQuery({
    queryKey: ["student-intake-branches", user?.id],
    enabled: open && chooseBranch,
    queryFn: async () => {
      const response = await fetch(`${BASE_URL}/api/branches?archived=0`, { credentials: "include" });
      if (!response.ok) throw new Error("Branch list unavailable");
      const body: { data: Array<{ id: number; name: string }> } = await response.json();
      return body.data;
    },
  });
  const validBranch = !chooseBranch || branches.data?.some(b => String(b.id) === branchId);
  const { levels: studyLevels } = useStudyLevels();

  const { data: countriesResp } = useQuery({
    queryKey: ["all-countries-nationality"],
    queryFn: () => fetch(`${BASE_URL}/api/countries?limit=500`, { credentials: "include" }).then(r => r.json()),
  });
  const allCountries: Array<{ id: number; name: string; code?: string; flagEmoji?: string | null }> = countriesResp?.data ?? [];

  const [step, setStep] = useState<Step>("upload");
  const [docs, setDocs] = useState<Record<string, UploadedDoc>>({});
  const providerDisclosure = useDocumentAiDisclosure(open && step === "upload", docs);
  const [extractedFields, setExtractedFields] = useState<Set<string>>(new Set());
  const [form, setForm] = useState(() => buildInitialForm(prefill));
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [applicationLevel, setApplicationLevel] = useState<AppLevel>("");

  useEffect(() => {
    if (studyLevels.length === 0) return;
    const selectedLevelExists = studyLevels.some((level) => level.key === applicationLevel);
    if (!applicationLevel || !selectedLevelExists) {
      const level = defaultStudyLevel(studyLevels);
      setApplicationLevel(level);
      setForm((current) => ({ ...current, interestedLevel: level }));
    }
  }, [studyLevels, applicationLevel]);

  useEffect(() => {
    if (open) {
      setBranchId("");
      const level = defaultStudyLevel(studyLevels);
      setForm({ ...buildInitialForm(prefill), interestedLevel: level });
      setApplicationLevel(level);
      setStep("upload");
      setDocs({});
      setExtractedFields(new Set());
      setAnalysisError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const degreeDocumentRequirements = useQuery<{ documentType: string; mandatory: boolean; sortOrder: number }[]>({
    queryKey: ["degree-doc-reqs", applicationLevel],
    queryFn: async () => {
      const response = await fetch(`${BASE_URL}/api/degrees/by-value/${encodeURIComponent(applicationLevel)}/document-requirements`, { credentials: "include" });
      if (!response.ok) throw new Error(`Document requirements could not be loaded (${response.status})`);
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error("Document requirements response is invalid");
      return payload;
    },
    enabled: !!applicationLevel,
    staleTime: 30_000,
  });

  const currentDocs = (() => {
    if (degreeDocumentRequirements.data) {
      return [...degreeDocumentRequirements.data]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(r => {
          const meta = DOC_TYPE_META[r.documentType] ?? { label: r.documentType, icon: "📄", accept: "image/*,.pdf" };
          return { key: r.documentType, label: meta.label, icon: meta.icon, accept: meta.accept, required: r.mandatory };
        });
    }
    return [];
  })();

  const documentPolicyReady = !!applicationLevel
    && degreeDocumentRequirements.isSuccess
    && currentDocs.length > 0;

  function handleClose() {
    const level = defaultStudyLevel(studyLevels);
    setStep("upload");
    setDocs({});
    setExtractedFields(new Set());
    setForm({ ...EMPTY_FORM, interestedLevel: level });
    setAnalysisError(null);
    setApplicationLevel(level);
    onClose();
  }

  function field(name: keyof typeof EMPTY_FORM) {
    return (value: string) => setForm((f) => ({ ...f, [name]: value }));
  }

  function selectApplicationLevel(level: string) {
    setApplicationLevel(level);
    setForm((current) => ({ ...current, interestedLevel: level }));
  }

  async function analyzeDocuments() {
    if (!providerDisclosure.accepted) return;
    const uploadedDocs = applicationAnalysisDocuments(docs);
    if (!uploadedDocs.length) { setAnalysisError(t("studentIntake.noFields")); return; }
    setStep("analyzing");
    setAnalysisError(null);
    try {
      const documents = await Promise.all(uploadedDocs.map(async doc => ({
        type: doc.isImage ? "image" : "pdf",
        data: await fileToBase64(doc.file), mediaType: doc.mediaType, label: doc.label,
      })));
      const response = await fetch(BASE_URL + "/api/ai/extract-document", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        signal: AbortSignal.timeout(125_000),
        body: JSON.stringify({ documents, appliedLevel: form.interestedLevel || applicationLevel, ...providerDisclosure.consent }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (["AI_PROVIDER_POLICY_REFRESH_REQUIRED", "AI_PROVIDER_CONSENT_REQUIRED"].includes(error?.error)) {
          throw new Error(providerDisclosure.refreshMessage);
        }
        throw new Error(response.status === 413 ? t("studentsPage.documentsTooLarge") : t("studentsPage.aiExtractionFailed"));
      }
      const { extracted, warnings }: ApplicationDocumentResponse = await response.json();
      if (extracted?.passportExpired === true) throw new Error(t("apply.passportExpired", { date: String(extracted.passportExpiry ?? "") }));
      const { gpa, email, phone, ...fields } = applicationDocumentFields(extracted);
      const nextForm = { ...form, ...fields };
      const found = new Set(Object.keys(fields));
      const grade = splitGpa(gpa);
      if (grade) {
        nextForm.gpa = grade.score;
        nextForm.gradingSystem = String(grade.scale);
        found.add("gpa");
      }
      if (email && !form.email) { nextForm.email = email; found.add("email"); }
      if (phone && !form.phone) {
        const sortedCodes = [...PHONE_CODES].sort((a, b) => b.code.length - a.code.length);
        const matched = sortedCodes.find(code => phone.startsWith(code.code));
        if (matched) nextForm.phoneCode = matched.code;
        nextForm.phone = matched ? phone.slice(matched.code.length).trim() : phone;
        found.add("phone");
      }
      if (!found.size) throw new Error(t("studentIntake.noFields"));
      setAnalysisError(warnings?.length ? warnings.join(" ") : null);
      setForm(nextForm);
      setExtractedFields(found);
      setStep("review");
    } catch (error) {
      setAnalysisError(error instanceof Error && error.name !== "TimeoutError" ? error.message : t("studentsPage.aiExtractionFailed"));
      setStep("upload");
    }
  }

  async function saveDocumentsForStudent(studentId: number, firstName: string, lastName: string) {
    const uploadedDocs = Object.values(docs);
    if (uploadedDocs.length === 0) return { uploaded: [] as string[], failed: [] as string[] };
    const docTypeLabel: Record<string, string> = {
      passport: "Passport", diploma: "Diploma", transcript: "Transcript", photo: "Photo", other: "Other",
    };
    const results = await Promise.all(
      uploadedDocs.map(async (d) => {
        const label = docTypeLabel[d.label?.toLowerCase()] ?? d.label ?? "Document";
        const docName = `${firstName}-${lastName}-${label}`;
        try {
          const { fileKey, mimeType, sizeBytes } = await uploadDocumentFile(d.file);
          await createDocumentRecord({
            name: docName,
            type: d.key,
            status: "pending",
            studentId,
            fileKey,
            mimeType,
            sizeBytes,
            originalFileName: d.file?.name ?? null,
          });
          return { label, uploaded: true };
        } catch (err) {
          console.error(`[STUDENTS] upload failed for ${label}:`, err);
          return { label, uploaded: false };
        }
      })
    );
    return {
      uploaded: results.filter((result) => result.uploaded).map((result) => result.label),
      failed: results.filter((result) => !result.uploaded).map((result) => result.label),
    };
  }

  function handleSubmit() {
    if (!validBranch) return;
    const missing: string[] = [];
    if (!form.firstName.trim()) missing.push("First Name");
    if (!form.lastName.trim()) missing.push("Last Name");
    if (!form.email.trim()) missing.push("Email");
    if (!form.phone.trim()) missing.push("Phone");
    if (!form.dateOfBirth.trim()) missing.push("Date of Birth");
    if (!form.gender.trim()) missing.push("Gender");
    if (!form.nationality.trim()) missing.push("Nationality");
    if (!form.motherName.trim()) missing.push("Mother's Name");
    if (!form.fatherName.trim()) missing.push("Father's Name");
    if (!form.passportNumber.trim()) missing.push("Passport Number");
    if (!form.passportIssueDate.trim()) missing.push("Issue Date");
    if (!form.passportExpiry.trim()) missing.push("Expiry Date");
    if (!form.interestedLevel.trim()) missing.push("Interested Level");
    if (missing.length > 0) {
      toast({ title: translateUi(uiLanguage, "Required fields missing"), description: missing.join(", "), variant: "destructive" });
      return;
    }
    const validationErrors = validateStudentIntakeForm(form);
    if (validationErrors.length > 0) {
      toast({ title: translateUi(uiLanguage, "Check student details"), description: validationErrors.join(" "), variant: "destructive" });
      return;
    }
    if (!documentPolicyReady) {
      toast({ title: translateUi(uiLanguage, "Document requirements unavailable"), description: translateUi(uiLanguage, "The selected level's document policy could not be verified. Please reload and try again."), variant: "destructive" });
      return;
    }
    if (Object.keys(docs).length === 0) {
      toast({
        title: translateUi(uiLanguage, "No documents uploaded"),
        description: translateUi(uiLanguage, "A student profile requires documents. Create this person as a lead until their documents are available."),
        variant: "destructive",
      });
      return;
    }
    const missingDocs = currentDocs.filter(dt => dt.required && !docs[dt.key]).map(dt => dt.label);
    if (missingDocs.length > 0) {
      toast({ title: translateUi(uiLanguage, "Required documents missing"), description: missingDocs.join(", "), variant: "destructive" });
      return;
    }
    const fullPhone = form.phone ? `${form.phoneCode} ${form.phone}` : null;
    createStudent.mutate(
      {
        data: {
          ...(chooseBranch ? { branchId: Number(branchId) } : {}),
          firstName: form.firstName,
          lastName: form.lastName,
          email: form.email || null,
          phone: fullPhone,
          nationality: form.nationality || null,
          dateOfBirth: form.dateOfBirth || null,
          gender: form.gender || null,
          passportNumber: form.passportNumber || null,
          passportIssueDate: form.passportIssueDate || null,
          passportExpiry: form.passportExpiry || null,
          motherName: form.motherName || null,
          fatherName: form.fatherName || null,
          address: form.address || null,
          highSchool: form.highSchool || null,
          graduationYear: form.graduationYear ? parseInt(form.graduationYear, 10) : null,
          gpa: form.gpa ? (form.gradingSystem ? `${form.gpa} / ${form.gradingSystem}` : form.gpa) : null,
          languageScore: form.languageScore || null,
          notes: form.notes || null,
          interestedLevel: form.interestedLevel || null,
          status: defaultStatus || "active",
        },
      },
      {
        onSuccess: async (createdStudent: any) => {
          const docCount = Object.keys(docs).length;
          if (docCount > 0) {
            const result = await saveDocumentsForStudent(createdStudent.id, form.firstName, form.lastName);
            if (result.failed.length > 0) {
              toast({
                title: translateUi(uiLanguage, "Student created, but document upload is incomplete"),
                description: translateUi(uiLanguage, "{value0}/{value1} documents added. Failed: {value2}. Please upload them again from the student profile.", undefined, { value0: String(result.uploaded.length), value1: String(docCount), value2: String(result.failed.join(", ")) }),
                variant: "destructive",
              });
            } else {
              toast({ title: translateUi(uiLanguage, "Student created"), description: translateUi(uiLanguage, "{value0} document{value1} added to profile.", undefined, { value0: String(result.uploaded.length), value1: String(result.uploaded.length !== 1 ? "s" : "") }) });
            }
          } else {
            toast({ title: translateUi(uiLanguage, "Student created successfully") });
          }
          handleClose();
          onSuccess();
          onCreated?.(createdStudent.id, createdStudent);
        },
        onError: (err: any) => {
          toast({ title: translateUi(uiLanguage, "Failed to create student"), description: isNonLatinNameError(err) ? t("common.latinOnlyName") : err?.message, variant: "destructive" });
        },
      }
    );
  }

  const uploadedCount = Object.keys(docs).length;
  const missingRequiredDocLabels = currentDocs.filter((doc) => doc.required && !docs[doc.key]).map((doc) => doc.label);
  const canProceedToForm = documentPolicyReady && uploadedCount > 0 && missingRequiredDocLabels.length === 0;
  const stepProgress = step === "upload" ? 33 : step === "analyzing" ? 66 : 100;
  const ef = extractedFields;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && step !== "analyzing") handleClose(); }}>
      <DialogContent
        className="max-sm:w-[calc(100%_-_1rem)] max-sm:rounded-xl sm:max-w-2xl max-h-[92dvh] flex flex-col p-0 gap-0 overflow-hidden motion-reduce:data-[state=open]:animate-none"
        onInteractOutside={(e) => { if (step === "analyzing") e.preventDefault(); }}
        onEscapeKeyDown={(e) => { if (step === "analyzing") e.preventDefault(); }}
      >
        <DialogHeader className="shrink-0 border-b border-border/50 px-4 pt-5 pb-4 pe-10 sm:px-6 sm:pe-12">
          <DialogTitle className="text-xl font-display">{t("studentsPage.addNewStudent")}</DialogTitle>
          <div className="mt-3 space-y-2">
            <Progress value={stepProgress} className="h-1.5" />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium">
              {[
                { id: "upload", label: t("stageDocUpload.uploadDocuments") },
                { id: "analyzing", label: translateUi(uiLanguage, "Analyzing") },
                { id: "review", label: t("catalogPage.review") },
              ].map((s) => (
                <span key={s.id} className={cn(step === s.id ? "text-primary" : "text-muted-foreground")}>
                  {s.label}
                </span>
              ))}
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          {step === "upload" && (
            <div className="space-y-4">
              {analysisError && <p role="alert" className="rounded-xl border border-destructive/30 p-3 text-sm text-destructive">{analysisError}</p>}
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">{translateUi(uiLanguage, "Application Level")}</p>
                <div className={cn(
                  "grid grid-cols-2 gap-2",
                  studyLevels.length <= 4 ? "sm:grid-cols-4" : "sm:grid-cols-3"
                )}>
                  {studyLevels.map((lv, idx) => (
                    <button
                      key={lv.key}
                      type="button"
                      onClick={() => selectApplicationLevel(lv.key)}
                      className={cn(
                        "rounded-xl border-2 px-3 py-2.5 text-center transition-all",
                        applicationLevel === lv.key
                          ? "border-primary bg-primary/5 shadow-sm"
                          : "border-border hover:border-primary/40 hover:bg-secondary/40"
                      )}
                    >
                      <span className={cn("text-[11px] font-bold px-1.5 py-0.5 rounded-md border", levelBadgeColor(idx))}>{lv.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-gradient-to-br from-violet-50 to-blue-50 border border-violet-100 rounded-2xl p-3 flex items-start gap-3">
                <Sparkles className="w-4 h-4 text-violet-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-foreground">{translateUi(uiLanguage, "AI Auto-Fill")}</p>
                  <p className="text-xs text-muted-foreground mt-0.5"> {translateUi(uiLanguage, "Upload documents — AI will read and fill the form.")} <span className="font-medium text-rose-600">{translateUi(uiLanguage, "Required")}</span> {translateUi(uiLanguage, "documents take priority.")} </p>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-sm font-semibold text-foreground">{translateUi(uiLanguage, "Required Documents")}</p>
                  <p className="text-xs text-muted-foreground">{uploadedCount}/{currentDocs.length} {translateUi(uiLanguage, "uploaded")}</p>
                </div>
                {degreeDocumentRequirements.isPending && (
                  <div className="mb-2 flex items-center gap-2 rounded-xl border border-border bg-secondary/30 p-3 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> {translateUi(uiLanguage, "Loading document requirements…")} </div>
                )}
                {degreeDocumentRequirements.isError && (
                  <div className="mb-2 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {translateUi(uiLanguage, "Document requirements could not be loaded. Student creation is disabled until this policy is available.")} </div>
                )}
                {degreeDocumentRequirements.isSuccess && currentDocs.length === 0 && (
                  <div className="mb-2 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {translateUi(uiLanguage, "No reviewed document policy exists for this level. Student creation is disabled.")} </div>
                )}
                <p className="text-[11px] text-muted-foreground mb-2">{APPLICATION_DOCUMENT_HELP_TEXT}</p>
                <div className={cn(
                  "grid gap-2",
                  currentDocs.length <= 5 ? "grid-cols-2 sm:grid-cols-5" : currentDocs.length <= 7 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2 sm:grid-cols-3"
                )}>
                  {currentDocs.map((dt) => (
                    <DropZone
                      key={dt.key}
                      docType={dt}
                      uploaded={docs[dt.key]}
                      onUpload={(doc) => setDocs((d) => ({ ...d, [dt.key]: doc }))}
                      onRemove={() => setDocs((d) => { const n = { ...d }; delete n[dt.key]; return n; })}
                    />
                  ))}
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
                <p className="text-xs text-amber-700"> {translateUi(uiLanguage, "Student profiles require documents. If you only have contact details, create the person as a lead from the Leads page.")} </p>
              </div>
            </div>
          )}

          {step === "analyzing" && (
            <div className="flex flex-col items-center justify-center py-16 gap-6">
              <div className="relative">
                <div className="w-20 h-20 rounded-full bg-gradient-to-br from-violet-100 to-blue-100 flex items-center justify-center">
                  <Sparkles className="w-10 h-10 text-violet-500" />
                </div>
                <div className="absolute inset-0 rounded-full border-4 border-violet-200 animate-ping opacity-40" />
              </div>
              <div className="text-center space-y-1">
                <p className="text-lg font-display font-semibold">{translateUi(uiLanguage, "AI is reading your documents…")}</p>
                <p className="text-sm text-muted-foreground"> {translateUi(uiLanguage, "Extracting information from")} {uploadedCount} {translateUi(uiLanguage, "document")}{uploadedCount !== 1 ? "s" : ""}
                </p>
              </div>
              <div className="flex flex-col gap-2 w-full max-w-xs">
                {Object.values(docs).map((d) => (
                  <div key={d.key} className="flex items-center gap-2 text-sm bg-secondary/50 rounded-lg px-3 py-2">
                    <Loader2 className="w-3.5 h-3.5 text-primary animate-spin shrink-0" />
                    <span className="text-sm text-muted-foreground">{translateUi(uiLanguage, "Analyzing")} {d.label}…</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === "review" && (
            <div className="space-y-6">
              {ef.size > 0 && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-start gap-2 dark:bg-emerald-900/20 dark:border-emerald-700/40">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <p className="text-xs text-emerald-700 dark:text-emerald-300">
                    <strong>{translateUi(uiLanguage, "AI extracted")} {ef.size} {translateUi(uiLanguage, "field")}{ef.size !== 1 ? "s" : ""} {translateUi(uiLanguage, "automatically.")}</strong>{" "} {translateUi(uiLanguage, "Fields marked")} <span className="bg-emerald-100 text-emerald-700 px-1 rounded font-semibold text-[10px]">AI ✓</span> {translateUi(uiLanguage, "were filled from documents. Review and complete any missing fields below.")} </p>
                </div>
              )}
              {analysisError && (
                <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-center gap-2 dark:bg-rose-900/20 dark:border-rose-700/40">
                  <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
                  <p role="status" className="text-xs text-rose-700 dark:text-rose-300">{analysisError}</p>
                </div>
              )}

              <section className="space-y-4">
                <div className="flex items-center gap-2 border-b border-border/50 pb-2">
                  <User className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-bold uppercase tracking-wide text-foreground">{translateUi(uiLanguage, "Personal Information")}</h3>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {chooseBranch && (
                    <div className="space-y-1.5 sm:col-span-2">
                      <label className="text-sm font-medium" htmlFor={formId + "-branch"}>{t("reporting.branch")} *</label>
                      <Select value={branchId} onValueChange={setBranchId} disabled={!branches.data?.length}>
                        <SelectTrigger id={formId + "-branch"} className="rounded-xl h-9" aria-required="true">
                          <SelectValue placeholder={branches.isLoading ? translateUi(uiLanguage, "Loading...") : t("staffAgents.selectBranches")} />
                        </SelectTrigger>
                        <SelectContent>
                          {branches.data?.map(b => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      {!branches.isLoading && !branches.data?.length && (
                        <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
                          {t("staffAgents.noBranches")}
                          <Button type="button" variant="outline" size="sm" onClick={() => void branches.refetch()}>{t("reporting.retry")}</Button>
                        </div>
                      )}
                    </div>
                  )}
                  <FormField required label={t("studentsPage.firstName")} value={form.firstName} onChange={field("firstName")} placeholder={t("studentsPage.firstNamePlaceholder")} aiExtracted={ef.has("firstName")} latinUppercase />
                  <FormField required label={t("studentsPage.lastName")} value={form.lastName} onChange={field("lastName")} placeholder={t("studentsPage.lastNamePlaceholder")} aiExtracted={ef.has("lastName")} latinUppercase />
                  <FormField required label={translateUi(uiLanguage, "Email")} value={form.email} onChange={field("email")} placeholder={translateUi(uiLanguage, "email@example.com")} type="email" aiExtracted={ef.has("email")} />
                  <div className="space-y-1.5">
                    <Label htmlFor={formId + "-phone"} className="font-semibold text-sm flex items-center"> {translateUi(uiLanguage, "Phone")}<span className="text-destructive ml-0.5">*</span>
                      {ef.has("phone") && <AiBadge />}
                    </Label>
                    <div className="flex gap-1.5">
                      <PhoneCodePicker value={form.phoneCode} onChange={field("phoneCode")} triggerClassName="w-[100px] h-9 shrink-0" />
                      <Input id={formId + "-phone"} type="tel" autoComplete="tel-national"
                        value={form.phone}
                        onChange={(e) => setForm(f => ({ ...f, phone: e.target.value }))}
                        placeholder="555 000 0000"
                        className={cn("rounded-xl flex-1", ef.has("phone") && "border-emerald-300 bg-emerald-50/40 focus-visible:ring-emerald-400")}
                      />
                    </div>
                  </div>
                  <FormField required label={translateUi(uiLanguage, "Date of Birth")} value={form.dateOfBirth} onChange={field("dateOfBirth")} type="date" aiExtracted={ef.has("dateOfBirth")} />
                  <div>
                    <Label htmlFor={formId + "-gender"} className="text-xs font-medium text-muted-foreground flex items-center gap-1">{translateUi(uiLanguage, "Gender")}<span className="text-destructive ml-0.5">*</span></Label>
                    <select id={formId + "-gender"} aria-required="true"
                      value={form.gender}
                      onChange={(e) => field("gender")(e.target.value)}
                      className="mt-1 flex h-10 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                    >
                      <option value="">{translateUi(uiLanguage, "Select…")}</option>
                      <option value="female">{t("studentsPage.female")}</option>
                      <option value="male">{t("studentsPage.male")}</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor={formId + "-nationality"} className="text-xs font-medium text-muted-foreground flex items-center gap-1"> {translateUi(uiLanguage, "Nationality")}<span className="text-destructive ml-0.5">*</span>
                      {ef.has("nationality") && <span className="text-xs bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full font-medium">AI ✓</span>}
                    </Label>
                    <div className="mt-1">
                      <NationalityCombobox id={formId + "-nationality"} value={form.nationality} onChange={field("nationality")} countries={allCountries} />
                    </div>
                  </div>
                  <FormField required label={t("studentsPage.motherName")} value={form.motherName} onChange={field("motherName")} placeholder={t("studentsPage.motherNamePlaceholder")} aiExtracted={ef.has("motherName")} latinUppercase />
                  <FormField required label={t("studentsPage.fatherName")} value={form.fatherName} onChange={field("fatherName")} placeholder={t("studentsPage.fatherNamePlaceholder")} aiExtracted={ef.has("fatherName")} latinUppercase />
                  <div className="sm:col-span-2">
                    <FormField label={t("studentsPage.address")} value={form.address} onChange={field("address")} placeholder={t("studentsPage.addressPlaceholder")} aiExtracted={ef.has("address")} />
                  </div>
                </div>
              </section>

              <section className="space-y-4">
                <div className="flex items-center gap-2 border-b border-border/50 pb-2">
                  <span className="text-base leading-none">🛂</span>
                  <h3 className="text-sm font-bold uppercase tracking-wide text-foreground">{translateUi(uiLanguage, "Passport / Identity")}</h3>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <FormField required label={translateUi(uiLanguage, "Passport Number")} value={form.passportNumber} onChange={field("passportNumber")} placeholder={translateUi(uiLanguage, "e.g. AB1234567")} aiExtracted={ef.has("passportNumber")} />
                  </div>
                  <FormField required label={translateUi(uiLanguage, "Issue Date")} value={form.passportIssueDate} onChange={field("passportIssueDate")} type="date" aiExtracted={ef.has("passportIssueDate")} />
                  <FormField required label={translateUi(uiLanguage, "Expiry Date")} value={form.passportExpiry} onChange={field("passportExpiry")} type="date" aiExtracted={ef.has("passportExpiry")} />
                </div>
              </section>

              <section className="space-y-4">
                <div className="flex items-center gap-2 border-b border-border/50 pb-2">
                  <GraduationCap className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-bold uppercase tracking-wide text-foreground">{translateUi(uiLanguage, "Education")}</h3>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label htmlFor={formId + "-level"} className="font-semibold text-sm">{translateUi(uiLanguage, "Interested Level")}</Label>
                    <Select value={form.interestedLevel} onValueChange={selectApplicationLevel}>
                      <SelectTrigger id={formId + "-level"} className="rounded-xl h-9">
                        <SelectValue placeholder={translateUi(uiLanguage, "Select level...")} />
                      </SelectTrigger>
                      <SelectContent>
                        {studyLevels.map(l => <SelectItem key={l.key} value={l.key}>{l.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <FormField label={translateUi(uiLanguage, "High School")} value={form.highSchool} onChange={field("highSchool")} placeholder={translateUi(uiLanguage, "e.g. Ankara Fen Lisesi")} aiExtracted={ef.has("highSchool")} />
                  </div>
                  {isMasterOrHigher(applicationLevel) && (
                    <div className="sm:col-span-2">
                      <FormField label={translateUi(uiLanguage, "University (Bachelor)")} value={form.universityBachelor} onChange={field("universityBachelor")} placeholder={translateUi(uiLanguage, "e.g. Istanbul University")} aiExtracted={ef.has("universityBachelor")} />
                    </div>
                  )}
                  {isDoctorate(applicationLevel) && (
                    <div className="sm:col-span-2">
                      <FormField label={translateUi(uiLanguage, "University (Master)")} value={form.universityMaster} onChange={field("universityMaster")} placeholder={translateUi(uiLanguage, "e.g. Bogazici University")} aiExtracted={ef.has("universityMaster")} />
                    </div>
                  )}
                  <FormField label={translateUi(uiLanguage, "Graduation Year")} value={form.graduationYear} onChange={field("graduationYear")} placeholder="e.g. 2022" aiExtracted={ef.has("graduationYear")} />
                  <div className="space-y-1.5">
                    <Label className="font-semibold text-sm flex items-center"> {translateUi(uiLanguage, "GPA")}{ef.has("gpa") && <AiBadge />}
                    </Label>
                    <GpaPairInput score={form.gpa} scale={form.gradingSystem} onChange={(gpa,gradingSystem)=>setForm(f=>({...f,gpa,gradingSystem}))}/>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="space-y-1"><Label>{t("exams.languageScore")}</Label><ExamScoreInput value={form.languageScore} onChange={value=>field("languageScore")(value)}/></div>
                  </div>
                </div>
              </section>

              <section className="space-y-4">
                <div className="flex items-center gap-2 border-b border-border/50 pb-2">
                  <FileUp className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wide">{translateUi(uiLanguage, "Documents")}</h3>
                </div>
                <div className="flex items-center justify-between">
                  <p className="text-xs text-muted-foreground">{Object.keys(docs).length}/{currentDocs.length} {translateUi(uiLanguage, "uploaded")}</p>
                </div>
                <div className={cn(
                  "grid gap-2",
                  currentDocs.length <= 5 ? "grid-cols-2 sm:grid-cols-5" : currentDocs.length <= 7 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2 sm:grid-cols-3"
                )}>
                  {currentDocs.map((dt) => (
                    <DropZone
                      key={dt.key}
                      docType={dt}
                      uploaded={docs[dt.key]}
                      onUpload={(doc) => setDocs((d) => ({ ...d, [dt.key]: doc }))}
                      onRemove={() => setDocs((d) => { const n = { ...d }; delete n[dt.key]; return n; })}
                    />
                  ))}
                </div>
              </section>

              <div className="space-y-1.5">
                <Label className="font-semibold text-sm">{translateUi(uiLanguage, "Notes")}</Label>
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder={t("studentsPage.additionalNotesPlaceholder")}
                  rows={2}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-none"
                />
              </div>
            </div>
          )}
          {providerDisclosure.disclosure}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/50 px-4 pt-3 pb-4 sm:px-6">
          {step === "upload" && (
            <>
              <Button variant="ghost" onClick={handleClose} className="rounded-xl">{translateUi(uiLanguage, "Cancel")}</Button>
              <div className="flex min-w-0 flex-wrap gap-2">
                <Button variant="outline" onClick={() => { setAnalysisError(null); setStep("review"); }} disabled={!canProceedToForm} className="whitespace-normal rounded-xl text-muted-foreground"> {translateUi(uiLanguage, "Skip AI Analysis")} </Button>
                <Button
                  onClick={analyzeDocuments}
                  disabled={!canProceedToForm || !providerDisclosure.accepted}
                  className="whitespace-normal rounded-xl gap-2 bg-gradient-to-r from-violet-600 to-blue-600 hover:from-violet-700 hover:to-blue-700 text-white border-0"
                >
                  <Sparkles className="w-4 h-4" /> {translateUi(uiLanguage, "Analyze")} {uploadedCount > 0 ? translateUi(uiLanguage, "{value0} Doc{value1}", undefined, { value0: String(uploadedCount), value1: String(uploadedCount !== 1 ? "s" : "") }) : translateUi(uiLanguage, "Documents")}
                </Button>
              </div>
            </>
          )}
          {step === "analyzing" && (
            <div className="w-full flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
            </div>
          )}
          {step === "review" && (
            <>
              <Button variant="outline" onClick={() => setStep("upload")} className="rounded-xl gap-2">
                <ChevronLeft className="w-4 h-4" /> {translateUi(uiLanguage, "Back")} </Button>
              <Button
                onClick={handleSubmit}
                disabled={!validBranch || createStudent.isPending || !documentPolicyReady || !form.firstName.trim() || !form.lastName.trim() || !form.email.trim() || !form.phone.trim() || !form.dateOfBirth.trim() || !form.gender.trim() || !form.nationality.trim() || !form.motherName.trim() || !form.fatherName.trim() || !form.passportNumber.trim() || !form.passportIssueDate.trim() || !form.passportExpiry.trim() || !form.interestedLevel.trim()}
                className="rounded-xl gap-2"
              >
                {createStudent.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} {translateUi(uiLanguage, "Create Student")} </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
