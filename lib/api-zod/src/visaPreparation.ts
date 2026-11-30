import { z } from "zod/v4";
import { VISA_REPORT_TOPICS } from "./visaReportTopics";

const shortText = z.string().trim().min(1).max(200);
export const visaCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^TEST-[A-Z0-9][A-Z0-9_-]{0,33}$/);
const countryCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/);
export const visaDate = z.iso.date();
const sourceText = z.string().trim().max(12_000);

const officialUrl = z
  .url({
    protocol: /^https$/,
    hostname: /^(?!.*\.(?:local|internal)$)[a-z0-9.-]+\.[a-z]{2,}$/i,
  })
  .max(2048)
  .regex(
    /^https:\/\/[a-z0-9.-]+(?:[/?#]|$)/i,
    "Use an HTTPS source URL without credentials",
  );

export const visaRequirement = z
  .object({
    topic: z.enum(VISA_REPORT_TOPICS).optional(),
    code: visaCode,
    name: shortText,
    requirement: z.enum(["required", "conditional", "optional"]),
    condition: z.string().trim().max(500),
    sourceCode: visaCode,
  })
  .superRefine((item, ctx) => {
    if ((item.requirement === "conditional") !== Boolean(item.condition)) {
      ctx.addIssue({
        code: "custom",
        path: ["condition"],
        message: "A condition is required only for a conditional item",
      });
    }
  });

export const visaStep = z.object({
  position: z.number().int().min(1).max(100),
  name: shortText,
  description: z.string().trim().min(1).max(2000),
  sourceCode: visaCode,
});

export const visaRoute = z
  .object({
    code: visaCode,
    name: shortText,
    nationality: countryCode,
    residence: countryCode,
    applicationCountry: countryCode,
    destination: countryCode,
    visaType: shortText,
    consularRegion: z.string().trim().max(120),
    reviewOn: visaDate,
    requirements: z.array(visaRequirement).max(100),
    steps: z.array(visaStep).max(100),
  })
  .superRefine((route, ctx) => {
    if (
      new Set(route.requirements.map((item) => item.code)).size !==
      route.requirements.length
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["requirements"],
        message: "Duplicate document code",
      });
    }
    if (
      new Set(route.steps.map((item) => item.position)).size !==
      route.steps.length
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: "Duplicate step position",
      });
    }
  });

export const visaSource = z
  .object({
    code: visaCode,
    routeCode: visaCode,
    // Explicit additional bindings; omitted on historical single-route sources.
    additionalRouteCodes: z
      .array(visaCode)
      .max(1999)
      .transform((codes) => [...new Set(codes)].sort())
      .optional(),
    institution: shortText,
    url: officialUrl,
    text: sourceText,
    checkedOn: visaDate,
    validThrough: visaDate,
    conflict: z.boolean(),
    authorityType: z
      .enum(["government", "consulate", "authorized_provider"])
      .optional(),
    authorizationUrl: officialUrl.optional(),
  })
  .refine((source) => source.checkedOn <= source.validThrough, {
    path: ["validThrough"],
    message: "Expiry precedes review date",
  })
  .transform((source) => {
    if (source.additionalRouteCodes)
      source.additionalRouteCodes = source.additionalRouteCodes.filter(
        (code) => code !== source.routeCode,
      );
    if (!source.additionalRouteCodes?.length)
      delete source.additionalRouteCodes;
    return source;
  });

/** Operational registry only. Listing a destination grants no route or AI access. */
export const visaDestination = z.object({
  country: countryCode,
  name: shortText,
  notes: z.string().trim().max(2000),
  paused: z.boolean(),
});
export type VisaDestination = z.infer<typeof visaDestination>;
export type VisaDestinationEntry = {
  data: VisaDestination;
  updatedAt: string;
  updatedBy: number;
  history: Array<{ data: VisaDestination; at: string; actorId: number }>;
};

export const visaInstructions = z.object({
  code: z.literal("TEST-INSTRUCTIONS"),
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2}$/),
  tone: shortText,
  format: z.enum(["checklist", "report"]),
  directions: z.string().trim().max(2000),
});

export type VisaRequirement = z.infer<typeof visaRequirement>;
export type VisaStep = z.infer<typeof visaStep>;
export type VisaRoute = z.infer<typeof visaRoute>;
export type VisaSource = z.infer<typeof visaSource>;
export type VisaInstructions = z.infer<typeof visaInstructions>;
export type VisaPdf = { id: string; hash: string; name: string };
export type VisaSourceContent = VisaSource & { pdf?: VisaPdf };

export type VisaRecordKind = "routes" | "sources" | "instructions";
export type VisaDraft<T> = { data: T; editors: number[]; savedAt: string };
export type VisaVersion<T> = {
  version: number;
  data: T;
  publishedBy: number;
  publishedAt: string;
  scope?: string;
  routeScopes?: Record<string, string>;
  sourceVersions?: Record<string, number>;
};
export type VisaRecord<T> = {
  draft?: VisaDraft<T>;
  activeVersion: number | null;
  versions: VisaVersion<T>[];
};
export type VisaCatalog = {
  routes: Record<string, VisaRecord<VisaRoute>>;
  sources: Record<string, VisaRecord<VisaSourceContent>>;
  instructions: Record<string, VisaRecord<VisaInstructions>>;
  destinations?: Record<string, VisaDestinationEntry>;
};

export type VisaWorkbookRow = {
  sheet: string;
  row: number;
  code: string;
  action: "new" | "updated" | "unchanged" | "conflict" | "error";
  issue?: string;
};
export type VisaWorkbookPreview = {
  revision: number;
  hash: string;
  rows: VisaWorkbookRow[];
  canImport: boolean;
};

export type VisaRouteIssue =
  | "destination_paused"
  | "unapproved"
  | "review_due"
  | "invalid_source"
  | "source_changed"
  | "missing_rules"
  | "route_conflict";
export type VisaCatalogDestination = {
  country: string;
  name: string;
  institutions: number;
  programs: number;
};
export type VisaCatalogResponse = {
  availableDestinations?: VisaCatalogDestination[];
  revision: number;
  catalog: VisaCatalog;
  canPublish: boolean;
  actorId: number;
  sourceChecks: Record<string, VisaRouteIssue[]>;
  activeSourceChecks?: Record<string, VisaRouteIssue[]>;
};

export type VisaPreviewResult = {
  routeVersion: number;
  instructionVersion: number;
  language: string;
  tone: string;
  format: VisaInstructions["format"];
  requirements: Array<{
    code: string;
    name: string;
    state: "verified" | "missing" | "unresolved" | "optional";
    sourceCode: string;
  }>;
  steps: VisaStep[];
  complete: boolean;
};

export function publishedVisaVersion<T>(
  record?: VisaRecord<T>,
): VisaVersion<T> | undefined {
  return record?.versions.find(
    (version) => version.version === record.activeVersion,
  );
}

export function visaEditableData<T>(record: VisaRecord<T>): T {
  return (
    record.draft?.data ??
    publishedVisaVersion(record)?.data ??
    record.versions.at(-1)!.data
  );
}

/** No wildcard or inferred country coverage: every binding is explicit. */
export function visaSourceRoutes(
  source: Pick<VisaSource, "routeCode" | "additionalRouteCodes">,
): string[] {
  return [
    ...new Set([source.routeCode, ...(source.additionalRouteCodes ?? [])]),
  ];
}
export function visaSourceCoversRoute(
  source: Pick<VisaSource, "routeCode" | "additionalRouteCodes">,
  routeCode: string,
): boolean {
  return visaSourceRoutes(source).includes(routeCode);
}
