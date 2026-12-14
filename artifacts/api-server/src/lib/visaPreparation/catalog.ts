import {
  publishedVisaVersion,
  visaSourceRoutes,
  visaSourceCoversRoute,
  visaEditableData,
  type VisaCatalog,
  type VisaRecordKind,
  type VisaDestination,
  type VisaPreviewResult,
  type VisaRecord,
  type VisaRoute,
  type VisaRouteIssue,
} from "@workspace/api-zod";

import { VISA_MAX_RECORDS } from "./limits";

export class VisaPreparationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}

export const emptyVisaCatalog = (): VisaCatalog => ({
  routes: {},
  sources: {},
  instructions: {},
});
export const visaToday = () => new Date().toISOString().slice(0, 10);

export function routeScope(route: VisaRoute): string {
  return JSON.stringify(
    [
      route.nationality,
      route.residence,
      route.applicationCountry,
      route.destination,
      route.visaType,
      route.consularRegion,
    ].map((part) => part.normalize("NFKC").toLowerCase().replace(/\s+/g, " ")),
  );
}

export function sameVisaContent(a: unknown, b: unknown): boolean {
  // JSONB reparses object keys in a different order. Arrays retain meaningful order.
  const ordered = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(ordered);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([key, item]) => [key, ordered(item)]),
    );
  };
  return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
}

function assertVisaEditor(actorId: number) {
  if (!Number.isSafeInteger(actorId) || actorId < 1)
    throw new VisaPreparationError(403, "invalid_editor");
}

export function saveVisaDraft<T extends { code: string }>(
  records: Record<string, VisaRecord<T>>,
  data: T,
  actorId: number,
  now: string,
  reopen = false,
): boolean {
  assertVisaEditor(actorId);
  const record = Object.hasOwn(records, data.code) ? records[data.code] : undefined;
  if (["__proto__", "prototype", "constructor"].includes(data.code))
    throw new VisaPreparationError(422, "invalid_code");
  if (
    record &&
    sameVisaContent(data, visaEditableData(record)) &&
    (record.draft || !reopen)
  )
    return false;
  if (!record && Object.keys(records).length >= VISA_MAX_RECORDS)
    throw new VisaPreparationError(422, "catalog_limit");
  const draft = {
    data,
    editors: [...new Set([...(record?.draft?.editors ?? []), actorId])],
    savedAt: now,
  };
  records[data.code] = {
    draft,
    activeVersion: record?.activeVersion ?? null,
    versions: record?.versions ?? [],
  };
  return true;
}

function publishRecord<T>(
  record: VisaRecord<T> | undefined,
  actorId: number,
  now: string,
  metadata: {
    scope?: string;
    routeScopes?: Record<string, string>;
    sourceVersions?: Record<string, number>;
  },
): void {
  if (!record?.draft) throw new VisaPreparationError(409, "missing_draft");
  if (!Array.isArray(record.draft.editors) || !record.draft.editors.length ||
      record.draft.editors.some(id => !Number.isSafeInteger(id) || id < 1 || id === actorId))
    throw new VisaPreparationError(403, "independent_reviewer");
  if (record.versions.length >= 100)
    throw new VisaPreparationError(422, "catalog_limit");
  const version = (record.versions.at(-1)?.version ?? 0) + 1;
  record.versions.push({
    version,
    data: record.draft.data,
    publishedBy: actorId,
    publishedAt: now,
    ...metadata,
  });
  record.activeVersion = version;
  delete record.draft;
}

export function visaRouteIssues(
  catalog: VisaCatalog,
  route: VisaRoute,
  today: string,
  pins?: Record<string, number>,
): VisaRouteIssue[] {
  const issues = new Set<VisaRouteIssue>();
  const scope = routeScope(route);
  if (catalog.destinations?.[route.destination]?.data.paused)
    issues.add("destination_paused");
  if (route.reviewOn < today) issues.add("review_due");
  if (!route.requirements.length || !route.steps.length)
    issues.add("missing_rules");
  if (
    Object.values(catalog.routes).some((record) => {
      const current = publishedVisaVersion(record);
      return (
        current &&
        current.data.code !== route.code &&
        routeScope(current.data) === scope
      );
    })
  )
    issues.add("route_conflict");

  for (const row of [...route.requirements, ...route.steps]) {
    const source = catalog.sources[row.sourceCode];
    const current = publishedVisaVersion(source);
    if (
      !current ||
      !visaSourceCoversRoute(current.data, route.code) ||
      (current.routeScopes?.[route.code] ??
        (current.data.routeCode === route.code ? current.scope : undefined)) !==
        scope ||
      current.data.checkedOn > today ||
      current.data.validThrough < today ||
      current.data.conflict ||
      (current.data.authorityType === "authorized_provider" &&
        !current.data.authorizationUrl) ||
      source?.draft?.data.conflict ||
      (!current.data.text && !current.data.pdf)
    ) {
      issues.add("invalid_source");
    } else if (pins && pins[row.sourceCode] !== current.version) {
      issues.add("source_changed");
    }
  }
  return [...issues];
}

