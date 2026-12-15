import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import { Router, type IRouter, type Request, type Response, json } from "express";
import rateLimit from "express-rate-limit";
import * as XLSX from "xlsx";
import { z } from "zod";
import { requireAuth, requireRole, requireAgentStaffPermission, logAudit } from "../lib/auth";
import { AGENT_ROLES, STAFF_ROLES, isAgentRole } from "../lib/roles";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { validate, getValidated } from "../middlewares/validate";
import { normalizeGpaEvidenceTo100 } from "../lib/gpaNormalize";
import { canonicalCountry, cleanCity } from "@workspace/db";
import {
  buildExtractionPrompt,
  getActiveExtractor,
  isFallbackExtractor,
  recordExtractorRun,
} from "../lib/aiExtractorService";
import { db } from "@workspace/db";
import { isPassportExpired } from "../lib/passportValidity";
import {
  buildEducationPromptSection,
  mapExtractionToEducation,
} from "../lib/educationExtraction";
import { EXTRACT_PROMPT } from "../lib/extractPrompt";
import { runEducationExtraction } from "../lib/educationAutoExtract";
import { assertCanAccessStudent } from "../lib/studentAccess";
import { requestStudentEducationReview } from "../lib/documentProfileReview";
import { isLiveIntegrationsEnabled } from "../lib/inbox/liveMode";
import { logOperationalError } from "../lib/operationalLog";
import { AiLaneQueueError, documentAiScheduler } from "../lib/aiLaneScheduler";
import { getDocumentAiConnection } from "../lib/documentAiConnection";
import { resolveDocumentAiPlan, executeDocumentAi, assertDocumentAiActorCurrent, documentAiRequestSignal, isStagingApplicationDocumentAiEnabled } from "../lib/documentAiRuntime";
import { documentAiDisclosure, documentAiDisclosureConsent, documentAiConsentError } from "../lib/documentAiDisclosure";
import { DOCUMENT_AI_MAX_FILES, DOCUMENT_AI_MAX_TOTAL_BYTES } from "../lib/documentAiTransport";
import { loadExams } from "../lib/examCatalog";
import { applicationDocumentInstructions, normalizeApplicationDocumentDraft, parseApplicationDocumentDraft } from "../lib/applicationDocumentReview";
import {
  DocumentPartMergeError,
  mergeDocumentParts,
  type DocumentPartInput,
} from "../lib/documentPartMerge";
import { getRateLimitIp } from "../lib/clientIp";

// AI extraction endpoints accept base64-encoded PDF/image documents in the
// JSON body. Base64 inflates payload size by ~33%, and the route itself
// allows up to 10 MB of raw document data — so the global 1mb body limit
// blocks legitimate requests before they reach the route. These routes are
// gated by requireAuth + aiRateLimit so a higher local limit is acceptable.
const aiJson = json({ limit: "20mb" });

function applyExtractorNormalize(extractor: { fields: any[] }, extracted: Record<string, any>): void {
  for (const f of (extractor.fields as any[]) || []) {
    if (f.key !== "gpa" && f.normalize === "gpa100" && extracted[f.key] != null && extracted[f.key] !== "") {
      const pct = normalizeGpaEvidenceTo100(String(extracted[f.key]));
      if (!isNaN(pct)) {
        extracted[`${f.key}Raw`] = extracted[f.key];
        // Portal compatibility: integer 0–100 (SIT/Zoho rejects decimals).
        extracted[f.key] = String(Math.min(100, Math.max(0, Math.round(pct))));
        extracted[`${f.key}Scale`] = 100;
      }
    }
  }
}

const router: IRouter = Router();

const AI_RATE_WINDOW_MS = 15 * 60 * 1000;
function aiRateLimit(maxRequests: number, bucket: string) {
  return rateLimit({
    windowMs: AI_RATE_WINDOW_MS,
    max: maxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests. Please try again later." },
    store: new PgRateLimitStore(AI_RATE_WINDOW_MS, bucket),
    keyGenerator: (req) => req.user?.id != null
      ? `user:${req.user.id}`
      : `ip:${getRateLimitIp(req)}`,
  });
}

