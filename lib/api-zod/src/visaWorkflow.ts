import { z } from "zod/v4";
import type { VisaReportTopic, VisaControl, VisaTopicAssessment } from "./visaReportTopics";

export const VISA_TEST_NOTICE = "TEST-NOTICE-1";
export const VISA_TEST_SCORE_POLICY = "TEST-SCORE-4-TOPICS95-MEAN";
export const VISA_PREPARATION_SCORE_CEILING = 95;
export const VISA_SCORE_COLORS = { completeness: "#eab308", currency: "#ed1c24", consistency: "#16a34a", requirements: "#2563eb", overall: "#7c3aed" } as const;
export const visaTestIdentity = z
  .string()
  .regex(/^TEST-[A-Z0-9][A-Z0-9_-]{0,60}$/);
export const visaWorkflowChannel = z.enum(["email", "whatsapp"]);
export const visaPipelineType = z.enum([
  "lead",
  "student",
  "application",
  "work",
]);
export type VisaPipelineType = z.infer<typeof visaPipelineType>;
export const visaStageScope = z
  .object({
    entityType: visaPipelineType.optional(),
    boardId: z.uuid().optional(),
  })
  .refine(
    (value) => (value.entityType === "work") === Boolean(value.boardId),
    "Work pipeline identity required only for work stages",
  );
export const visaStageBindingKey = (value: {
  stageKey: string;
  entityType?: VisaPipelineType;
  boardId?: string;
}) =>
  JSON.stringify([
    value.entityType ?? "application",
    value.boardId ?? "",
    value.stageKey,
  ]);
export const visaStageRule = z
  .object({
    ...visaStageScope.shape,
    stageKey: z.string().min(1).max(100),
    enabled: z.boolean(),
    audience: z.enum(["individual", "agent", "both"]),
    channels: z
      .array(
        z.object({
          channel: visaWorkflowChannel,
          senderId: z.number().int().positive(),
          templateId: z.number().int().positive(),
        }),
      )
      .max(2),
  })
  .refine(
    (rule) =>
      new Set(rule.channels.map((row) => row.channel)).size ===
      rule.channels.length,
    "Duplicate channel",
  )
  .refine(
    (value) => visaStageScope.safeParse(value).success,
    "Invalid pipeline scope",
  );
