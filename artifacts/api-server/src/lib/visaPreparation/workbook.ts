import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import {
  visaDestination,
  visaCode,
  visaEditableData,
  visaRequirement,
  visaRoute,
  visaSource,
  visaSourceRoutes,
  visaSourceCoversRoute,
  visaStep,
  type VisaDestination,
  type VisaCatalog,
  type VisaRequirement,
  type VisaRoute,
  type VisaSourceContent,
  type VisaStep,
  type VisaWorkbookRow,
} from "@workspace/api-zod";
import {
  emptyVisaCatalog,
  routeScope,
  sameVisaContent,
  VisaPreparationError,
} from "./catalog";

import {
  VISA_MAX_ROWS as MAX_VISA_ROWS,
  VISA_MAX_WORKBOOK_BYTES,
  VISA_MAX_EXPANDED_BYTES,
  VISA_MAX_RECORDS,
  visaCatalogRows,
} from "./limits";
export const MAX_VISA_WORKBOOK = VISA_MAX_WORKBOOK_BYTES;
const sheetHeaders = {
  Destinasyonlar: ["Country", "Name", "Notes", "Paused"],
  Rotalar: [
    "RouteCode",
    "Name",
    "Nationality",
    "Residence",
    "ApplicationCountry",
    "Destination",
    "VisaType",
    "ConsularRegion",
    "ReviewOn",
  ],
  Kaynaklar: [
    "SourceCode",
    "RouteCode",
    "Institution",
    "OfficialURL",
    "Text",
    "CheckedOn",
    "ValidThrough",
    "Conflict",
    "AuthorityType",
    "AuthorizationURL",
    "AdditionalRouteCodes",
  ],
  "Kaynak Bağlantıları": ["SourceCode", "RouteCode"],
  Belgeler: [
    "RouteCode",
    "DocumentCode",
    "Name",
    "Requirement",
    "Condition",
    "SourceCode",
    "ReportTopic",
  ],
  "Süreç Adımları": [
    "RouteCode",
    "Position",
    "Name",
    "Description",
    "SourceCode",
  ],
} as const;
type SheetName = keyof typeof sheetHeaders;
type WorkbookLine = { cell: Record<string, string>; result: VisaWorkbookRow };

// Bound expanded data before handing the ZIP to the spreadsheet reader.
function checkWorkbookSize(file: Buffer) {
  const invalid = () => new VisaPreparationError(422, "invalid_workbook");
  if (
    file.length < 22 ||
    file.length > MAX_VISA_WORKBOOK ||
    file.readUInt32LE(0) !== 0x04034b50
  )
    throw invalid();
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (
    end < 0 ||
    end + 22 > file.length ||
    file.readUInt32LE(end + 4) !== 0 ||
    end + 22 + file.readUInt16LE(end + 20) !== file.length
  )
    throw invalid();
  const entries = file.readUInt16LE(end + 10);
  const size = file.readUInt32LE(end + 12);
  const directory = file.readUInt32LE(end + 16);
  let offset = directory;
  if (
    entries < 1 ||
    entries > 60 ||
    file.readUInt16LE(end + 8) !== entries ||
    offset + size !== end
  )
    throw invalid();
  const limit = VISA_MAX_EXPANDED_BYTES;
  let expanded = 0;
  const names = new Set<string>();
  for (let index = 0; index < entries; index++) {
    if (
      offset + 46 > end ||
      file.readUInt32LE(offset) !== 0x02014b50 ||
      file.readUInt16LE(offset + 8) & 1
    )
      throw invalid();
    const flags = file.readUInt16LE(offset + 8);
    const method = file.readUInt16LE(offset + 10);
    const compressed = file.readUInt32LE(offset + 20);
    const uncompressed = file.readUInt32LE(offset + 24);
    const local = file.readUInt32LE(offset + 42);
    const nameLength = file.readUInt16LE(offset + 28);
    const next =
      offset +
      46 +
      nameLength +
      file.readUInt16LE(offset + 30) +
      file.readUInt16LE(offset + 32);
    if (
      next > end ||
      (method !== 0 && method !== 8) ||
      uncompressed > limit - expanded ||
      local + 30 > directory ||
      file.readUInt32LE(local) !== 0x04034b50
    )
      throw invalid();
    const name = file.subarray(offset + 46, offset + 46 + nameLength);
    const localNameLength = file.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + file.readUInt16LE(local + 28);
    if (
      start + compressed > directory ||
      file.readUInt16LE(local + 6) !== flags ||
      file.readUInt16LE(local + 8) !== method ||
      nameLength !== localNameLength ||
      !name.equals(file.subarray(local + 30, local + 30 + localNameLength))
    )
      throw invalid();
    const path = name.toString("utf8");
    if (
      !path ||
      names.has(path) ||
      path.startsWith("/") ||
      /\u0000|\\/.test(path) ||
      path.split("/").includes("..")
    )
      throw invalid();
    names.add(path);
    if (
      !(flags & 8) &&
      (file.readUInt32LE(local + 18) !== compressed ||
        file.readUInt32LE(local + 22) !== uncompressed)
    )
      throw invalid();
    if (method === 0) {
      if (compressed !== uncompressed) throw invalid();
    } else {
      let actual: number;
      try {
        actual = inflateRawSync(file.subarray(start, start + compressed), {
          maxOutputLength: Math.max(1, uncompressed),
        }).length;
      } catch {
        throw invalid();
      }
      if (actual !== uncompressed) throw invalid();
    }
    expanded += uncompressed;
    offset = next;
  }
  if (offset !== end) throw invalid();
}