const aiPanelAccess = [
  requireAuth,
  requireRole(...STAFF_ROLES, ...AGENT_ROLES),
  requireAgentStaffPermission("documents"),
] as const;

const DEFAULT_VISION_MODEL = "claude-sonnet-4-6";
const DEFAULT_CSV_MODEL = "claude-haiku-4-5";

// EXTRACT_PROMPT moved to ../lib/extractPrompt (shared with educationAutoExtract).

router.post(
  "/ai/merge-document-parts",
  crmAction("documents.upload"),
  ...aiPanelAccess,
  aiRateLimit(30, "ai-authenticated-merge"),
  aiJson,
  async (req, res): Promise<void> => {
    try {
      const documentType = String(req.body?.documentType || "").trim();
      const label = String(req.body?.label || documentType).trim();
      const parts = req.body?.parts as DocumentPartInput[];
      if (!documentType || !label) {
        res.status(400).json({ error: "Document type and label are required." });
        return;
      }
      const merged = await mergeDocumentParts(documentType, label, parts);
      res.json(merged);
    } catch (error) {
      if (error instanceof DocumentPartMergeError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error("[document-part-merge] authenticated merge failed", {
        userId: (req as any).user?.id,
        error: "MERGE_FAILED",
      });
      res.status(500).json({ error: "Document parts could not be merged." });
    }
  },
);

router.get("/ai/document-provider-policy", crmAction("documents.view"), requireAuth, requireRole(...STAFF_ROLES,...AGENT_ROLES), requireAgentStaffPermission("documents"), aiRateLimit(30, "ai-authenticated-disclosure"), async (req,res):Promise<void>=>{
  res.set("Cache-Control","private, no-store");
  try {
    await assertDocumentAiActorCurrent(req);
    const scope=isAgentRole(req.user!.role)?"agent":"staff";
    const planInput={scope,applicationReview:true as const} as const;
    if (!isLiveIntegrationsEnabled() && !isStagingApplicationDocumentAiEnabled(planInput)) {
      res.status(503).json({error:"AI_DOCUMENT_UNAVAILABLE"});return;
    }
    const {plan}=await resolveDocumentAiPlan(planInput);
    res.json(documentAiDisclosure(plan,`actor:${req.user!.id}:${req.user!.role}`));
  } catch {res.status(503).json({error:"AI_DOCUMENT_UNAVAILABLE"});}
});

router.post("/ai/extract-document", crmAction("documents.upload"), ...aiPanelAccess, aiRateLimit(10, "ai-authenticated-extract"), aiJson, async (req, res): Promise<void> => {
  const runStart = Date.now();
  const requestedLang = ((req as any).body?.lang || req.headers["accept-language"] || "en").toString().slice(0, 2);
  // Scope is a server-side authorization decision. Never let a client select
  // the staff prompt/model (or its cost/accounting lane) by changing JSON.
  const scope: "staff" | "agent" = isAgentRole(req.user!.role) ? "agent" : "staff";
  res.set("Cache-Control","private, no-store");
  // Existing profiles use stored evidence and student review, never direct AI writes.
  const requestedStudentId=req.body?.studentId;
  if(requestedStudentId !== undefined && requestedStudentId !== null){
    const valid=(typeof requestedStudentId === "number" && Number.isSafeInteger(requestedStudentId) && requestedStudentId>0)
      || (typeof requestedStudentId === "string" && /^[1-9][0-9]*$/.test(requestedStudentId) && Number.isSafeInteger(Number(requestedStudentId)));
    if(!valid){res.status(400).json({error:"INTAKE_INVALID_STUDENT"});return;}
    const studentId=Number(requestedStudentId),access=await assertCanAccessStudent(req,studentId);
    if(!access.ok){res.status(access.status).json({error:access.error});return;}
    try {
      const requested=await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["documents.upload"]);
      return requestStudentEducationReview(tx,studentId,req.user!.id,access.student);
    });
      if(!requested){res.status(422).json({error:"INTAKE_STORED_DOCUMENT_REQUIRED",profileUpdated:false});return;}
      res.status(202).json({requiresStudentApproval:true,profileUpdated:false,extracted:{},education:[],warnings:["STUDENT_APPROVAL_REQUIRED"],
        eduUpserted:{skipped:true,level:null},actionUrl:"/student/documents"});return;
    }catch(error){
      if (error instanceof WriteAuthorityChanged) throw error;
      if(error instanceof Error&&error.message==="INTAKE_REFRESH_REQUIRED"){res.status(409).json({error:"INTAKE_REFRESH_REQUIRED"});return;}
      logOperationalError("documents.operation_failed",error);res.status(503).json({error:"INTAKE_UNAVAILABLE"});return;
    }
  }
  // A new-student extraction is a draft; the deployment policy governs provider sends.
  const planInput={scope,applicationReview:true as const};
  const stagingApplication=isStagingApplicationDocumentAiEnabled(planInput);
  if(!isLiveIntegrationsEnabled()&&!stagingApplication){res.status(503).json({error:"INTAKE_AI_UNAVAILABLE"});return;}
  const extractor = await getActiveExtractor(scope);
  try {
    const { documents } = req.body as {
      documents: Array<{
        type: "image" | "pdf";
        data: string;
        mediaType: string;
        label: string;
      }>;
    };

    if (!documents || !Array.isArray(documents) || documents.length === 0 ||
      documents.some(doc=>!doc||typeof doc.data!=="string"||typeof doc.label!=="string"||doc.label.length>200)) {
      res.status(400).json({ error: "No documents provided" });
      return;
    }
    if (documents.length > DOCUMENT_AI_MAX_FILES ||
      documents.reduce((total,doc)=>total+Buffer.byteLength(doc.data,"base64"),0)>DOCUMENT_AI_MAX_TOTAL_BYTES) {
      res.status(413).json({ error: "Too many files or documents are too large to analyze together." });
      return;
    }

    const configuration=await resolveDocumentAiPlan(planInput);
    let consentHash:string|undefined;
    try {consentHash=documentAiDisclosureConsent(configuration.plan,`actor:${req.user!.id}:${req.user!.role}`,req.body);}
    catch(error){const code=documentAiConsentError(error);if(code){res.status(code==="AI_PROVIDER_POLICY_REFRESH_REQUIRED"?409:400).json({error:code});return;}throw error;}
    if(stagingApplication&&!consentHash){res.status(400).json({error:"AI_PROVIDER_CONSENT_REQUIRED"});return;}
    if(configuration.extractor.id!==extractor.id||configuration.extractor.updatedAt.getTime()!==extractor.updatedAt.getTime())throw new Error("AI_EXTRACTOR_REFRESH_REQUIRED");
    // Backward compatibility: when no DB extractor is configured for this scope,
    // keep the exact legacy prompt + token defaults so existing callers see no
    // behavioural change. As soon as an admin defines an extractor, the dynamic
    // prompt + per-extractor model/tokens take over.
    const useLegacy = isFallbackExtractor(extractor);
    const exams=await loadExams();
    let promptText = (useLegacy ? EXTRACT_PROMPT : buildExtractionPrompt(extractor, { lang: requestedLang }))
      + "\n" + applicationDocumentInstructions(exams);

    // Existing student IDs are handled above without a provider call.
    const explicitLevel=req.body?.appliedLevel;
    const appliedLevelKey=typeof explicitLevel === "string" && explicitLevel.trim() ? explicitLevel.trim() : null;
    if (appliedLevelKey) {
      promptText += "\n" + buildEducationPromptSection(appliedLevelKey);
    }

    const contentBlocks: any[] = [
      { type: "text", text: promptText },
    ];

    for (const doc of documents) {
      contentBlocks.push({
        type: "text",
        text: `\n--- Document: ${doc.label} ---`,
      });

      if (doc.type === "image") {
        const validMediaTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
        const mediaType = validMediaTypes.includes(doc.mediaType) ? doc.mediaType : "image/jpeg";
        contentBlocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mediaType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
            data: doc.data,
          },
        });
      } else {
        contentBlocks.push({
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: doc.data,
          },
        });
      }
    }

    const maxTokens = useLegacy ? 8192 : (extractor.maxTokens || 8192);
    const result=await documentAiScheduler.run({laneKey:scope==="agent"?"agent-document":"staff-document",connectionKey:configuration.plan.targets[0].connectionKey},()=>executeDocumentAi({...planInput,plan:configuration.plan,blocks:contentBlocks,maxTokens,consentHash,signal:documentAiRequestSignal(req,res),
      authorize:()=>assertDocumentAiActorCurrent(req),
    }));
    const model=result.model;
    const message={content:[{type:"text",text:result.text}],usage:{input_tokens:result.promptTokens,output_tokens:result.completionTokens}};

    const textBlock = message.content.find((b) => b.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      res.status(500).json({ error: "No response from AI" });
      return;
    }

    let extracted: Record<string, any> = {};
    try {
      extracted = parseApplicationDocumentDraft(textBlock.text);
    } catch {
      res.status(500).json({ error: "Failed to parse AI response" });
      return;
    }

    if (!useLegacy) applyExtractorNormalize(extractor, extracted);
    const review = await normalizeApplicationDocumentDraft(extracted, exams);
    extracted = review.extracted;
    const { warnings } = review;

    if (extracted.passportExpiry) {
      const parts = String(extracted.passportExpiry).split("-").map(Number);
      const expiryDate = parts.length === 3 ? new Date(parts[0], parts[1] - 1, parts[2]) : new Date(NaN);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (!isNaN(expiryDate.getTime()) && expiryDate < today) {
        extracted.passportExpired = true;
        warnings.push(`Passport has expired on ${extracted.passportExpiry}. This passport cannot be used for applications.`);
      } else if (!isNaN(expiryDate.getTime())) {
        extracted.passportExpired = false;
      }
    }

    // FAZ 3 — stable soft-warning code (never blocks extraction). Frontend
    // translates this in Faz 4; keep the code stable.
    if (isPassportExpired(typeof extracted.passportExpiry === "string" ? extracted.passportExpiry : null)) {
      if (!warnings.includes("PASSPORT_EXPIRED")) warnings.push("PASSPORT_EXPIRED");
    }

    // Portal Uyumluluk Katmanı — soft normalization of residence country and
    // city. Never blocks extraction; unmatched values are cleared with a
    // stable warning code so the UI can flag them.
    if (extracted.countryOfResidence != null && String(extracted.countryOfResidence).trim() !== "") {
      const rawResidence = String(extracted.countryOfResidence).trim();
      const canon = canonicalCountry(rawResidence);
      if (canon) {
        extracted.countryOfResidence = canon;
      } else {
        extracted.countryOfResidenceRaw = rawResidence;
        extracted.countryOfResidence = null;
        warnings.push("RESIDENCE_COUNTRY_UNMATCHED");
      }
    }
    if (extracted.city != null && String(extracted.city).trim() !== "") {
      const rawCity = String(extracted.city).trim();
      const cleaned = cleanCity(rawCity);
      if (cleaned) {
        extracted.city = cleaned;
      } else {
        extracted.cityRaw = rawCity;
        extracted.city = null;
        warnings.push("CITY_UNCLEAN");
      }
    }

    // FAZ 3 — map AI educationRecords[] to the PUT /students/:id/education
    // body shape, filtered/ordered by the applied level's required records,
    // with the GPA-percent guarantee applied.
    const education = appliedLevelKey
      ? mapExtractionToEducation(extracted.educationRecords, appliedLevelKey)
      : [];

    const eduUpserted = { skipped: true, level: null as string | null };
    if (extracted.confidence === "low") {
      extracted.extractedNotes = [
        extracted.extractedNotes,
        "Low confidence — extracted fields were not saved. Please review the draft.",
      ].filter(Boolean).join(" ");
    }

    res.json({ extracted, warnings, profileUpdated:false, extractorId: extractor.id || null, eduUpserted, education, appliedLevel: appliedLevelKey });
    await recordExtractorRun({
      extractorId: extractor.id,
      scope,
      documentCount: documents.length,
      documentTypes: [extracted.documentType].filter(Boolean) as string[],
      model,
      promptTokens: (message as any).usage?.input_tokens ?? null,
      completionTokens: (message as any).usage?.output_tokens ?? null,
      latencyMs: Date.now() - runStart,
      status: "success",
      triggeredBy: (req as any).user?.id ?? null,
    });
  } catch (err: any) {
    logOperationalError("documents.operation_failed",err);
    res.status(err instanceof AiLaneQueueError ? 503 : 500).json({
      error: err instanceof AiLaneQueueError
        ? "AI analysis is busy. Your documents remain available; please retry shortly."
        : "AI extraction failed",
    });
    await recordExtractorRun({
      extractorId: extractor.id,
      scope,
      documentCount: 0,
      model: extractor.model,
      latencyMs: Date.now() - runStart,
      status: "error",
      errorMessage: "AI_EXTRACTION_FAILED",
      triggeredBy: (req as any).user?.id ?? null,
    });
  }
});