export type VisaStageRule = z.infer<typeof visaStageRule>;
export type VisaWorkflowActor = {
  id: number;
  role: string;
  synthetic: boolean;
  simulation?: true;
  /** Per-request, server-resolved membership. Never accepted from a command. */
  recordAccess?: {
    applicationId: number;
    studentId: number;
    student: boolean;
    agency: boolean;
    agencyDocuments?: boolean;
  };
};
export type VisaTestApplication = {
  activationBinding?: {
    entityType: VisaPipelineType;
    recordId: string;
    boardId?: string;
  };
  /** Server-resolved staging record, never a production enrollment decision. */
  recordBinding?: {
    applicationId: number;
    studentId: number;
    agentId?: number;
    finalDocumentId: number;
    finalDocumentHash: string;
    confirmedBy: number;
    confirmedAt: string;
  };
  code: string;
  studentCode: string;
  studentActorId: number;
  agentActorId: number | null;
  name: string;
  institution: string;
  program: string;
  nationality: string;
  residence: string;
  applicationCountry: string;
  destination: string;
  visaType: string;
  consularRegion: string;
  stageKey: string;
  trigger?: { entityType: VisaPipelineType; boardId?: string };
  finalAcceptanceVerified: boolean;
  separatePaymentVerified: boolean;
  contacts: Record<
    "student" | "agent",
    Record<
      "email" | "whatsapp",
      {
        verified: boolean;
        permission: boolean;
        suppressed: boolean;
        quietUntil?: string;
      }
    >
  >;
};
export type VisaTestDocument = {
  sourceDocumentId?: number;
  code: string;
  requirementCode: string;
  version: number;
  hash: string;
  origin: "existing" | "new";
  status: "verified" | "unreadable" | "expired" | "conflicting" | "unverified";
  receivedAt: string;
  deleted: boolean;
};
export type VisaCaseCheck = {
  topic?: VisaReportTopic;
  controls?: Record<VisaControl, boolean>;
  condition?: string;
  code: string;
  name: string;
  requirement: "required" | "conditional" | "optional";
  sourceCode: string;
  state:
    | "verified"
    | "missing"
    | "unresolved"
    | "unreadable"
    | "expired"
    | "conflicting"
    | "not_applicable"
    | "optional";
  critical: boolean;
};
export type VisaCaseAssessment = {
  topics?: VisaTopicAssessment[];
  evaluationHash?: string;
  policy: string; // Historical reports retain their original scoring policy.
  total: number;
  areas: {
    completeness: number;
    currency: number;
    consistency: number;
    requirements: number;
  };
  complete: boolean;
  checks: VisaCaseCheck[];
  inputHash: string;
  routeVersion: number;
  instructionVersion: number;
  sourceVersions: Record<string, number>;
};
export type VisaReportBranding = {
  owner: "platform" | "agency";
  ownerId: number | null;
  name: string;
  primaryColor: string;
  accentColor: string;
  logo?: { sourceUrl: string; dataUrl: string; sha256: string };
};
export type VisaCaseReport = {
  id: string;
  version: number;
  createdAt: string;
  kind: "preliminary" | "completed";
  assessment: VisaCaseAssessment;
  reference: string;
  applicationCode: string;
  name: string;
  institution: string;
  program: string;
  brand: "Find And Study";
  /** Frozen presentation; absent on historical reports. Never resolved at download. */
  presentationVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  routeContext?: { applicationCountry: string; destination: string; consularRegion: string };
  guidance?: {
    requirements: Array<{
      code: string;
      condition: string;
      conditionDecision: boolean | "unknown";
      explanation?: {
        locale: string;
        text: string;
        quote: string;
        sourceCode: string;
      };
    }>;
  };
  branding?: VisaReportBranding;
  sourceLanguage: string;
  sources: Array<{
    code: string;
    institution: string;
    url: string;
    checkedOn: string;
    version: number;
  }>;
  steps: Array<{
    position: number;
    name: string;
    description: string;
    sourceCode: string;
  }>;
  snapshotHash: string;
};
export type VisaCase = {
  id: string;
  application: VisaTestApplication;
  routeCode: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  active: boolean;
  documents: VisaTestDocument[];
  conditions: Record<string, boolean | "unknown">;
  evaluations?: Array<{
    id: string;
    inputHash: string;
    policy: "TEST-KNOWN-ANSWER-1" | "TEST-DOCUMENT-REVIEW-1" | "TEST-DOCUMENT-REVIEW-2";
    status: "pending" | "completed" | "cancelled";
    startedAt: string;
    completedAt?: string;
    outputHash?: string;
    results?: Array<{
      requirementCode: string;
      documentHash: string;
      status: VisaTestDocument["status"];
      areas?: { completeness: boolean; currency: boolean; consistency: boolean; requirements: boolean };
      sourceCode?: string;
      sourceVersion?: number;
      evidenceHash?: string;
      condition?: boolean | "unknown";
      conditionEffects?: Array<{
        requirementCode: string;
        value: boolean | "unknown";
        sourceCode: string;
        sourceVersion: number;
        evidenceHash: string;
      }>;
    }>;
  }>;
  consent?: {
    actorId: number;
    noticeVersion: typeof VISA_TEST_NOTICE;
    recordedAt: string;
    routeVersion: number;
  };
  submission?: { actorId: number; recordedAt: string; inputHash: string };
  reports: VisaCaseReport[];
  helpAttempts?: Array<{
    id: string;
    requirementCode: string;
    locale: string;
    inputHash: string;
    createdAt: string;
    status: "pending" | "completed" | "failed" | "cancelled";
    mode: "simulation" | "synthetic_provider";
    text?: string;
    quote?: string;
    sourceCode?: string;
    sourceUrl?: string;
  }>;
  receipts: Array<{
    event: string;
    actorId: number;
    at: string;
    inputHash?: string;
  }>;
};
export type VisaMockInvitation = {
  kind?: "access" | "documents_missing" | "report_ready";
  fingerprint?: string;
  reportId?: string;
  documentCount?: number;
  entityType?: VisaPipelineType;
  boardId?: string;
  key: string;
  applicationCode: string;
  stageKey: string;
  channel: "email" | "whatsapp";
  recipient: "student" | "agent";
  senderId: number;
  templateId: number;
  configRevision: number;
  status: "recorded" | "cancelled" | "delivered_mock";
  recordedAt: string;
  deliveredAt?: string;
  portalPath?: string;
  reason?: string;
};
export type VisaWorkflowState = {
  schemaVersion: 1;
  /** Durable, explicitly confirmed synthetic application context, awaiting stage. */
  registrations?: Record<string, VisaTestApplication>;
  rules: VisaStageRule[];
  configRevision: number;
  cases: Record<string, VisaCase>;
  invitations: Record<string, VisaMockInvitation>;
};
export type VisaWorkflowResponse = {
  documentReviewEnabled?: boolean;
  revision: number;
  state: Omit<VisaWorkflowState, "cases"> & {
    cases: Record<
      string,
      VisaCase & {
        checklist?: VisaCaseCheck[];
        sourceBlocked?: boolean;
        assessmentBlocked?: boolean;
        evaluationComplete?: boolean;
      }
    >;
  };
  deliveryMode: "test_only";
  realDelivery: false;
};
export const emptyVisaWorkflow = (): VisaWorkflowState => ({
  schemaVersion: 1,
  rules: [],
  configRevision: 0,
  cases: {},
  invitations: {},
});