function getLines(workbook: XLSX.WorkBook, sheet: SheetName): WorkbookLine[] {
  const table = workbook.Sheets[sheet];
  let expected: readonly string[] = sheetHeaders[sheet];
  if (sheet === "Belgeler" && table?.["!ref"] && XLSX.utils.decode_range(table["!ref"]).e.c === 5)
    expected = expected.slice(0, 6);
  if (
    sheet === "Kaynaklar" &&
    table?.["!ref"] &&
    [7, 9].includes(XLSX.utils.decode_range(table["!ref"]).e.c)
  )
    expected = expected.slice(
      0,
      XLSX.utils.decode_range(table["!ref"]).e.c + 1,
    );
  if (!table || !table["!ref"])
    throw new VisaPreparationError(422, "missing_sheet");
  const used = XLSX.utils.decode_range(table["!fullref"] ?? table["!ref"]);
  if (
    used.e.r > MAX_VISA_ROWS ||
    used.e.c >= expected.length ||
    used.s.r !== 0 ||
    used.s.c !== 0
  ) {
    throw new VisaPreparationError(422, "invalid_headers");
  }
  const rows = XLSX.utils.sheet_to_json<string[]>(table, {
    header: 1,
    defval: "",
    blankrows: true,
    raw: false,
  });
  if (expected.some((name, column) => rows[0]?.[column] !== name))
    throw new VisaPreparationError(422, "invalid_headers");
  return rows.slice(1).flatMap((row, index) => {
    const cell = Object.fromEntries(
      expected.map((name, column) => {
        const entry =
          table[XLSX.utils.encode_cell({ r: index + 1, c: column })];
        if (
          ["ReviewOn", "CheckedOn", "ValidThrough"].includes(name) &&
          entry?.t === "n" &&
          typeof entry.v === "number" &&
          entry.z &&
          XLSX.SSF.is_date(entry.z)
        ) {
          const date = XLSX.SSF.parse_date_code(entry.v, {
            date1904: Boolean(workbook.Workbook?.WBProps?.date1904),
          });
          if (date)
            return [
              name,
              [
                String(date.y).padStart(4, "0"),
                String(date.m).padStart(2, "0"),
                String(date.d).padStart(2, "0"),
              ].join("-"),
            ];
        }
        return [name, String(row[column] ?? "").trim()];
      }),
    );
    const formula = expected.some((_, column) =>
      Boolean(table[XLSX.utils.encode_cell({ r: index + 1, c: column })]?.f),
    );
    if (!formula && !Object.values(cell).some(Boolean)) return [];
    return [
      {
        cell,
        result: {
          sheet,
          row: index + 2,
          code: (cell.SourceCode && sheet === "Kaynaklar"
            ? cell.SourceCode
            : (cell.RouteCode ?? "")
          ).slice(0, 42),
          action: formula ? "error" : "new",
          ...(formula ? { issue: "formula" } : {}),
        },
      },
    ];
  });
}

