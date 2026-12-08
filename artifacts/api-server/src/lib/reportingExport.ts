import { createHash } from "node:crypto";
import type { Request } from "express";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { z } from "zod";
import { getAllPermissions, pool } from "@workspace/db";
import { SESSION_COOKIE } from "./replitAuth";
import { isAbsoluteSessionExpired } from "./sessionLifetime";
import { applyPermissionOverrides } from "./permissions";
import {
  parseReportingFilters,
  resolveReportingBranchScope,
} from "./reportingContract";

export const REPORT_EXPORT_POLICY = "aggregate_numeric_csv_v1";
export const reportingExportInput = z
  .object({
    expectedActorId: z.number().int().positive().safe(),
    report: z.enum([
      "command-center",
      "funnel",
      "applications",
      "finance",
      "data-quality",
      "lead-attribution",
    ]),
    filters: z
      .object({
        from: z.string().max(10),
        to: z.string().max(10),
        season: z.string().max(20).optional(),
        branchId: z.string().max(12).optional(),
        bucket: z.enum(["day", "week", "month"]).optional(),
      })
      .strict(),
  })
  .strict();
export type ExportReport = z.infer<typeof reportingExportInput>["report"];
export class ReportExportError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
export function exportPermissions(report: ExportReport) {
  return [
    "reporting.view",
    "reporting.export",
    ...(report === "finance"
      ? ["reporting.finance", "finance.view"]
      : report === "command-center"
        ? []
        : ["reporting.operations"]),
  ];
}
/** Fresh direct internal actor, configured role, overrides and session are held
 * until the export audit commits. External principals and impersonation cannot
 * inherit another actor's export authority. No grants or defaults are seeded. */
let pendingExports = 0;
/** Four export leases per API process, including pending pool acquisitions.
 * A timeout never leaks a connection or starts late report work. */
export function acquireReportConnection(
  deadline: number,
  connect: () => Promise<PoolClient> = () => pool.connect(),
): Promise<{ client: PoolClient; release: (destroy?: boolean) => void }> {
  if (pendingExports >= 4)
    return Promise.reject(new ReportExportError(429, "REPORT_EXPORT_BUSY"));
  const wait = deadline - Date.now();
  if (wait < 1)
    return Promise.reject(
      new ReportExportError(503, "REPORT_EXPORT_TIME_BUDGET"),
    );
  pendingExports++;
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(
      () => {
        expired = true;
        reject(new ReportExportError(503, "REPORT_EXPORT_TIME_BUDGET"));
      },
      Math.min(12000, wait),
    );
    Promise.resolve()
      .then(connect)
      .then(
        (client) => {
          clearTimeout(timer);
          if (expired) {
            try {
              client.release();
            } finally {
              pendingExports--;
            }
            return;
          }
          let released = false;
          resolve({
            client,
            release(destroy = false) {
              if (released) return;
              released = true;
              try {
                client.release(destroy);
              } finally {
                pendingExports--;
              }
            },
          });
        },
        (error) => {
          clearTimeout(timer);
          pendingExports--;
          reject(error);
        },
      );
  });
}
export type ReportQueryClient = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
};
/** A single wall-clock budget covers authority, snapshot, audit and commit,
 * including the optional serialization retry. Each SQL statement is cancelled
 * by PostgreSQL within the remaining budget (and at most eight seconds). */