const LEAD_FIELDS = [
  "firstName", "lastName", "email", "phone", "nationality",
  "interestedProgram", "interestedUniversity", "interestedCountry",
  "source", "estimatedValue", "notes",
];
const STUDENT_FIELDS = [
  "firstName", "lastName", "email", "phone", "nationality", "dateOfBirth",
  "passportNumber", "highSchool", "graduationYear", "gpa", "languageScore",
  "motherName", "fatherName", "passportExpiry", "passportIssueDate", "address", "notes",
];

// Maximum data rows accepted per bulk import to protect the DB / request budget.
const BULK_CSV_MAX_ROWS = 5000;

function normHeader(h: string): string {
  return String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Synonyms shared by both entities (names, contact, nationality, notes).
const SHARED_SYNONYMS: Record<string, string> = {
  firstname: "firstName", fname: "firstName", givenname: "firstName", givennames: "firstName",
  ad: "firstName", adi: "firstName", isim: "firstName", name: "firstName",
  lastname: "lastName", surname: "lastName", lname: "lastName", familyname: "lastName",
  soyad: "lastName", soyadi: "lastName", soyisim: "lastName",
  email: "email", emailaddress: "email", mail: "email", eposta: "email", epostaadresi: "email",
  phone: "phone", phonenumber: "phone", mobile: "phone", mobilephone: "phone", tel: "phone",
  telephone: "phone", telefon: "phone", gsm: "phone", cep: "phone", ceptelefonu: "phone", whatsapp: "phone",
  nationality: "nationality", citizenship: "nationality", uyruk: "nationality", milliyet: "nationality",
  notes: "notes", note: "notes", comment: "notes", comments: "notes", remarks: "notes",
  aciklama: "notes", description: "notes",
};
const LEAD_SYNONYMS: Record<string, string> = {
  interestedprogram: "interestedProgram", program: "interestedProgram", programofinterest: "interestedProgram",
  bolum: "interestedProgram", department: "interestedProgram", major: "interestedProgram",
  interesteduniversity: "interestedUniversity", university: "interestedUniversity", uni: "interestedUniversity",
  universite: "interestedUniversity",
  interestedcountry: "interestedCountry", destinationcountry: "interestedCountry", targetcountry: "interestedCountry",
  hedefulke: "interestedCountry", country: "interestedCountry",
  source: "source", leadsource: "source", kaynak: "source",
  estimatedvalue: "estimatedValue", value: "estimatedValue", dealvalue: "estimatedValue",
  amount: "estimatedValue", deger: "estimatedValue", tutar: "estimatedValue", budget: "estimatedValue",
};
const STUDENT_SYNONYMS: Record<string, string> = {
  dateofbirth: "dateOfBirth", dob: "dateOfBirth", birthdate: "dateOfBirth", birthday: "dateOfBirth",
  dogumtarihi: "dateOfBirth",
  passportnumber: "passportNumber", passportno: "passportNumber", passport: "passportNumber",
  pasaport: "passportNumber", pasaportno: "passportNumber",
  highschool: "highSchool", school: "highSchool", lise: "highSchool",
  graduationyear: "graduationYear", gradyear: "graduationYear", mezuniyetyili: "graduationYear",
  gpa: "gpa", gradepointaverage: "gpa", ortalama: "gpa",
  languagescore: "languageScore", langscore: "languageScore", ielts: "languageScore",
  toefl: "languageScore", dilpuani: "languageScore",
  mothername: "motherName", anneadi: "motherName",
  fathername: "fatherName", babaadi: "fatherName",
  passportexpiry: "passportExpiry", passportexpiration: "passportExpiry", passportexpirydate: "passportExpiry",
  passportissuedate: "passportIssueDate", passportissue: "passportIssueDate",
  address: "address", adres: "address",
};

function buildHeaderMap(isLead: boolean): Record<string, string> {
  const fields = isLead ? LEAD_FIELDS : STUDENT_FIELDS;
  const map: Record<string, string> = {};
  // Canonical field names always map to themselves.
  for (const f of fields) map[normHeader(f)] = f;
  Object.assign(map, SHARED_SYNONYMS, isLead ? LEAD_SYNONYMS : STUDENT_SYNONYMS);
  // Drop any synonym whose target isn't valid for this entity.
  const valid = new Set(fields);
  for (const k of Object.keys(map)) {
    if (!valid.has(map[k])) delete map[k];
  }
  return map;
}

/**
 * Parse a CSV string into a header row + data rows using SheetJS so quoting,
 * embedded commas and newlines are handled correctly.
 */
function parseCsvRows(csvData: string): string[][] {
  const wb = XLSX.read(csvData, { type: "string", raw: false });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const sheet = wb.Sheets[sheetName];
  return XLSX.utils.sheet_to_json<string[]>(sheet, {
    header: 1,
    defval: "",
    blankrows: false,
    raw: false,
  });
}

router.post(
  "/ai/extract-bulk-csv",
  crmAction("students.import"),
  requireAuth,
  requireRole(...STAFF_ROLES, ...AGENT_ROLES),
  aiRateLimit(20, "ai-authenticated-csv"),
  aiJson,
  async (req, res): Promise<void> => {
  try {
    const { csvData, entity } = req.body as { csvData: string; entity?: "student" | "lead" };
    if (!csvData || !csvData.trim()) {
      res.status(400).json({ error: "No CSV data provided" });
      return;
    }
    const isLead = entity === "lead";
    const fields = isLead ? LEAD_FIELDS : STUDENT_FIELDS;

    const rows = parseCsvRows(csvData);
    if (rows.length < 2) {
      res.json({ students: [], records: [] });
      return;
    }

    const headers = (rows[0] || []).map((h) => String(h ?? "").trim());
    const headerMap = buildHeaderMap(isLead);
    const colToField: (string | null)[] = headers.map((h) => headerMap[normHeader(h)] ?? null);

    // Fuzzy header fallback: if the required name columns weren't recognized,
    // ask the AI to map ONLY the header names (a tiny payload, never row data).
    const haveName = colToField.includes("firstName") && colToField.includes("lastName");
    if (!haveName) {
      const unmappedIdx = colToField
        .map((f, i) => (f === null ? i : -1))
        .filter((i) => i >= 0 && headers[i]);
      if (unmappedIdx.length > 0) {
        try {
          const connection = await getDocumentAiConnection("claude", { fallbackToDefault: false });
          const anthropic = connection.client;
          const claudeConfig = { model: connection.model };
          const msg = await documentAiScheduler.run(
            { laneKey: "staff-csv", connectionKey: "claude" },
            () => anthropic.messages.create({
              model: claudeConfig.model || DEFAULT_CSV_MODEL,
              max_tokens: 1024,
              messages: [{
                role: "user",
                content: `Map each CSV column header to exactly one of these canonical field names, or null if none fit. Canonical fields: ${fields.join(", ")}.
Return ONLY a JSON object whose keys are the EXACT header strings and whose values are a canonical field name or null. No explanation.
Headers: ${JSON.stringify(unmappedIdx.map((i) => headers[i]))}`,
              }],
            }),
          );
          const tb = msg.content.find((b) => b.type === "text");
          if (tb && tb.type === "text") {
            const m = tb.text.match(/\{[\s\S]*\}/);
            if (m) {
              const mapping = JSON.parse(m[0]) as Record<string, string | null>;
              const validSet = new Set(fields);
              for (const i of unmappedIdx) {
                const target = mapping[headers[i]];
                if (target && validSet.has(target) && !colToField.includes(target)) {
                  colToField[i] = target;
                }
              }
            }
          }
        } catch (err) {
          // AI mapping is best-effort; deterministic mapping still applies.
          console.warn("CSV header AI-mapping fallback failed:", (err as any)?.message || err);
        }
      }
    }

    const records: Record<string, any>[] = [];
    for (let r = 1; r < rows.length && records.length < BULK_CSV_MAX_ROWS; r++) {
      const row = rows[r] || [];
      const rec: Record<string, any> = {};
      for (let c = 0; c < colToField.length; c++) {
        const field = colToField[c];
        if (!field) continue;
        const raw = row[c];
        const v = raw == null ? "" : String(raw).trim();
        if (v === "") continue;
        rec[field] = v;
      }
      // Skip fully empty rows; rows missing names are reported by the bulk insert.
      if (rec.firstName || rec.lastName) records.push(rec);
    }

    res.json({ students: records, records });
  } catch (err: any) {
    console.error("CSV parse error:", err);
    res.status(500).json({ error: "CSV parsing failed" });
  }
  },
);

// ---------------------------------------------------------------------------
// FAZ 1 — POST /ai/students/:id/extract-education
//
// Creates durable review requests for stored education evidence. The student
// previews and approves through the common intake. No provider or profile writes.
// ---------------------------------------------------------------------------

const extractEducationParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

router.post(
  "/ai/students/:id/extract-education",
  crmAction("documents.upload"),
  requireAuth,
  requireRole(...STAFF_ROLES),
  requireAgentStaffPermission("students"),
  aiRateLimit(10, "ai-student-education"),
  validate({ params: extractEducationParamsSchema }),
  async (req, res): Promise<void> => {
    const { id: studentId } = getValidated<{ params: typeof extractEducationParamsSchema }>(req).params;
    const access = await assertCanAccessStudent(req, studentId);
    if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
    try {
      // Core moved to ../lib/educationAutoExtract so the automatic
      // document-upload trigger reuses EXACTLY the same logic.
      const result = await runEducationExtraction({
        studentId,
        actorUserId: req.user!.id,
        ip: req.ip,
      });
      switch (result.status) {
        case "not_found":
          res.status(404).json({ error: "Student not found" });
          return;
        case "ai_unavailable":
          res.status(503).json({ error: result.error });
          return;
        case "ai_failed":
          console.error("[ai-extract-education] extraction failed:", result.error);
          res.status(500).json({ error: "AI extraction failed" });
          return;
        case "skipped_filled":
          // Manual endpoint never sets skipIfFilled — unreachable, kept for
          // exhaustiveness.
          res.json({ records: [], warnings: [], levelKey: null, upserted: 0 });
          return;
        case "ok":
          res.status(202).json({
            requiresStudentApproval: true,
            profileUpdated: false,
            records: result.records,
            warnings: result.warnings,
            levelKey: result.levelKey,
            upserted: result.upserted,
          });
          return;
      }
    } catch (err) {
      console.error("[ai-extract-education] extraction failed:", err);
      res.status(500).json({ error: "AI extraction failed" });
    }
  },
);

export default router;