function mark(
  line: WorkbookLine,
  issue: string,
  action: "error" | "conflict" = "error",
) {
  line.result.action = action;
  line.result.issue = issue;
}

function addUnique<T>(
  map: Map<string, { data: T; line: WorkbookLine }>,
  key: string,
  data: T,
  line: WorkbookLine,
) {
  const previous = map.get(key);
  if (previous) {
    mark(previous.line, "duplicate_code", "conflict");
    mark(line, "duplicate_code", "conflict");
  } else map.set(key, { data, line });
}

function setChange(line: WorkbookLine, before: unknown, after: unknown) {
  line.result.action =
    before === undefined
      ? "new"
      : sameVisaContent(before, after)
        ? "unchanged"
        : "updated";
}

export function prepareVisaWorkbook(
  file: Buffer,
  current: VisaCatalog,
  revision: number,
) {
  checkWorkbookSize(file);
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(file, {
      type: "buffer",
      cellFormula: true,
      cellNF: true,
      sheetRows: MAX_VISA_ROWS + 2,
    });
  } catch {
    throw new VisaPreparationError(422, "invalid_workbook");
  }
  const destinations = workbook.Sheets.Destinasyonlar
    ? getLines(workbook, "Destinasyonlar")
    : [];
  const routes = getLines(workbook, "Rotalar");
  const sources = getLines(workbook, "Kaynaklar");
  const bindings = workbook.Sheets["Kaynak Bağlantıları"]
    ? getLines(workbook, "Kaynak Bağlantıları")
    : [];
  const documents = getLines(workbook, "Belgeler");
  const steps = getLines(workbook, "Süreç Adımları");
  const lines = [
    ...destinations,
    ...routes,
    ...sources,
    ...bindings,
    ...documents,
    ...steps,
  ];
  if (lines.length > MAX_VISA_ROWS)
    throw new VisaPreparationError(422, "catalog_limit");
  const proposedRoutes = new Map<
    string,
    { data: VisaRoute; line: WorkbookLine }
  >();
  const proposedSources = new Map<
    string,
    { data: VisaSourceContent; line: WorkbookLine }
  >();
  const proposedDocs = new Map<
    string,
    { data: VisaRequirement; line: WorkbookLine }
  >();
  const proposedSteps = new Map<
    string,
    { data: VisaStep; line: WorkbookLine }
  >();

  const proposedDestinations = new Map<
    string,
    { data: VisaDestination; line: WorkbookLine }
  >();
  for (const line of destinations) {
    if (line.result.issue) continue;
    const c = line.cell,
      flag = c.Paused.toLowerCase();
    const parsed = visaDestination.safeParse({
      country: c.Country,
      name: c.Name,
      notes: c.Notes,
      paused: flag === "true" || flag === "1",
    });
    line.result.code = c.Country;
    if (!parsed.success || !["true", "false", "1", "0", ""].includes(flag)) {
      mark(line, "invalid_row");
      continue;
    }
    setChange(
      line,
      current.destinations?.[parsed.data.country]?.data,
      parsed.data,
    );
    addUnique(proposedDestinations, parsed.data.country, parsed.data, line);
  }
  for (const line of routes) {
    if (line.result.issue) continue;
    const c = line.cell;
    const code = c.RouteCode.toUpperCase();
    const existing =
      current.routes[code] && visaEditableData(current.routes[code]);
    const parsed = visaRoute.safeParse({
      code,
      name: c.Name,
      nationality: c.Nationality,
      residence: c.Residence,
      applicationCountry: c.ApplicationCountry,
      destination: c.Destination,
      visaType: c.VisaType,
      consularRegion: c.ConsularRegion,
      reviewOn: c.ReviewOn,
      requirements: existing?.requirements ?? [],
      steps: existing?.steps ?? [],
    });
    if (!parsed.success) {
      mark(line, parsed.error.issues[0]?.path.join(".") || "invalid_row");
      continue;
    }
    addUnique(proposedRoutes, code, parsed.data, line);
  }
  for (const line of sources) {
    if (line.result.issue) continue;
    const c = line.cell;
    const flag = c.Conflict.toLowerCase();
    const parsed = visaSource.safeParse({
      code: c.SourceCode,
      routeCode: c.RouteCode,
      ...(c.AdditionalRouteCodes
        ? {
            additionalRouteCodes: c.AdditionalRouteCodes.split(",")
              .map((code) => code.trim())
              .filter(Boolean),
          }
        : {}),
      institution: c.Institution,
      url: c.OfficialURL,
      text: c.Text,
      checkedOn: c.CheckedOn,
      validThrough: c.ValidThrough,
      conflict: flag === "true" || flag === "1",
      ...(c.AuthorityType ? { authorityType: c.AuthorityType } : {}),
      ...(c.AuthorizationURL ? { authorizationUrl: c.AuthorizationURL } : {}),
    });
    if (!parsed.success || !["true", "false", "1", "0", ""].includes(flag)) {
      mark(line, parsed.error?.issues[0]?.path.join(".") || "conflict");
      continue;
    }
    const { code, routeCode } = parsed.data;
    if (
      visaSourceRoutes(parsed.data).some(
        (code) => !proposedRoutes.has(code) && !current.routes[code],
      )
    ) {
      mark(line, "unknown_route");
      continue;
    }
    const existing =
      current.sources[code] && visaEditableData(current.sources[code]);
    if (existing && existing.routeCode !== routeCode) {
      mark(line, "source_route_conflict", "conflict");
      continue;
    }
    const data = {
      ...parsed.data,
      ...(!("AdditionalRouteCodes" in c) && existing?.additionalRouteCodes
        ? { additionalRouteCodes: existing.additionalRouteCodes }
        : {}),
      ...(!("AuthorityType" in c) && existing?.authorityType
        ? { authorityType: existing.authorityType }
        : {}),
      ...(!("AuthorizationURL" in c) && existing?.authorizationUrl
        ? { authorizationUrl: existing.authorizationUrl }
        : {}),
      ...(existing?.pdf ? { pdf: existing.pdf } : {}),
    };
    setChange(line, existing, data);
    addUnique(proposedSources, code, data, line);
  }

  const seenBindings = new Map<string, WorkbookLine>();
  for (const line of bindings) {
    if (line.result.issue) continue;
    const sourceCode = visaCode.safeParse(line.cell.SourceCode);
    const routeCode = visaCode.safeParse(line.cell.RouteCode);
    const source = sourceCode.success
      ? proposedSources.get(sourceCode.data)
      : undefined;
    if (
      !source ||
      !routeCode.success ||
      (!proposedRoutes.has(routeCode.data) && !current.routes[routeCode.data])
    ) {
      mark(line, "invalid_source");
      continue;
    }
    const key = source.data.code + "/" + routeCode.data;
    if (seenBindings.has(key)) {
      mark(seenBindings.get(key)!, "duplicate_code", "conflict");
      mark(line, "duplicate_code", "conflict");
      continue;
    }
    seenBindings.set(key, line);
    const previous =
      current.sources[source.data.code] &&
      visaEditableData(current.sources[source.data.code]);
    setChange(
      line,
      previous && visaSourceCoversRoute(previous, routeCode.data)
        ? key
        : undefined,
      key,
    );
    if (routeCode.data !== source.data.routeCode)
      source.data.additionalRouteCodes = [
        ...new Set([
          ...(source.data.additionalRouteCodes ?? []),
          routeCode.data,
        ]),
      ].sort();
    setChange(source.line, previous, source.data);
  }

  function resolvesSource(routeCode: string, sourceCode: string) {
    const source =
      proposedSources.get(sourceCode)?.data ??
      (current.sources[sourceCode] &&
        visaEditableData(current.sources[sourceCode]));
    return source ? visaSourceCoversRoute(source, routeCode) : false;
  }
  for (const line of documents) {
    if (line.result.issue) continue;
    const c = line.cell;
    const route = proposedRoutes.get(c.RouteCode.toUpperCase())?.data;
    if (!route) {
      mark(line, "unknown_route");
      continue;
    }
    const parsed = visaRequirement.safeParse({
      ...(c.ReportTopic ? { topic: c.ReportTopic } : {}),
      code: c.DocumentCode,
      name: c.Name,
      requirement: c.Requirement.toLowerCase(),
      condition: c.Condition,
      sourceCode: c.SourceCode,
    });
    if (!parsed.success) {
      mark(line, parsed.error.issues[0]?.path.join(".") || "invalid_row");
      continue;
    }
    if (!resolvesSource(route.code, parsed.data.sourceCode)) {
      mark(line, "invalid_source");
      continue;
    }
    const existing = route.requirements.find(
      (item) => item.code === parsed.data.code,
    );
    if (!("ReportTopic" in c) && existing?.topic) parsed.data.topic = existing.topic;
    setChange(line, existing, parsed.data);
    addUnique(
      proposedDocs,
      route.code + "/" + parsed.data.code,
      parsed.data,
      line,
    );
  }
  for (const line of steps) {
    if (line.result.issue) continue;
    const c = line.cell;
    const route = proposedRoutes.get(c.RouteCode.toUpperCase())?.data;
    if (!route) {
      mark(line, "unknown_route");
      continue;
    }
    const parsed = visaStep.safeParse({
      position: /^\d+$/.test(c.Position) ? Number(c.Position) : NaN,
      name: c.Name,
      description: c.Description,
      sourceCode: c.SourceCode,
    });
    if (!parsed.success) {
      mark(line, parsed.error.issues[0]?.path.join(".") || "invalid_row");
      continue;
    }
    if (!resolvesSource(route.code, parsed.data.sourceCode)) {
      mark(line, "invalid_source");
      continue;
    }
    const existing = route.steps.find(
      (item) => item.position === parsed.data.position,
    );
    setChange(line, existing, parsed.data);
    addUnique(
      proposedSteps,
      route.code + "/" + parsed.data.position,
      parsed.data,
      line,
    );
  }
  const scopes = new Map(
    Object.values(current.routes)
      .map(visaEditableData)
      .map((r) => [routeScope(r), r.code]),
  );
  for (const { data, line } of proposedRoutes.values()) {
    if (line.result.issue) continue;
    const scope = routeScope(data);
    const conflicting = scopes.get(scope);
    if (conflicting && conflicting !== data.code) {
      mark(line, "route_conflict", "conflict");
      continue;
    }
    scopes.set(scope, data.code);
    const initial =
      current.routes[data.code] && visaEditableData(current.routes[data.code]);
    for (const [key, item] of proposedDocs) {
      if (!key.startsWith(data.code + "/") || item.line.result.issue) continue;
      data.requirements = [
        ...data.requirements.filter((row) => row.code !== item.data.code),
        item.data,
      ];
    }
    for (const [key, item] of proposedSteps) {
      if (!key.startsWith(data.code + "/") || item.line.result.issue) continue;
      data.steps = [
        ...data.steps.filter((row) => row.position !== item.data.position),
        item.data,
      ];
    }
    data.requirements.sort((a, b) => a.code.localeCompare(b.code));
    data.steps.sort((a, b) => a.position - b.position);
    if (!visaRoute.safeParse(data).success) {
      mark(line, "catalog_limit");
      continue;
    }
    setChange(line, initial, data);
  }
  const merged = {
    ...current,
    routes: { ...current.routes },
    sources: { ...current.sources },
    destinations: { ...current.destinations },
  };
  for (const { data } of proposedRoutes.values())
    merged.routes[data.code] = {
      activeVersion: null,
      versions: [],
      draft: { data, editors: [], savedAt: "" },
    };
  for (const { data } of proposedSources.values())
    merged.sources[data.code] = {
      activeVersion: null,
      versions: [],
      draft: { data, editors: [], savedAt: "" },
    };
  for (const { data } of proposedDestinations.values())
    merged.destinations[data.country] = {
      data,
      updatedAt: "",
      updatedBy: 0,
      history: [],
    };
  if (
    (visaCatalogRows(merged) > MAX_VISA_ROWS ||
      Object.keys(merged.routes).length > VISA_MAX_RECORDS ||
      Object.keys(merged.sources).length > VISA_MAX_RECORDS) &&
    lines[0]
  )
    mark(lines[0], "catalog_limit");
  const rows = lines.map((line) => line.result);
  const canImport = rows.every(
    (row) => row.action !== "error" && row.action !== "conflict",
  );
  const hash = createHash("sha256")
    .update(String(revision) + ":")
    .update(file)
    .digest("hex");
  return {
    preview: { revision, hash, rows, canImport },
    destinations: [...proposedDestinations.values()].map(({ data }) => data),
    routes: [...proposedRoutes.values()].map(({ data }) => data),
    sources: [...proposedSources.values()].map(({ data }) => data),
  };
}