export function boundedReportQuery(
  client: PoolClient,
  deadline: number,
): ReportQueryClient {
  return {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[],
    ) {
      const remaining = deadline - Date.now();
      if (remaining < 1)
        throw new ReportExportError(503, "REPORT_EXPORT_TIME_BUDGET");
      await client.query(
        `SET LOCAL statement_timeout='${Math.min(8000, Math.floor(remaining))}ms'`,
      );
      return client.query<T>(text, values);
    },
  };
}
export async function lockReportExport(
  client: ReportQueryClient,
  req: Request,
  report: ExportReport,
  rawFilters: Record<string, unknown>,
) {
  const deny = (): never => {
    throw new ReportExportError(403, "REPORT_EXPORT_FORBIDDEN");
  };
  if (!req.user || req.apiTokenAuth || req.headers.authorization !== undefined)
    return deny();
  const sid = req.cookies?.[SESSION_COOKIE];
  if (typeof sid !== "string" || !/^[a-f0-9]{64}$/.test(sid)) return deny();
  const actor = (
    await client.query<{
      id: number;
      role: string;
      is_active: boolean;
      deleted_at: Date | null;
      branch_id: number | null;
      overrides: unknown;
    }>(
      `SELECT id, role, is_active, deleted_at, branch_id,
    CASE WHEN permission_overrides IS NULL THEN NULL WHEN octet_length(permission_overrides::text)<=65536 THEN permission_overrides ELSE '{"invalid":null}'::jsonb END AS overrides
    FROM users WHERE id=$1 FOR SHARE`,
      [req.user.id],
    )
  ).rows[0];
  if (
    !actor?.is_active ||
    actor.deleted_at ||
    actor.role !== req.user.role ||
    !["super_admin", "admin", "staff"].includes(actor.role) ||
    (report === "lead-attribution" && actor.role === "staff")
  )
    return deny();
  const role = (
    await client.query<{ permissions: unknown }>(
      `SELECT CASE WHEN octet_length(permissions::text)<=65536 THEN permissions ELSE NULL END AS permissions FROM roles WHERE name=$1 FOR SHARE`,
      [actor.role],
    )
  ).rows[0];
  if (
    !role ||
    !Array.isArray(role.permissions) ||
    role.permissions.length > 500 ||
    role.permissions.some(
      (p: unknown) => typeof p !== "string" || p.length > 120,
    )
  )
    return deny();
  const overrides = actor.overrides;
  if (
    overrides !== null &&
    (typeof overrides !== "object" ||
      Array.isArray(overrides) ||
      Object.keys(overrides).length > 500 ||
      Object.entries(overrides).some(
        ([k, v]) => k.length > 120 || typeof v !== "boolean",
      ))
  )
    return deny();
  const permissions = applyPermissionOverrides(
    actor.role === "super_admin" ? getAllPermissions() : role.permissions,
    overrides as Record<string, boolean> | null,
  );
  if (!exportPermissions(report).every((p) => permissions.has(p)))
    return deny();
  const session = (
    await client.query<{
      user_id: number | null;
      expire: Date;
      actor_id: unknown;
      role: unknown;
      issued_at: unknown;
      impersonated: boolean;
    }>(
      `SELECT user_id, expire, sess->'user'->'id' AS actor_id, sess->'user'->'role' AS role,
    sess->'issued_at' AS issued_at, (sess ? 'originalSid' OR sess ? 'originalUser') AS impersonated FROM sessions WHERE sid=$1 FOR SHARE`,
      [sid],
    )
  ).rows[0];
  if (
    !session ||
    session.user_id !== actor.id ||
    session.actor_id !== actor.id ||
    session.role !== actor.role ||
    session.impersonated ||
    !Number.isFinite(new Date(session.expire).getTime()) ||
    new Date(session.expire).getTime() <= Date.now() ||
    typeof session.issued_at !== "number" ||
    !Number.isSafeInteger(session.issued_at) ||
    session.issued_at <= 0 ||
    session.issued_at > Date.now() ||
    isAbsoluteSessionExpired(session.issued_at)
  )
    return deny();
  const parsed = parseReportingFilters(rawFilters);
  return {
    ...parsed,
    allowedBranchIds: resolveReportingBranchScope(
      parsed.branchId,
      actor.role === "super_admin"
        ? null
        : actor.branch_id
          ? [actor.branch_id]
          : [],
    ),
  };
}

const definitions: Record<ExportReport, Record<string, readonly string[]>> = {
  "command-center": {
    cards: [
      "leadsCreated",
      "leadsChangePercent",
      "leadConversionRate",
      "studentsCreated",
      "studentsChangePercent",
      "applicationsCreated",
      "applicationsChangePercent",
      "applicationWinRate",
      "activeApplications",
      "staleApplications",
    ],
    trend: ["leads", "students", "applications"],
  },
  funnel: {
    stages: ["value", "rateFromPrevious"],
    root: ["lost"],
    sources: [
      "leads",
      "converted",
      "applications",
      "won",
      "leadConversionRate",
      "applicationWinRate",
    ],
  },
  applications: {
    totals: ["inventory", "createdCohort"],
    stages: ["inventory", "cohort"],
    lastUpdatedAging: ["value"],
    destinations: ["applications", "won", "winRate"],
  },
  finance: {
    commissions: [
      "records",
      "grossCommission",
      "agentLiability",
      "netCommission",
      "collected",
      "outstanding",
    ],
    serviceFees: ["records", "billed", "collected", "outstanding"],
    transactions: ["records", "amount"],
  },
  "data-quality": {
    coverage: [
      "leadSourcePercent",
      "applicationLeadLineagePercent",
      "applicationCatalogLinkPercent",
    ],
    summary: ["critical", "warning"],
    checks: ["count", "affectedRecords"],
  },
  "lead-attribution": { sources: ["leads", "applications"] },
};
function cell(value: unknown): string {
  const s = String(value ?? "");
  if (s.length > 2048 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s))
    throw new ReportExportError(422, "REPORT_EXPORT_VALUE_INVALID");
  // Defence in depth even for versioned metadata. Numeric negatives stay numeric.
  const safe =
    typeof value !== "number" && /^[\s]*[=+@-]/.test(s) ? "'" + s : s;
  return '"' + safe.replaceAll('"', '""') + '"';
}
/** Numeric allowlist only: arbitrary source/stage/destination labels and record
 * identifiers are excluded. Group numbers correspond to the current report's
 * ordered groups. No generic object flattening or client-supplied report data. */
