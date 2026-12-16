import { ApplicationReviewNotice } from "@/components/ApplicationReviewNotice";
import { applicationReviewPending } from "@/lib/applicationEligibilityOutcome";
import { useDocumentAiDisclosure } from "@/components/DocumentAiDisclosure";
import { GpaInput } from "@/components/GpaInput";
import { applicationAnalysisDocuments, applicationDocumentFields, type ApplicationDocumentResponse } from "@/lib/applicationDocumentReview";
import { ExamScoreInput } from "@/components/ExamScoreInput";
import { StudentDocumentIntake } from "@/components/StudentDocumentIntake";
import { applicationDocumentLabel } from "@/lib/applicationDocumentLabel";
import "./applicationDocuments.css";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { lazy, Suspense, useState, useEffect, useRef, useMemo } from "react";
import { useProgramDocRequirements, useResolveDocMeta } from "@/lib/programDocTypes";
import { toLatinUpper, digitsOnly } from "@/lib/textTransform";
import { useLocation } from "wouter";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { customFetch } from "@workspace/api-client-react";
import { findEquivalentDoc, getDocEquivalenceGroup } from "@workspace/doc-equivalence";
import { useAuth } from "@/hooks/use-auth";
import {
  sanitizeFileName,
  validateApplicationDocumentFileObj as validateFile,
} from "@/lib/fileUploadValidation";
import { PHONE_CODES, FALLBACK_COUNTRIES } from "@/lib/nationalities";
import { PhoneCodePicker } from "@/components/ui/phone-code-picker";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  GraduationCap, Users, ChevronRight, X, CheckCircle2, Loader2, Sparkles,
  AlertTriangle, FileText, Camera,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { MAX_DOCUMENT_PARTS, isSingleImageDocumentType, mergeDocumentParts } from "@/lib/documentPartMerge";
import { useQueryClient } from "@tanstack/react-query";
import { createDocumentRecord, uploadDocumentFile } from "@/lib/uploadDocumentFile";
import { submitOwnProgramApplication, type SavedStudentUploads } from "@/lib/studentProgramApplication";
import { applicationCreationErrorToast } from "@/components/ApplicationCreationErrorToast";

export type PublicApplicationProgram = {
  id: number;
  name: string;
  degree?: string | null;
  universityName: string;
  universityCountry?: string | null;
};

const DocumentScanner = lazy(() => import("@/components/LazyDocumentScanner"));

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, '') || '';

type DocKey = string;

interface DocType { key: DocKey; labelKey: string; icon: string; accept: string; required: boolean; subtitleKey?: string; label?: string }

function displayLabel(t: (key: string) => string, doc: DocType) {
  return applicationDocumentLabel(t, doc.key, doc.label, doc.labelKey);
}