export function createVisaWorkbook(catalog: VisaCatalog): Buffer {
  const workbook = XLSX.utils.book_new();
  const routes = Object.values(catalog.routes).map(visaEditableData);
  const sources = Object.values(catalog.sources).map(visaEditableData);
  const records: Record<SheetName, (string | number)[][]> = {
    Destinasyonlar: Object.values(catalog.destinations ?? {}).map(
      ({ data: x }) => [x.country, x.name, x.notes, String(x.paused)],
    ),
    Rotalar: routes.map((x) => [
      x.code,
      x.name,
      x.nationality,
      x.residence,
      x.applicationCountry,
      x.destination,
      x.visaType,
      x.consularRegion,
      x.reviewOn,
    ]),
    Kaynaklar: sources.map((x) => [
      x.code,
      x.routeCode,
      x.institution,
      x.url,
      x.text,
      x.checkedOn,
      x.validThrough,
      String(x.conflict),
      x.authorityType ?? "",
      x.authorizationUrl ?? "",
      "", // Normalized binding rows avoid Excel's 32,767-character cell limit.
    ]),
    "Kaynak Bağlantıları": sources.flatMap((source) =>
      (source.additionalRouteCodes ?? []).map((code) => [source.code, code]),
    ),
    Belgeler: routes.flatMap((x) =>
      x.requirements.map((d) => [
        x.code,
        d.code,
        d.name,
        d.requirement,
        d.condition,
        d.sourceCode,
        d.topic ?? "",
      ]),
    ),
    "Süreç Adımları": routes.flatMap((x) =>
      x.steps.map((s) => [
        x.code,
        s.position,
        s.name,
        s.description,
        s.sourceCode,
      ]),
    ),
  };
  for (const name of Object.keys(sheetHeaders) as SheetName[]) {
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([[...sheetHeaders[name]], ...records[name]]),
      name,
    );
  }
  if (visaCatalogRows(catalog) > MAX_VISA_ROWS)
    throw new VisaPreparationError(422, "catalog_limit");
  const file = XLSX.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
    compression: true,
  });
  // A file emitted by this endpoint must pass the same bounded parser envelope.
  checkWorkbookSize(file);
  return file;
}