export function aggregateReportCsv(
  report: ExportReport,
  result: {
    meta: {
      metricVersion: string;
      asOf: string;
      filters: {
        from: string;
        to: string;
        season: string | null;
        branchId: number | null;
        timezone: string;
      };
    };
    data: Record<string, unknown>;
  },
) {
  const rows: unknown[][] = [
    ["section", "group", "metric", "value", "currency", "period"],
  ];
  const add = (...r: unknown[]) => {
    if (rows.length >= 10000)
      throw new ReportExportError(422, "REPORT_EXPORT_ROW_BUDGET");
    rows.push(r);
  };
  for (const key of ["metricVersion", "asOf"] as const)
    add("metadata", "", key, result.meta[key], "", "");
  for (const key of ["from", "to", "season", "timezone"] as const)
    add("filters", "", key, result.meta.filters[key], "", "");
  add(
    "filters",
    "",
    "branchScope",
    result.meta.filters.branchId === null
      ? "all_authorized"
      : "selected_authorized",
    "",
    "",
  );
  add("policy", "", "export", REPORT_EXPORT_POLICY, "", "");
  const semantics: Record<ExportReport, string> = {
    "command-center":
      "Creation cohorts and current outcomes; active/stale inventory is current",
    funnel: "Lead creation cohort; current linked outcomes",
    applications:
      "Current inventory and creation cohort; stage age uses updated_at proxy",
    finance:
      "Commissions by confirmed_at; service fees by created_at; transactions by transaction_date/created_at",
    "data-quality":
      "Current snapshot; integrity and duplicate checks are independent of date filters",
    "lead-attribution":
      "Lead and application creation cohorts. Unknown attribution is counted separately.",
  };
  add("policy", "", "timeSemantics", semantics[report], "", "");
  add(
    "policy",
    "",
    "nullValue",
    "Blank numeric values mean unavailable/zero denominator; they are not measured zero",
    "",
    "",
  );
  add(
    "policy",
    "",
    "groups",
    "Ordered group numbers; free-text labels and identifiers excluded",
    "",
    "",
  );
  add(
    "policy",
    "",
    "currency",
    "Original currencies only; no cross-currency total",
    "",
    "",
  );
  for (const [section, fields] of Object.entries(definitions[report])) {
    const value = section === "root" ? result.data : result.data[section];
    if (value === null || typeof value !== "object")
      throw new ReportExportError(422, "REPORT_EXPORT_SCHEMA_INVALID");
    const groups = Array.isArray(value) ? value : [value];
    if (groups.length > 2000)
      throw new ReportExportError(422, "REPORT_EXPORT_GROUP_BUDGET");
    groups.forEach((entry: unknown, index: number) => {
      const group = entry as Record<string, unknown>;
      if (!group || typeof group !== "object" || Array.isArray(group))
        throw new ReportExportError(422, "REPORT_EXPORT_SCHEMA_INVALID");
      const currency =
        report === "finance"
          ? typeof group.currency === "string" &&
            /^[A-Z]{3}$/.test(group.currency)
            ? group.currency
            : "UNKNOWN"
          : "";
      const period =
        section === "trend" &&
        typeof group.bucket === "string" &&
        /^\d{4}-\d{2}-\d{2}(T[0-9:.Z+-]+)?$/.test(group.bucket)
          ? group.bucket
          : "";
      for (const field of fields) {
        if (field === "affectedRecords" && group[field] === undefined) continue;
        const n = group[field];
        if (n !== null && (typeof n !== "number" || !Number.isFinite(n)))
          throw new ReportExportError(422, "REPORT_EXPORT_SCHEMA_INVALID");
        add(
          section,
          Array.isArray(value) ? index + 1 : "",
          field,
          n,
          currency,
          period,
        );
      }
    });
  }
  const csv =
    "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  const bytes = Buffer.from(csv, "utf8");
  if (bytes.length > 512 * 1024)
    throw new ReportExportError(422, "REPORT_EXPORT_BYTE_BUDGET");
  return {
    bytes,
    rows: rows.length - 1,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