export function publishVisaRecord(
  catalog: VisaCatalog,
  kind: VisaRecordKind,
  code: string,
  actorId: number,
  now: string,
): void {
  const today = now.slice(0, 10);
  assertVisaEditor(actorId);
  const record = Object.hasOwn(catalog[kind], code) ? catalog[kind][code] : undefined;
  if (!record?.draft) throw new VisaPreparationError(409, "missing_draft");
  if (!Array.isArray(record.draft.editors) || !record.draft.editors.length ||
      record.draft.editors.some(id => !Number.isSafeInteger(id) || id < 1 || id === actorId))
    throw new VisaPreparationError(403, "independent_reviewer");
  if (kind === "routes") {
    const route = catalog.routes[code]!.draft!.data;
    const [problem] = visaRouteIssues(catalog, route, today);
    if (problem) throw new VisaPreparationError(422, problem);
    const pins = Object.fromEntries(
      [...route.requirements, ...route.steps].map(({ sourceCode }) => [
        sourceCode,
        publishedVisaVersion(catalog.sources[sourceCode])!.version,
      ]),
    );
    publishRecord(catalog.routes[code], actorId, now, { sourceVersions: pins });
  } else if (kind === "sources") {
    const source = catalog.sources[code]!.draft!.data;
    const route = catalog.routes[source.routeCode];
    if (
      source.authorityType === "authorized_provider" &&
      !source.authorizationUrl
    )
      throw new VisaPreparationError(422, "invalid_source");
    if (
      !route ||
      visaSourceRoutes(source).some((code) => !catalog.routes[code]) ||
      source.conflict ||
      source.checkedOn > today ||
      source.validThrough < today ||
      (!source.text && !source.pdf)
    )
      throw new VisaPreparationError(422, "invalid_source");
    publishRecord(catalog.sources[code], actorId, now, {
      scope: routeScope(visaEditableData(route)),
      ...(source.additionalRouteCodes?.length
        ? {
            routeScopes: Object.fromEntries(
              visaSourceRoutes(source).map((code) => [
                code,
                routeScope(visaEditableData(catalog.routes[code]!)),
              ]),
            ),
          }
        : {}),
    });
  } else {
    publishRecord(catalog.instructions[code], actorId, now, {});
  }
}

export function previewVisaPreparation(
  catalog: VisaCatalog,
  code: string,
  scenario: "complete" | "missing" | "unresolved",
  today: string,
): VisaPreviewResult {
  const route = publishedVisaVersion(catalog.routes[code]);
  if (!route) throw new VisaPreparationError(422, "unapproved");
  const [problem] = visaRouteIssues(
    catalog,
    route.data,
    today,
    route.sourceVersions,
  );
  if (problem) throw new VisaPreparationError(422, problem);
  const instructions = publishedVisaVersion(
    catalog.instructions["TEST-INSTRUCTIONS"],
  );
  if (!instructions)
    throw new VisaPreparationError(422, "instructions_unapproved");

  const target = route.data.requirements.find(
    (item) => item.requirement !== "optional",
  );
  const requirements: VisaPreviewResult["requirements"] =
    route.data.requirements.map((item) => ({
      code: item.code,
      name: item.name,
      sourceCode: item.sourceCode,
      state:
        item.requirement === "optional"
          ? "optional"
          : item.code === target?.code && scenario !== "complete"
            ? scenario
            : "verified",
    }));
  return {
    routeVersion: route.version,
    instructionVersion: instructions.version,
    language: instructions.data.language,
    tone: instructions.data.tone,
    format: instructions.data.format,
    requirements,
    steps: [...route.data.steps].sort((a, b) => a.position - b.position),
    complete: requirements.every(
      (item) => item.state === "verified" || item.state === "optional",
    ),
  };
}

/** Registry edits never approve rules or make a preparation case eligible. */
export function saveVisaDestination(
  catalog: VisaCatalog,
  data: VisaDestination,
  actorId: number,
  now: string,
): boolean {
  assertVisaEditor(actorId);
  const entries = (catalog.destinations ??= {}),
    previous = entries[data.country];
  if (previous && sameVisaContent(previous.data, data)) return false;
  if (!previous && Object.keys(entries).length >= 250)
    throw new VisaPreparationError(422, "catalog_limit");
  if ((previous?.history.length ?? 0) >= 100)
    throw new VisaPreparationError(422, "catalog_limit");
  entries[data.country] = {
    data,
    updatedAt: now,
    updatedBy: actorId,
    history: [
      ...(previous?.history ?? []),
      ...(previous
        ? [
            {
              data: previous.data,
              at: previous.updatedAt,
              actorId: previous.updatedBy,
            },
          ]
        : []),
    ],
  };
  return true;
}