export function visaTestWorkbook(now: Date): Buffer {
  const today = now.toISOString().slice(0, 10);
  const later = new Date(now.getTime() + 30 * 86400_000)
    .toISOString()
    .slice(0, 10);
  const catalog = emptyVisaCatalog();
  const route = {
    code: visaCode.parse("TEST-EDUCATION"),
    name: "TEST education",
    nationality: "PK",
    residence: "PK",
    applicationCountry: "PK",
    destination: "TR",
    visaType: "TEST Education",
    consularRegion: "TEST",
    reviewOn: later,
    requirements: [
      {
        code: "TEST-ADMISSION",
        name: "TEST admission letter",
        requirement: "required" as const,
        condition: "",
        sourceCode: "TEST-SOURCE",
      },
    ],
    steps: [
      {
        position: 1,
        name: "TEST preparation",
        description: "Review the synthetic checklist.",
        sourceCode: "TEST-SOURCE",
      },
    ],
  };
  const source = {
    code: "TEST-SOURCE",
    routeCode: route.code,
    institution: "TEST institution",
    url: "https://example.invalid/visa-sample",
    text: "Synthetic example for workbook testing.",
    checkedOn: today,
    validThrough: later,
    conflict: false,
  };
  catalog.routes[route.code] = {
    activeVersion: null,
    versions: [],
    draft: { data: route, editors: [], savedAt: today },
  };
  catalog.sources[source.code] = {
    activeVersion: null,
    versions: [],
    draft: { data: source, editors: [], savedAt: today },
  };
  return createVisaWorkbook(catalog);
}