const DEGREE_DOC_MAP: Record<string, DocType[]> = {
  associate: [
    { key: "hs_diploma", labelKey: "apply.docLabel_hs_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "hs_transcript", labelKey: "apply.docLabel_hs_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "language_proof", labelKey: "apply.docLabel_language_proof", icon: "🌐", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifAvailable" },
  ],
  bachelors: [
    { key: "hs_diploma", labelKey: "apply.docLabel_hs_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "hs_transcript", labelKey: "apply.docLabel_hs_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "language_proof", labelKey: "apply.docLabel_language_proof", icon: "🌐", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifAvailable" },
  ],
  masters: [
    { key: "bachelor_diploma", labelKey: "apply.docLabel_bachelor_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "bachelor_transcript", labelKey: "apply.docLabel_bachelor_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "equivalency_letter", labelKey: "apply.docLabel_equivalency_letter", icon: "📜", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_recognition" },
    { key: "cv", labelKey: "apply.docLabel_cv", icon: "📄", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifRequired" },
    { key: "sop", labelKey: "apply.docLabel_sop", icon: "✍️", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifRequired" },
    { key: "language_proof", labelKey: "apply.docLabel_language_proof", icon: "🌐", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifAvailable" },
  ],
  doctorate: [
    { key: "bachelor_diploma", labelKey: "apply.docLabel_bachelor_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "bachelor_transcript", labelKey: "apply.docLabel_bachelor_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "master_diploma", labelKey: "apply.docLabel_master_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "master_transcript", labelKey: "apply.docLabel_master_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "equivalency_letter", labelKey: "apply.docLabel_equivalency_letter", icon: "📜", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_recognition" },
    { key: "cv", labelKey: "apply.docLabel_cv", icon: "📄", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifRequired" },
    { key: "sop", labelKey: "apply.docLabel_sop", icon: "✍️", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifRequired" },
    { key: "language_proof", labelKey: "apply.docLabel_language_proof", icon: "🌐", accept: ".pdf,.jpg,.jpeg,.png", required: false, subtitleKey: "apply.docSub_ifAvailable" },
  ],
  language: [
    { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "hs_diploma", labelKey: "apply.docLabel_hs_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: false },
    { key: "hs_transcript", labelKey: "apply.docLabel_hs_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: false },
    { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: false },
  ],
  foundation: [
    { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
    { key: "hs_diploma", labelKey: "apply.docLabel_hs_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: false },
    { key: "hs_transcript", labelKey: "apply.docLabel_hs_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: false },
    { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: false },
  ],
};

const DEFAULT_DOC_TYPES: DocType[] = [
  { key: "passport", labelKey: "apply.docLabel_passport", icon: "🛂", accept: ".pdf,.jpg,.jpeg,.png", required: true },
  { key: "hs_diploma", labelKey: "apply.docLabel_hs_diploma", icon: "🎓", accept: ".pdf,.jpg,.jpeg,.png", required: false },
  { key: "hs_transcript", labelKey: "apply.docLabel_hs_transcript", icon: "📋", accept: ".pdf,.jpg,.jpeg,.png", required: false },
  { key: "photo", labelKey: "apply.docLabel_photo", icon: "📷", accept: ".pdf,.jpg,.jpeg,.png", required: false },
];

function getDocTypesForDegree(degree: string | null | undefined): DocType[] {
  if (!degree) return DEFAULT_DOC_TYPES;
  const normalized = degree.toLowerCase().replace(/['''`\s.]/g, "");
  if (normalized.includes("associate")) return DEGREE_DOC_MAP.associate;
  if (normalized.includes("bachelor")) return DEGREE_DOC_MAP.bachelors;
  if (normalized.includes("master")) return DEGREE_DOC_MAP.masters;
  if (normalized.includes("doctor") || normalized.includes("phd") || normalized.includes("doctorate")) return DEGREE_DOC_MAP.doctorate;
  if (normalized.includes("language")) return DEGREE_DOC_MAP.language;
  if (normalized.includes("foundation")) return DEGREE_DOC_MAP.foundation;
  return DEFAULT_DOC_TYPES;
}
export type UploadedDoc = { key: string; label: string; file: File; base64: string; mediaType: string; isImage: boolean; partCount?: number };

function compressImage(file: File, maxWidth = 1600, quality = 0.78): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let { width, height } = img;
        if (width > maxWidth) { height = Math.round((height * maxWidth) / width); width = maxWidth; }
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality).split(",")[1]);
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function prepareDoc(file: File): Promise<{ base64: string; mediaType: string; isImage: boolean }> {
  if (file.type.startsWith("image/")) {
    return { base64: await compressImage(file), mediaType: "image/jpeg", isImage: true };
  }
  return { base64: await fileToBase64(file), mediaType: file.type || "application/pdf", isImage: false };
}

export function DropZone({ docType, uploaded, onUpload, onRemove, applicationSession, onProcessing }: {
  onProcessing?: (busy:boolean)=>void;
  docType: DocType;
  uploaded?: UploadedDoc;
  onUpload: (d: UploadedDoc) => void;
  onRemove: () => void;
  applicationSession: string;
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [merging, setMerging] = useState(false);
  const { toast } = useToast();
  const title = displayLabel(t, docType);

  async function handleFiles(files: File[]) {
    if (merging || files.length === 0) return;
    const labelText = docType.label ?? t(docType.labelKey);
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
      const validation = validateFile(file);
      if (!validation.valid) {
        toast({ title: t("apply.fileError"), description: validation.message, variant: "destructive" });
        return;
      }
      safeFiles.push(new File([file], sanitizeFileName(file.name), { type: file.type }));
    }

    setMerging(true);
    onProcessing?.(true);
    try {
      const prepared = await Promise.all(safeFiles.map(prepareDoc));
      if (!uploaded && prepared.length === 1) {
        onUpload({ key: docType.key, label: labelText, file: safeFiles[0], ...prepared[0], partCount: 1 });
        return;
      }
      const merged = await mergeDocumentParts({
        documentType: docType.key,
        label: labelText,
        publicSessionToken: applicationSession,
        parts: [
          ...(uploaded ? [{ file: uploaded.file, mediaType: uploaded.mediaType }] : []),
          ...safeFiles.map((file, index) => ({ file, mediaType: prepared[index].mediaType })),
        ],
      });
      onUpload({
        key: docType.key,
        label: labelText,
        file: merged.file,
        base64: merged.base64,
        mediaType: merged.mediaType,
        isImage: false,
        partCount: currentPartCount + files.length,
      });
    } catch (error) {
      toast({ title: translateUi(uiLanguage, "Documents could not be combined"), description: error instanceof Error ? error.message : translateUi(uiLanguage, "Please try again."), variant: "destructive" });
    } finally {
      setMerging(false);
      onProcessing?.(false);
    }
  }

  async function handleFile(file: File) {
    await handleFiles([file]);
  }

  if (uploaded) {
    return (
      <div className="relative flex flex-col items-center gap-1.5 p-3 border-2 border-green-300 bg-green-50 dark:bg-green-950/30 rounded-2xl text-center min-h-[110px] justify-center">
        <button type="button" aria-label={t("common.remove")+" "+title} disabled={merging} onClick={onRemove} className="absolute top-2 right-2 w-5 h-5 bg-destructive/10 hover:bg-destructive/20 text-destructive rounded-full flex items-center justify-center">
          <X className="w-3 h-3" />
        </button>
        <CheckCircle2 className="w-5 h-5 text-green-500" />
        <p className="text-xs font-semibold text-foreground truncate max-w-[90px]">{uploaded.file.name}</p>
        {(uploaded.partCount || 1) > 1 && <p className="text-[10px] font-medium text-green-700">{uploaded.partCount} {translateUi(uiLanguage, "parts combined")}</p>}
        <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-medium">{title}</span>
        {!isSingleImageDocumentType(docType.key) && (
          <div className="flex items-center gap-2">
            <button type="button" disabled={merging} onClick={() => inputRef.current?.click()} className="text-[10px] font-semibold text-primary hover:underline disabled:opacity-50">
              {merging ? translateUi(uiLanguage, "Combining...") : translateUi(uiLanguage, "+ Add part")}
            </button>
            <button type="button" disabled={merging} onClick={() => setScannerOpen(true)} className="text-[10px] font-semibold text-primary hover:underline disabled:opacity-50">{translateUi(uiLanguage, "Scan")}</button>
          </div>
        )}
        <input ref={inputRef} type="file" multiple={!isSingleImageDocumentType(docType.key)} accept={docType.accept} className="hidden"
          onChange={(e) => { void handleFiles(Array.from(e.target.files || [])); e.target.value = ""; }} />
        {scannerOpen && <Suspense fallback={null}><DocumentScanner open onClose={() => setScannerOpen(false)} baseName={docType.key} onCapture={handleFile} /></Suspense>}
      </div>
    );
  }

  return (
    <div
      className={`flex flex-col items-center gap-1.5 p-3 border-2 border-dashed rounded-2xl text-center cursor-pointer min-h-[110px] justify-center transition-all
        ${docType.required
          ? (dragging ? "border-primary bg-primary/10" : "border-rose-200 hover:border-primary/50 hover:bg-secondary/50")
          : (dragging ? "border-primary bg-primary/10" : "border-blue-200 border-dashed hover:border-primary/50 hover:bg-secondary/50")
        }`}
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); void handleFiles(Array.from(e.dataTransfer.files)); }}
    >
      <span className="text-2xl">{docType.icon}</span>
      <button type="button" disabled={merging} className="text-xs font-semibold text-foreground whitespace-normal break-words max-w-full hover:underline">{title}</button>
      {docType.subtitleKey && <span className="text-[10px] text-muted-foreground">{t(docType.subtitleKey)}</span>}
      {docType.required
        ? <span className="text-[10px] bg-rose-100 text-rose-600 px-1.5 py-0.5 rounded-full font-semibold dark:bg-rose-900/40 dark:text-rose-300">{t("apply.required")}</span>
        : <span className="text-[10px] bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400 px-1.5 py-0.5 rounded-full font-medium">{t("apply.optional")}</span>
      }
      <input ref={inputRef} type="file" multiple={!isSingleImageDocumentType(docType.key)} accept={docType.accept} className="hidden"
        onChange={(e) => { void handleFiles(Array.from(e.target.files || [])); e.target.value = ""; }} />
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setScannerOpen(true); }}
        className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-primary hover:underline"
      >
        <Camera className="w-3 h-3" />
        {t("scanner.scanWithCamera")}
      </button>
      {scannerOpen && <Suspense fallback={null}><DocumentScanner open onClose={() => setScannerOpen(false)} baseName={docType.key} onCapture={handleFile} /></Suspense>}
    </div>
  );
}
function AiBadge() {
  return <span className="ml-1.5 text-[10px] bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 px-1.5 py-0.5 rounded-full font-semibold tracking-wide">AI</span>;
}

function MissingHint({ label }: { label: string }) {
  return (
    <span className="ml-1.5 inline-flex items-center" title={label} aria-label={label}>
      <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
    </span>
  );
}

const PASSPORT_EXTRACTED_FIELDS = new Set<string>([
  "passportNumber", "passportIssueDate", "passportExpiry",
  "dateOfBirth", "nationality", "motherName", "fatherName", "address",
]);
const DIPLOMA_EXTRACTED_FIELDS = new Set<string>([
  "highSchool", "graduationYear", "gpa",
]);

type ApplyStep = "personal" | "documents" | "analyzing" | "review" | "success";

const EMPTY_FORM = {
  firstName: "", lastName: "", email: "", phone: "", phoneCode: "",
  nationality: "", dateOfBirth: "", gender: "", notes: "",
  motherName: "", fatherName: "", passportNumber: "",
  passportIssueDate: "", passportExpiry: "",
  address: "", highSchool: "", graduationYear: "", gpa: "", languageScore: "",
};

function StepIndicator({ current, steps }: { current: number; steps: string[] }) {
  return (
    <div className="application-steps flex items-center justify-center gap-2 mb-2">
      {steps.map((label, i) => (
        <div key={i} className="flex items-center gap-2">
          <div aria-current={i === current ? "step" : undefined} className={`flex items-center gap-1.5 ${i <= current ? "text-primary" : "text-muted-foreground"}`}>
            <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-all
              ${i < current ? "bg-primary text-white border-primary" : i === current ? "border-primary text-primary bg-primary/10" : "border-muted-foreground/30 text-muted-foreground/50"}`}>
              {i < current ? <CheckCircle2 className="w-4 h-4" /> : i + 1}
            </div>
            <span className="text-xs font-medium sr-only sm:not-sr-only">{label}</span>
          </div>
          {i < steps.length - 1 && (
            <div className={`w-8 h-0.5 rounded-full transition-all ${i < current ? "bg-primary" : "bg-muted-foreground/20"}`} />
          )}
        </div>
      ))}
    </div>
  );
}

function splitPhoneNumber(full: string | null | undefined, fallbackCode: string): { code: string; number: string } {
  if (!full) return { code: fallbackCode, number: "" };
  const trimmed = String(full).trim();
  if (!trimmed) return { code: fallbackCode, number: "" };
  const sortedCodes = Array.from(new Set(PHONE_CODES.map(p => p.code))).sort((a, b) => b.length - a.length);
  for (const c of sortedCodes) {
    if (trimmed.startsWith(c)) return { code: c, number: trimmed.slice(c.length).trim() };
  }
  return { code: fallbackCode, number: trimmed };
}

interface ExistingDocInfo {
  id: number;
  name: string;
  status: string;
  mimeType: string | null;
  createdAt: string;
  type: string;
}

export default function PublicProgramApplicationDialog({ open, onClose, program, studentPortal = false, initialNationality = "" }: { open: boolean; onClose: () => void; program: PublicApplicationProgram | null; studentPortal?: boolean; initialNationality?: string }) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t, localePath } = useI18n();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { user } = useAuth(false);
  const queryClient = useQueryClient();
  const savedStudentUploads = useRef<SavedStudentUploads>(new Map());
  const isLoggedInStudent = !!user && user.role === "student";
  const [step, setStep] = useState<ApplyStep>(studentPortal ? "documents" : "personal");
  const [reviewPending,setReviewPending] = useState(false);
  const [passportRenewal, setPassportRenewal] = useState<{ applicationId: number; reason: string } | null>(null);
  const [passportUpdates, setPassportUpdates] = useState({ email: false, whatsapp: false });
  const isTurkish = uiLanguage === "tr";
  const [docs, setDocs] = useState<Record<string, UploadedDoc>>({});
  const [form, setForm] = useState({ ...EMPTY_FORM, nationality: initialNationality });
  // SIT student-information questions (Review & Submit step only).
  const [sitInfo, setSitInfo] = useState({ transferStudent: false, hasTcId: false, hasBlueCard: false });
  const [extracted, setExtracted] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [leadId, setLeadId] = useState<number | null>(null);
  const [creatingLead, setCreatingLead] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [allCountries, setAllCountries] = useState<Array<{ id: number; name: string; code?: string; flagEmoji?: string | null }>>([]);
  const [existingDocs, setExistingDocs] = useState<ExistingDocInfo[]>([]);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileVersion, setProfileVersion] = useState<string | null | undefined>(undefined);
  const [studentIntakeType,setStudentIntakeType]=useState<string|null>(null);
  const [studentIntakeRevision,setStudentIntakeRevision]=useState(0);
  const [studentIntakeDocumentIds,setStudentIntakeDocumentIds]=useState<number[]>([]);
  useEffect(()=>{setStudentIntakeDocumentIds([]);setStudentIntakeType(null);},[open,program?.id]);
  const applicationSessionRef = useRef(
    globalThis.crypto?.randomUUID?.() || `app-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  const providerDisclosure = useDocumentAiDisclosure(open && !isLoggedInStudent && step === "documents", docs, applicationSessionRef.current);

  useEffect(() => {
    if (open && studentPortal) setStep('documents');
  }, [open, studentPortal, program?.id]);

  useEffect(() => {
    if (open && allCountries.length === 0) {
      fetch(`${import.meta.env.BASE_URL}api/countries?limit=500`).then(r => r.json()).then(d => {
        if (d?.data) setAllCountries(d.data);
      }).catch(() => {});
    }
  }, [open]);

  useEffect(() => {
    if (!open || !isLoggedInStudent) return;
    let cancelled = false;
    (async () => {
      try {
        const [profileResponse, docsResp] = await Promise.all([
          customFetch<any>("/api/students/me", { method: "GET" }).catch(error => {
            if (error?.status === 404) return null;
            throw error;
          }),
          customFetch<any[]>("/api/documents", { method: "GET" }).catch(() => []),
        ]);
        if (cancelled) return;
        const profile = profileResponse && typeof profileResponse === 'object' ? profileResponse : {};
        setProfileVersion(profileResponse === null ? null : profileResponse?.profileVersion);
        if (profile && typeof profile === "object") {
          const phoneStr = (profile as any).phone || user?.phone || "";
          const { code, number } = splitPhoneNumber(phoneStr, "");
          setForm(f => ({
            ...f,
            firstName: (profile as any).firstName || user?.firstName || f.firstName,
            lastName: (profile as any).lastName || user?.lastName || f.lastName,
            email: user?.email || (profile as any).email || f.email,
            phone: number || f.phone,
            phoneCode: code || f.phoneCode,
            nationality: (profile as any).nationality || f.nationality,
            dateOfBirth: (profile as any).dateOfBirth || f.dateOfBirth,
            gender: (profile as any).gender || f.gender,
            motherName: (profile as any).motherName || f.motherName,
            fatherName: (profile as any).fatherName || f.fatherName,
            passportNumber: (profile as any).passportNumber || f.passportNumber,
            passportIssueDate: (profile as any).passportIssueDate || f.passportIssueDate,
            passportExpiry: (profile as any).passportExpiry || f.passportExpiry,
            address: (profile as any).address || f.address,
            highSchool: (profile as any).highSchool || f.highSchool,
            graduationYear: (profile as any).graduationYear ? String((profile as any).graduationYear) : f.graduationYear,
            gpa: (profile as any).gpa || f.gpa,
            languageScore: (profile as any).languageScore || f.languageScore,
          }));
        }
        const list = Array.isArray(docsResp) ? docsResp : [];
        const all: ExistingDocInfo[] = [];
        for (const d of list) {
          if (!d?.type || d.deletedAt || d.status === "rejected") continue;
          all.push({
            id: d.id,
            name: d.name || d.type,
            status: d.status || "pending",
            mimeType: d.mimeType ?? null,
            createdAt: d.createdAt || new Date(0).toISOString(),
            type: String(d.type),
          });
        }
        setExistingDocs(all);
        setProfileLoaded(true);
      } catch (e) {
        console.error("[ApplyDialog] Failed to load student profile/docs:", e);
        setProfileLoaded(false);
        setProfileVersion(undefined);
        setAiError(t("common.error"));
      }
    })();
    return () => { cancelled = true; };
  }, [open, isLoggedInStudent, user?.id, studentIntakeRevision]);

  // Pull the effective program+degree document policy from the catalog.
  // A configured empty list stays empty; a failed request is fail-closed.
  const {
    data: programReqs = [],
    isFetched: programReqsFetched,
    isLoading: programReqsLoading,
    isError: programReqsError,
  } = useProgramDocRequirements(program?.id);
  const resolveDocMeta = useResolveDocMeta();
  const docTypes: DocType[] = useMemo(() => {
    if (programReqsError) return [];
    if (program?.id && programReqsFetched) {
      return [...programReqs]
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map(req => {
          const meta = resolveDocMeta(req.documentType);
          return {
            key: meta.key,
            label: meta.label,
            labelKey: `apply.docLabel_${meta.key}`,
            icon: meta.icon,
            accept: meta.accept,
            required: !!req.mandatory,
          } as DocType;
        });
    }
    return program?.id ? [] : getDocTypesForDegree(program?.degree);
  }, [programReqs, programReqsFetched, programReqsError, program?.id, program?.degree, resolveDocMeta]);
  // An explicitly empty catalog policy has no mandatory requirements. Still
  // let portal students provide supporting evidence for the AI review.
  const uploadDocTypes: DocType[] = studentPortal && programReqsFetched && !programReqsLoading && !programReqsError && docTypes.length === 0
    ? [{ key: 'other', labelKey: 'docTypes.other_certificates_documents', icon: '📄', accept: '.pdf,.jpg,.jpeg,.png', required: false }]
    : docTypes;
  const requiredDocs = docTypes.filter(d => d.required);
  const reusableForProgram: Record<string, ExistingDocInfo> = {};
  for (const dt of docTypes) {
    if (docs[dt.key]) continue;
    const ex = findEquivalentDoc(dt.key, existingDocs, (a, b) =>
      new Date(a.createdAt).getTime() >= new Date(b.createdAt).getTime() ? a : b,
    );
    if (ex) reusableForProgram[dt.key] = ex;
  }
  const newUploadsCount = Object.keys(docs).length;
  const reusedCount = Object.keys(reusableForProgram).length;
  const uploadedCount = newUploadsCount + reusedCount;
  const totalCount = uploadDocTypes.length;
  const missingRequired = requiredDocs.filter(d => !docs[d.key] && !reusableForProgram[d.key]);
  const missingLabels = missingRequired.map(doc => displayLabel(t, doc)).join(", ");
  const intakeDoc = uploadDocTypes.find(doc => doc.key === studentIntakeType);
  const allRequiredOnFile =
    isLoggedInStudent &&
    profileLoaded &&
    requiredDocs.length > 0 &&
    missingRequired.length === 0 &&
    newUploadsCount === 0 &&
    requiredDocs.every(d => reusableForProgram[d.key]);

  const stepIndex = step === "personal" ? 0 : step === "documents" || step === "analyzing" ? 1 : step === "review" ? 2 : 2;

  function reset() {
    savedStudentUploads.current.clear();
    setStudentIntakeType(null);
    applicationSessionRef.current = globalThis.crypto?.randomUUID?.() || `app-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setStep("personal");
    setDocs({});
    setPassportRenewal(null);
    setPassportUpdates({ email: false, whatsapp: false });
    setForm({ ...EMPTY_FORM, nationality: initialNationality });
    setSitInfo({ transferStudent: false, hasTcId: false, hasBlueCard: false });
    setExtracted(new Set());
    setSubmitting(false);
    setAiError(null);
    setLeadId(null);
    setCreatingLead(false);
    setEmailError(null);
    setExistingDocs([]);
    setProfileLoaded(false);
    setProfileVersion(undefined);
    onClose();
  }

  async function handleNextPersonal() {
    if (!form.firstName || !form.lastName || !form.email || !form.phone || !form.phoneCode) {
      toast({ title: t("apply.fillAllFields"), variant: "destructive" });
      return;
    }

    if (isLoggedInStudent) {
      // If every required doc is already on file (via equivalence), skip
      // the documents step entirely and jump straight to review. The
      // existing reusableForProgram → reuseDocumentIds flow on submit
      // handles linking the existing docs to the new application.
      if (allRequiredOnFile) {
        setStep("review");
        return;
      }
      setStep("documents");
      return;
    }

    // Lead capture is BEST-EFFORT — never block the applicant from
    // advancing to Documents/Review/Submit if /public/lead fails (e.g.
    // strict name normalization, rate limit, transient network issue).
    // The final /public/apply call will create the lead row if needed,
    // and the user's primary goal is to submit the application — the
    // CRM-side lead row is a nice-to-have, not a hard prerequisite.
    setCreatingLead(true);
    try {
      const resp = await fetch(`${BASE_URL}/api/public/lead`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: form.firstName,
          lastName: form.lastName,
          email: form.email,
          phone: `${form.phoneCode}${form.phone}`,
          interestedProgram: program?.name || null,
          interestedCountry: program?.universityCountry || null,
        }),
      });

      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.leadId) setLeadId(data.leadId);
      } else {
        // Log for staff visibility but do not block the user.
        try {
          const err = await resp.json();
          console.warn("[apply] lead capture failed (non-blocking):", err?.error || resp.status);
        } catch {
          console.warn("[apply] lead capture failed (non-blocking):", resp.status);
        }
      }
    } catch (e) {
      console.warn("[apply] lead capture network error (non-blocking):", e);
    } finally {
      setCreatingLead(false);
      setStep("documents");
    }
  }

  async function analyzeDocuments() {
    if(isLoggedInStudent)return;
    if (!providerDisclosure.accepted) return;
    const uploadedDocs = applicationAnalysisDocuments(docs);
    if (uploadedDocs.length === 0) {
      setAiError(t("studentIntake.noFields"));
      return;
    }

    setStep("analyzing");
    setAiError(null);
    let timeout: number | undefined;

    try {
      const controller = new AbortController();
      timeout = window.setTimeout(() => controller.abort(), 125_000);
      const docPayload = uploadedDocs.map((d) => ({
        type: d.isImage ? "image" as const : "pdf" as const,
        data: d.base64,
        mediaType: d.mediaType,
        label: d.label,
      }));

      const resp = await fetch(`${BASE_URL}/api/public/ai/extract-document`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Application-Session": applicationSessionRef.current,
        },
        body: JSON.stringify({ documents: docPayload, ...providerDisclosure.consent }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: "AI extraction failed" }));
        throw new Error(["AI_PROVIDER_POLICY_REFRESH_REQUIRED","AI_PROVIDER_CONSENT_REQUIRED"].includes(err.error) ? providerDisclosure.refreshMessage : err.error || "AI extraction failed");
      }

      const { extracted: data, warnings: serverWarnings }: ApplicationDocumentResponse = await resp.json();
      if (!data) throw new Error(t("studentIntake.noFields"));

      if (data.passportExpired === true) {
        setAiError(isTurkish
          ? "Bu pasaportun süresi dolmuş. Başvurunu gönderebilir ve güncel pasaportu daha sonra yükleyebilirsin."
          : "This passport has expired. You can submit the application now and upload a current passport later.");
        mergeAiData(data);
        setStep("review");
        return;
      }

      if (serverWarnings?.length) {
        setAiError(serverWarnings.join(" "));
      }

      mergeAiData(data);
      setStep("review");
    } catch (err: any) {
      setAiError(err?.name === "AbortError"
        ? "AI analysis is taking longer than expected. Please continue manually."
        : (err.message || "AI extraction failed"));
      setStep("documents");
    } finally {
      if (timeout !== undefined) window.clearTimeout(timeout);
    }
  }

  function mergeAiData(data: Record<string, unknown>) {
    const { email, phone: extractedPhone, ...fields } = applicationDocumentFields(data);
    const newForm = { ...form, ...fields };
    const newExtracted = new Set(Object.keys(fields));
    if (!studentPortal && !form.email && email) {
      newForm.email = email;
      newExtracted.add("email");
    }
    if (!form.phone && extractedPhone) {
      const phone = splitPhoneNumber(extractedPhone, newForm.phoneCode);
      newForm.phone = phone.number;
      newForm.phoneCode = phone.code;
      newExtracted.add("phone");
    }
    if (!newExtracted.size) throw new Error(t("studentIntake.noFields"));
    setForm(newForm);
    setExtracted(newExtracted);
  }

  function setField<K extends keyof typeof EMPTY_FORM>(key: K, value: string) {
    setForm(f => ({ ...f, [key]: value }));
    if (extracted.has(key as string)) {
      setExtracted(prev => {
        const next = new Set(prev);
        next.delete(key as string);
        return next;
      });
    }
  }

  function handleSkipToReview() {
    if (programReqsLoading || programReqsError) {
      toast({
        title: translateUi(uiLanguage, "Document requirements could not be verified. Please retry."),
        variant: "destructive",
      });
      return;
    }
    if (missingRequired.length > 0) {
      toast({ title: t("apply.uploadRequired", { docs: missingLabels }), variant: "destructive" });
      return;
    }
    setAiError(null);
    setStep("review");
  }

  async function handleSubmit() {
    setEmailError(null);

    if (programReqsLoading || programReqsError) {
      toast({
        title: translateUi(uiLanguage, "Document requirements could not be verified. Please retry."),
        variant: "destructive",
      });
      return;
    }

    if (!form.firstName || !form.lastName || !form.email || !form.phone || !form.phoneCode || !form.motherName || !form.fatherName || !form.nationality || !form.gender) {
      toast({ title: t("apply.fillRequiredFields"), variant: "destructive" });
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(form.email)) {
      setEmailError(t("apply.invalidEmail"));
      return;
    }

    setSubmitting(true);
    try {
      if (studentPortal) {
        // The public intake deliberately rejects existing accounts. Portal
        // applications must keep the authenticated self-only API and upload guards.
        if (!isLoggedInStudent) throw new Error('Authentication required');
        if (!profileLoaded || profileVersion === undefined) throw new Error('Reload the student profile before applying');
        if (missingRequired.length) {
          toast({ title: t("apply.missingRequired", { docs: missingLabels }), variant: "destructive" });
          return;
        }
        const outcome = await submitOwnProgramApplication({
          programId: program!.id, form, documents: Object.values(docs), uploadedDocumentIds: studentIntakeDocumentIds,
          profileVersion, onProfileSaved: setProfileVersion, applicationSessionKey: applicationSessionRef.current,
        }, { request: customFetch, upload: uploadDocumentFile, register: createDocumentRecord }, savedStudentUploads.current);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['student-apps-list'] }),
          queryClient.invalidateQueries({ queryKey: ['student-me'] }),
          queryClient.invalidateQueries({ queryKey: ['course-finder-self-student'] }),
          queryClient.invalidateQueries({ queryKey: ['/api/documents'] }),
          queryClient.invalidateQueries({ queryKey: ['apply-existing-docs'] }),
          queryClient.invalidateQueries({ queryKey: ['student-documents'] }),
          queryClient.invalidateQueries({ queryKey: ['student-missing-docs'] }),
          queryClient.invalidateQueries({ queryKey: ['student-applications-for-checklist'] }),
        ]);
        setReviewPending(applicationReviewPending(outcome));
        setStep('success');
        return;
      }
      const docPayload = Object.values(docs).map(d => ({
        key: d.key,
        label: d.label,
        name: d.file.name,
        base64: d.base64,
        mediaType: d.mediaType,
        sizeBytes: d.file.size,
      }));
      const reuseDocumentIds = [...new Set([...Object.values(reusableForProgram).map(r => r.id),...studentIntakeDocumentIds])];
      const resp = await fetch(`${BASE_URL}/api/public/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          applicationSubmissionKey: applicationSessionRef.current,
          passportRenewalEmail: passportUpdates.email,
          passportRenewalWhatsApp: passportUpdates.whatsapp,
          transferStudent: sitInfo.transferStudent,
          hasTcId: sitInfo.hasTcId,
          hasBlueCard: sitInfo.hasBlueCard,
          programId: program?.id,
          programName: program?.name,
          universityName: program?.universityName,
          programDegree: program?.degree || null,
          documents: docPayload,
          reuseDocumentIds,
          leadId,
        }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: t("apply.submissionFailed") }));
        if (resp.status === 422 && err.error === "PASSPORT_EXPIRED") {
          toast({
            title: t("studentAcademic.passportExpiredWarning"),
            variant: "destructive",
            duration: 12000,
          });
        } else if (err.code === "QUOTA_FULL") {
          toast({
            title: t("programs.quotaFull"),
            description: err.error || t("programs.quotaFullDesc"),
            variant: "destructive",
            duration: 12000,
          });
        } else if (err.code === "ELIGIBILITY_FAILED" && err.eligibilityErrors) {
          toast({
            title: translateUi(uiLanguage, "Eligibility Requirements Not Met"),
            description: err.eligibilityErrors.join(". "),
            variant: "destructive",
            duration: 12000,
          });
        } else {
          toast({ title: err.error || t("apply.failedToSubmit"), variant: "destructive" });
        }
        return;
      }

      const outcome = await resp.json();
      setReviewPending(applicationReviewPending(outcome));
      if (outcome.passportRenewal && Number.isInteger(outcome.applicationId)) {
        setPassportRenewal({ applicationId: outcome.applicationId, reason: outcome.passportRenewal });
      }
      setStep("success");
    } catch (error) {
      toast(studentPortal ? applicationCreationErrorToast(error, t('apply.failedToSubmit')) : { title: t("apply.failedToSubmit"), variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  if (!program) return null;

  const hasPassportDoc =
    Object.values(docs).some(d => d.key === "passport") ||
    existingDocs.some(d => d.type === "passport");
  const hasDiplomaDoc =
    Object.values(docs).some(d => d.key === "hs_diploma" || d.key === "hs_transcript") ||
    existingDocs.some(d => d.type === "hs_diploma" || d.type === "hs_transcript");

  const needsReview = (key: string): boolean => {
    const val = (form as any)[key];
    if (val) return false;
    if (PASSPORT_EXTRACTED_FIELDS.has(key) && hasPassportDoc) return true;
    if (DIPLOMA_EXTRACTED_FIELDS.has(key) && hasDiplomaDoc) return true;
    return false;
  };

  const fieldClass = (key: string) =>
    `rounded-xl ${extracted.has(key) ? "border-emerald-300 bg-emerald-50/40" : needsReview(key) ? "border-amber-300 bg-amber-50/40" : ""}`;

  const labelExtras = (key: string) => (
    <>
      {extracted.has(key) && <AiBadge />}
      {!extracted.has(key) && needsReview(key) && (
        <MissingHint label={t("apply.aiCouldNotExtract")} />
      )}
    </>
  );

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); }}>
      <DialogContent className="application-dialog max-w-2xl max-h-[90vh] overflow-y-auto" closeLabel={t("common.close")}>
        <DialogHeader className="text-start sm:text-start pe-7">
          <DialogTitle className="flex items-start gap-2 text-lg">
            <GraduationCap className="w-5 h-5 shrink-0 mt-1 text-primary" aria-hidden="true" />
            <span>{t("apply.title", { name: program.name })}</span>
          </DialogTitle>
          <p className="text-sm text-muted-foreground">{program.universityName}</p>
        </DialogHeader>

        {step !== "success" && step !== "analyzing" && (
          <StepIndicator current={stepIndex} steps={[t("apply.stepPersonal"), t("apply.stepDocuments"), t("apply.stepReview")]} />
        )}

        {step === "personal" && (
          <div className="space-y-5">
            {isLoggedInStudent && profileLoaded && (
              <div className="bg-emerald-50 dark:bg-emerald-950/30 rounded-xl p-3 border border-emerald-200 dark:border-emerald-800 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-500" />
                <div className="space-y-1">
                  <p className="text-xs text-emerald-800 dark:text-emerald-300">
                    {t("apply.welcomeBack", { name: user?.firstName || form.firstName || "" })}
                  </p>
                  {allRequiredOnFile && (
                    <p className="text-xs font-medium text-emerald-900 dark:text-emerald-200">
                      {t("apply.docsAllOnFile")}
                    </p>
                  )}
                </div>
              </div>
            )}
            <div className="bg-primary/5 rounded-xl p-4 border border-primary/20">
              <div className="flex items-center gap-2 mb-1">
                <Users className="w-4 h-4 text-primary" />
                <h3 className="font-semibold text-sm">{t("apply.personalInfo")}</h3>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("apply.personalInfoDesc")}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-sm font-semibold">
                  {t("apply.firstName")} <span className="text-destructive ml-0.5">*</span>
                </Label>
                <Input value={form.firstName} onChange={(e) => setForm(f => ({ ...f, firstName: toLatinUpper(e.target.value) }))}
                  placeholder={t("apply.firstNamePlaceholder")} className="rounded-xl uppercase" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm font-semibold">
                  {t("apply.lastName")} <span className="text-destructive ml-0.5">*</span>
                </Label>
                <Input value={form.lastName} onChange={(e) => setForm(f => ({ ...f, lastName: toLatinUpper(e.target.value) }))}
                  placeholder={t("apply.lastNamePlaceholder")} className="rounded-xl uppercase" />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">
                {t("apply.email")} <span className="text-destructive ml-0.5">*</span>
              </Label>
              <Input
                type="email"
                value={form.email}
                onChange={(e) => { if (!isLoggedInStudent) setForm(f => ({ ...f, email: e.target.value })); }}
                readOnly={isLoggedInStudent}
                placeholder={t("apply.emailPlaceholder")}
                className={`rounded-xl ${isLoggedInStudent ? "bg-muted cursor-not-allowed" : ""}`}
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">
                {t("apply.phone")} <span className="text-destructive ml-0.5">*</span>
              </Label>
              <div className="flex gap-1.5">
                <PhoneCodePicker
                  value={form.phoneCode}
                  onChange={(code) => setForm(f => ({ ...f, phoneCode: code }))}
                  className="w-[110px] shrink-0"
                />
                <Input value={form.phone} onChange={(e) => setForm(f => ({ ...f, phone: digitsOnly(e.target.value) }))}
                  inputMode="numeric" placeholder={t("apply.phonePlaceholder")} className="rounded-xl flex-1" />
              </div>
            </div>

            <div className="bg-secondary/50 rounded-xl p-3 text-sm">
              <p className="font-medium text-foreground mb-1">{t("apply.applyingFor")}</p>
              <p className="text-muted-foreground">{program.name} — {program.universityName}</p>
            </div>

            <Button onClick={handleNextPersonal} className="w-full rounded-xl gap-2" disabled={creatingLead}>
              {creatingLead && <Loader2 className="w-4 h-4 animate-spin" />}
              {t("common.next")}
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        )}

        {step === "documents" && (
          <div className="space-y-4">
            {aiError && <p role="alert" className="rounded-xl border border-destructive/30 p-3 text-sm text-destructive">{aiError}</p>}
            <div className="bg-primary/5 rounded-xl p-4 border border-primary/20">
              <div className="flex items-center gap-2 mb-2">
                <Sparkles className="w-4 h-4 text-primary" />
                <h3 className="font-semibold text-sm">{t("apply.aiDocAnalysis")}</h3>
              </div>
              <p className="text-xs text-muted-foreground">
                {isLoggedInStudent?t("studentIntake.hint"):t("apply.aiDocAnalysisDesc")}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-sm text-foreground">{t("apply.stepDocuments")}</h3>
              {totalCount > 0 && <span role="status" className="text-xs text-muted-foreground">{t("apply.uploaded", { count: uploadedCount, total: totalCount })}</span>}
            </div>
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200">
              {translateUi(uiLanguage, "PDF, JPG, JPEG, PNG — max 5 MB")}
            </p>
            {programReqsError && (
              <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-xl p-3 text-xs text-rose-700 dark:text-rose-300"> {translateUi(uiLanguage, "Document requirements could not be verified. Please retry.")} </div>
            )}
            {isLoggedInStudent && reusedCount > 0 && (
              <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl p-3 text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-500" />
                <span>{t("apply.docsAlreadyUploaded", { count: reusedCount })}</span>
              </div>
            )}

            {isLoggedInStudent&&<>
              <StudentDocumentIntake open={studentIntakeType!==null} initialType={studentIntakeType||"other"} initialLabel={intakeDoc && displayLabel(t, intakeDoc)} onClose={()=>setStudentIntakeType(null)} onSaved={ids=>{setStudentIntakeDocumentIds(old=>[...new Set([...old,...ids])]);setStudentIntakeRevision(v=>v+1);}}/>
              {uploadDocTypes.length===0&&<Button variant="outline" onClick={()=>setStudentIntakeType("other")}>{t("studentIntake.title")}</Button>}
            </>}
            <div className={`grid grid-cols-2 sm:grid-cols-4 gap-3 ${isLoggedInStudent ? "application-documents" : ""}`}>
              {uploadDocTypes.map((dt) => {
                if (isLoggedInStudent) {
                  const reused = reusableForProgram[dt.key];
                  const title = displayLabel(t, dt);
                  const openPicker = () => setStudentIntakeType(dt.key);
                  if (reused) {
                    return (
                      <section key={dt.key} aria-label={title}
                        className="flex min-w-0 flex-col items-center gap-1.5 p-3 border-2 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 rounded-2xl text-center min-h-[110px] justify-center">
                        <button type="button" onClick={openPicker}
                          className="self-end text-[10px] text-emerald-700 dark:text-emerald-300 hover:underline font-medium px-1 min-h-11 sm:min-h-6 -mt-2 -me-1"
                          aria-label={`${t("apply.replace")} — ${title}`} title={t("apply.replaceDoc")}>
                          {t("apply.replace")}
                        </button>
                        <CheckCircle2 aria-hidden="true" className="w-5 h-5 text-emerald-500" />
                        <h4 className="text-xs font-semibold text-foreground">{title}</h4>
                        <bdi dir="auto" className="text-[10px] text-muted-foreground">{reused.name}</bdi>
                        <span className="text-[10px] bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 px-1.5 py-0.5 rounded-full font-semibold">{t("apply.alreadyOnFile")}</span>
                      </section>
                    );
                  }
                  return (
                    <section key={dt.key} aria-label={title} className="flex min-w-0">
                      <Button type="button" variant="outline" onClick={openPicker}
                        aria-label={`${t("account.uploadBtn")} — ${title} · ${t(dt.required ? "apply.required" : "apply.optional")}`}
                        className="w-full min-h-24 h-auto flex flex-col gap-2 p-2 text-center whitespace-normal">
                        <span aria-hidden="true">{dt.icon}</span>
                        <span className="font-semibold">{title}</span>
                        <span className="text-[10px] text-muted-foreground">{t(dt.required ? "apply.required" : "apply.optional")}</span>
                        <span className="text-xs">{t("studentIntake.title")}</span>
                      </Button>
                    </section>
                  );
                }
                return (
                  <DropZone
                    key={dt.key}
                    docType={dt}
                    uploaded={docs[dt.key]}
                    onUpload={(d) => {
                      setDocs((prev) => ({ ...prev, [dt.key]: d }));
                    }}
                    onRemove={() => {
                      setDocs((prev) => { const n = { ...prev }; delete n[dt.key]; return n; });
                    }}
                    applicationSession={applicationSessionRef.current}
                  />
                );
              })}
            </div>

            {missingRequired.length > 0 && uploadedCount > 0 && (
              <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3 text-xs text-amber-700 dark:text-amber-300">
                {t("apply.missingRequired", { docs: missingLabels })}
              </div>
            )}

            {providerDisclosure.disclosure}
            <div className="flex gap-3">
              {!isLoggedInStudent && newUploadsCount > 0 && (
                <Button onClick={analyzeDocuments} className="flex-1 rounded-xl gap-2" disabled={!providerDisclosure.accepted || missingRequired.length > 0 || programReqsLoading || programReqsError}>
                  <Sparkles className="w-4 h-4" /> {t("apply.analyzeWithAi")}
                </Button>
              )}
              <Button
                variant={newUploadsCount > 0 ? "ghost" : "default"}
                onClick={handleSkipToReview}
                className={newUploadsCount > 0 ? "rounded-xl" : "flex-1 rounded-xl gap-2"}
                disabled={missingRequired.length > 0 || programReqsLoading || programReqsError}
              >
                {newUploadsCount > 0 ? t("apply.skipFillManually") : (<>{t("apply.continueToReview")} <ChevronRight className="w-4 h-4" /></>)}
              </Button>
            </div>
          </div>
        )}

        {step === "analyzing" && (
          <div className="flex flex-col items-center py-12 gap-4">
            <div className="relative">
              <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
                <Sparkles className="w-8 h-8 text-primary animate-pulse" />
              </div>
              <Loader2 className="absolute -top-1 -right-1 w-6 h-6 text-primary animate-spin" />
            </div>
            <h3 className="font-semibold text-foreground">{t("apply.aiAnalyzing")}</h3>
            <p className="text-sm text-muted-foreground">{t("apply.aiAnalyzingDesc")}</p>
          </div>
        )}

        {step === "success" && (
          <div className="flex flex-col items-center py-8 gap-5 text-center">
            <div className="w-16 h-16 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8 text-green-600 dark:text-green-400" />
            </div>
            <div>
              <h3 className="font-display font-bold text-xl text-foreground mb-2">{t("apply.appSubmitted")}</h3>
              <p className="text-muted-foreground text-sm leading-relaxed max-w-sm mx-auto">
                {studentPortal ? translateUi(uiLanguage, 'Your application has been submitted for review.') : t("apply.appSubmittedDesc")}
              </p>
            </div>
            {passportRenewal && <div role="status" className="w-full rounded-xl border bg-muted/40 p-4 text-left">
              <p className="font-semibold">{isTurkish ? "Başvuru numarası" : "Application number"} #{passportRenewal.applicationId}</p>
              <p className="text-sm text-muted-foreground">{passportRenewal.reason === "expired"
                ? isTurkish ? "Üniversiteye iletim için güncel pasaport bekleniyor." : "We need a current passport before sending the application to the university."
                : isTurkish ? "Pasaport bilgilerini ekibimiz kontrol edecek." : "Our team will check your passport details."}</p>
            </div>}
            {reviewPending && <ApplicationReviewNotice/>}
            {!studentPortal && !passportRenewal && <div className="bg-primary/5 border border-primary/20 rounded-xl p-4 w-full text-left">
              <p className="text-sm font-semibold text-foreground mb-2">{t("apply.whatHappensNext")}</p>
              <ul className="text-xs text-muted-foreground space-y-1.5">
                <li className="flex items-start gap-2"><span className="text-primary font-bold mt-0.5">1.</span> {t("apply.step1")}</li>
                <li className="flex items-start gap-2"><span className="text-primary font-bold mt-0.5">2.</span> {t("apply.step2")}</li>
                <li className="flex items-start gap-2"><span className="text-primary font-bold mt-0.5">3.</span> {t("apply.step3")}</li>
              </ul>
            </div>}
            <div className="flex gap-3 w-full">
              <Button variant="outline" onClick={reset} className="flex-1 rounded-xl">
                {t("common.close")}
              </Button>
              <Button onClick={() => { reset(); setLocation(studentPortal ? '/student/applications' : localePath("/login")); }} className="flex-1 rounded-xl gap-2">
                {studentPortal ? t('dashboard.myApplications') : t("apply.goToLogin")}
              </Button>
            </div>
          </div>
        )}

        {step === "review" && (
          <div className="space-y-4">
            {aiError && (
              <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3 text-sm text-amber-700 dark:text-amber-300">
                {aiError} {t("apply.fillManually")}
              </div>
            )}
            {extracted.size > 0 && (
              <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl p-3 text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {t("apply.aiExtracted", { count: extracted.size })}
              </div>
            )}

            {(() => {
              const anyExtracted = ["motherName", "fatherName", "nationality", "dateOfBirth", "passportNumber",
                "passportIssueDate", "passportExpiry", "address", "highSchool", "graduationYear", "gpa"]
                .some(k => extracted.has(k));
              const extractedSectionTitle = anyExtracted || hasPassportDoc || hasDiplomaDoc
                ? t("apply.extractedSection")
                : t("apply.additionalInfoSection");
              const extractedSectionHint = anyExtracted || hasPassportDoc || hasDiplomaDoc
                ? t("apply.extractedHint")
                : t("apply.additionalInfoHint");

              return (
                <>
                  <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Users className="w-4 h-4 text-primary" />
                      {t("apply.personalSection")}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.firstName")} <span className="text-destructive ml-0.5">*</span>
                          {extracted.has("firstName") && <AiBadge />}
                        </Label>
                        <Input value={form.firstName} onChange={(e) => setField("firstName", toLatinUpper(e.target.value))}
                          placeholder={t("apply.firstNamePlaceholder")} className={fieldClass("firstName")} />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.lastName")} <span className="text-destructive ml-0.5">*</span>
                          {extracted.has("lastName") && <AiBadge />}
                        </Label>
                        <Input value={form.lastName} onChange={(e) => setField("lastName", toLatinUpper(e.target.value))}
                          placeholder={t("apply.lastNamePlaceholder")} className={fieldClass("lastName")} />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-sm font-semibold flex items-center">
                        {t("apply.email")} <span className="text-destructive ml-0.5">*</span>
                        {extracted.has("email") && <AiBadge />}
                      </Label>
                      <Input
                        type="email"
                        value={form.email}
                        onChange={(e) => { if (isLoggedInStudent) return; setField("email", e.target.value); setEmailError(null); }}
                        readOnly={isLoggedInStudent}
                        placeholder={t("apply.emailPlaceholder")}
                        className={`rounded-xl ${isLoggedInStudent ? "bg-muted cursor-not-allowed" : ""} ${emailError ? "border-destructive" : extracted.has("email") ? "border-emerald-300 bg-emerald-50/40" : ""}`}
                      />
                      {emailError && <p className="text-xs text-destructive">{emailError}</p>}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.phone")} <span className="text-destructive ml-0.5">*</span>
                          {extracted.has("phone") && <AiBadge />}
                        </Label>
                        <div className="flex gap-1.5">
                          <PhoneCodePicker
                            value={form.phoneCode}
                            onChange={(code) => setForm(f => ({ ...f, phoneCode: code }))}
                            className="w-[110px] shrink-0"
                            triggerClassName={extracted.has("phone") ? "border-emerald-300 bg-emerald-50/40" : ""}
                          />
                          <Input value={form.phone} onChange={(e) => setField("phone", digitsOnly(e.target.value))}
                            placeholder={t("apply.phonePlaceholder")} className={`rounded-xl flex-1 ${extracted.has("phone") ? "border-emerald-300 bg-emerald-50/40" : ""}`} />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.gender")} <span className="text-destructive ml-0.5">*</span>
                          {labelExtras("gender")}
                        </Label>
                        <select
                          value={form.gender}
                          onChange={(e) => setForm(f => ({ ...f, gender: e.target.value }))}
                          className={`flex h-10 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm ${extracted.has("gender") ? "border-emerald-300 bg-emerald-50/40" : needsReview("gender") ? "border-amber-300 bg-amber-50/40" : ""}`}
                        >
                          <option value="">{t("apply.selectGender")}</option>
                          <option value="female">{t("apply.genderFemale")}</option>
                          <option value="male">{t("apply.genderMale")}</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/30 dark:bg-emerald-950/20 p-4 space-y-3">
                    <div className="flex items-start gap-2">
                      <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                      <div className="flex-1">
                        <div className="text-sm font-semibold text-foreground">{extractedSectionTitle}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">{extractedSectionHint}</div>
                      </div>
                    </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.motherName")} <span className="text-destructive ml-0.5">*</span>
                            {labelExtras("motherName")}
                          </Label>
                          <Input value={form.motherName} onChange={(e) => setField("motherName", e.target.value)}
                            placeholder={t("apply.motherNamePlaceholder")} className={fieldClass("motherName")} />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.fatherName")} <span className="text-destructive ml-0.5">*</span>
                            {labelExtras("fatherName")}
                          </Label>
                          <Input value={form.fatherName} onChange={(e) => setField("fatherName", e.target.value)}
                            placeholder={t("apply.fatherNamePlaceholder")} className={fieldClass("fatherName")} />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("contact.nationality")} <span className="text-destructive ml-0.5">*</span>
                            {labelExtras("nationality")}
                          </Label>
                          <select value={form.nationality} onChange={(e) => setField("nationality", e.target.value)}
                            className={`w-full h-10 rounded-xl border border-input bg-background px-3 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 ${extracted.has("nationality") ? "border-emerald-300 bg-emerald-50/40" : needsReview("nationality") ? "border-amber-300 bg-amber-50/40" : ""}`}>
                            <option value="">{t("apply.selectNationality")}</option>
                            {allCountries.length > 0
                              ? allCountries.map(c => <option key={c.id} value={c.name}>{c.name}</option>)
                              : FALLBACK_COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.dateOfBirth")}
                            {labelExtras("dateOfBirth")}
                          </Label>
                          <Input type="date" value={form.dateOfBirth} onChange={(e) => setField("dateOfBirth", e.target.value)}
                            className={fieldClass("dateOfBirth")} />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.passportNumber")}
                          {labelExtras("passportNumber")}
                        </Label>
                        <Input value={form.passportNumber} onChange={(e) => setField("passportNumber", e.target.value)}
                          placeholder={t("apply.passportPlaceholder")} className={fieldClass("passportNumber")} />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.passportIssueDate")}
                            {labelExtras("passportIssueDate")}
                          </Label>
                          <Input type="date" value={form.passportIssueDate} onChange={(e) => setField("passportIssueDate", e.target.value)}
                            className={fieldClass("passportIssueDate")} />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.passportExpiryDate")}
                            {labelExtras("passportExpiry")}
                          </Label>
                          <Input type="date" value={form.passportExpiry} onChange={(e) => setField("passportExpiry", e.target.value)}
                            className={fieldClass("passportExpiry")} />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.address")}
                          {labelExtras("address")}
                        </Label>
                        <Input value={form.address} onChange={(e) => setField("address", e.target.value)}
                          placeholder={t("apply.addressPlaceholder")} className={fieldClass("address")} />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.highSchool")}
                            {labelExtras("highSchool")}
                          </Label>
                          <Input value={form.highSchool} onChange={(e) => setField("highSchool", e.target.value)}
                            placeholder={t("apply.highSchoolPlaceholder")} className={fieldClass("highSchool")} />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-sm font-semibold flex items-center">
                            {t("apply.graduationYear")}
                            {labelExtras("graduationYear")}
                          </Label>
                          <Input value={form.graduationYear} onChange={(e) => setField("graduationYear", e.target.value)}
                            placeholder={t("apply.gradYearPlaceholder")} className={fieldClass("graduationYear")} />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-sm font-semibold flex items-center">
                          {t("apply.gpa")}
                          {labelExtras("gpa")}
                        </Label>
                        <GpaInput value={form.gpa} onChange={value=>setForm(f=>({...f,gpa:value}))}/>
                      </div>
                  </div>
                </>
              );
            })()}

            <div className="space-y-1.5">
              <Label className="text-sm font-semibold flex items-center">
                {t("apply.languageScore")}
                {labelExtras("languageScore")}
              </Label>
              <ExamScoreInput value={form.languageScore} onChange={value=>setForm(f=>({...f,languageScore:value}))}/>
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">{t("apply.additionalNotes")}</Label>
              <Textarea value={form.notes} onChange={(e) => setForm(f => ({ ...f, notes: e.target.value }))}
                placeholder={t("apply.notesPlaceholder")} className="rounded-xl resize-none" rows={3} />
            </div>

            {!studentPortal && <div className="space-y-3 border rounded-xl p-4">
              <p className="text-sm font-semibold">{t("studentAcademic.studentInformation")}</p>
              {([
                ["transferStudent", t("studentAcademic.transferStudent")],
                ["hasTcId", t("studentAcademic.haveTcId")],
                ["hasBlueCard", t("studentAcademic.blueCard")],
              ] as const).map(([key, label]) => (
                <div key={key} className="flex items-center justify-between gap-3">
                  <Label className="text-sm">{label}</Label>
                  <RadioGroup
                    className="flex gap-4"
                    value={sitInfo[key] ? "yes" : "no"}
                    onValueChange={(v) => setSitInfo((s) => ({ ...s, [key]: v === "yes" }))}
                  >
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="yes" id={`sit-${key}-yes`} />
                      <Label htmlFor={`sit-${key}-yes`} className="text-sm font-normal">{t("studentAcademic.yes")}</Label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="no" id={`sit-${key}-no`} />
                      <Label htmlFor={`sit-${key}-no`} className="text-sm font-normal">{t("studentAcademic.no")}</Label>
                    </div>
                  </RadioGroup>
                </div>
              ))}
            </div>}

            <div className="bg-secondary/50 rounded-xl p-3 text-sm">
              <p className="font-medium text-foreground mb-1">{t("apply.applyingFor")}</p>
              <p className="text-muted-foreground">{program.name} — {program.universityName}</p>
            </div>

            {!studentPortal && <fieldset className="grid gap-2 rounded-xl border p-3 text-sm">
              <legend className="px-1 font-medium">{isTurkish ? "Pasaport bildirimi" : "Passport updates"}</legend>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={passportUpdates.email} onChange={e => setPassportUpdates(current => ({ ...current, email: e.target.checked }))} />
                {isTurkish ? "Pasaportumla ilgili e-posta almak istiyorum." : "Email me if my passport needs attention."}
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={passportUpdates.whatsapp} onChange={e => setPassportUpdates(current => ({ ...current, whatsapp: e.target.checked }))} />
                {isTurkish ? "Pasaportumla ilgili WhatsApp mesajı almak istiyorum." : "Message me on WhatsApp if my passport needs attention."}
              </label>
            </fieldset>}
            <div className="flex gap-3">
              <Button onClick={() => setStep("documents")} variant="outline" className="rounded-xl">
                {t("common.back")}
              </Button>
              <Button onClick={handleSubmit} className="flex-1 rounded-xl gap-2" disabled={submitting}>
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                {submitting ? t("apply.submitting") : t("apply.submitApplication")}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
