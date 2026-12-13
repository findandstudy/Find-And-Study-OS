import { applicationsTable, leadsTable, studentsTable } from "@workspace/db";
import { and, eq, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { z } from "zod";
import { applicationAssignedTo } from "./recordReadScope";

import { BUSINESS_TIME_ZONE as TIME_ZONE } from "@workspace/i18n";

export const dashboardGrowthQuerySchema = z.object({
  season: z.string().regex(/^[1-9]\d{3}$/),
  range: z.enum(["daily", "weekly", "monthly", "yearly"]).default("monthly"),
  date: z.string().regex(/^[1-9]\d{3}-\d{2}-\d{2}$/).date().optional(),
  staffId: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number)
    .pipe(z.number().int().max(2_147_483_647)).optional(),
});

type GrowthFilters = z.infer<typeof dashboardGrowthQuerySchema>;

export type DashboardGrowthRow = {
  date: string;
  from: string;
  through: string;
  start: string;
  leads: string;
  students: string;
  applications: string;
};

type GrowthScope = { leads?: SQL; students?: SQL; applications?: SQL };

export function dashboardGrowthQuery(
  { season, range, date, staffId }: GrowthFilters,
  scope: GrowthScope,
  includeStudents = false,
) {
  const unit = { daily: "hour", weekly: "day", monthly: "day", yearly: "month" }[range];
  const step = `1 ${unit}`;
  const rangeStart = {
    daily: sql`focus`,
    weekly: sql`focus - interval '6 days'`,
    monthly: sql`date_trunc('month', focus)`,
    yearly: sql`year_start`,
  }[range];
  const rangeEnd = {
    daily: sql`focus + interval '1 day'`,
    weekly: sql`focus + interval '1 day'`,
    monthly: sql`date_trunc('month', focus) + interval '1 month'`,
    yearly: sql`year_end`,
  }[range];
  const selectCounts = (source: SQL, createdAt: AnyColumn, condition: SQL | undefined) => {
    const window = range === "yearly" ? undefined : sql`
      ${createdAt} >= b.start_at AT TIME ZONE ${TIME_ZONE}
      AND ${createdAt} < b.end_at AT TIME ZONE ${TIME_ZONE}
    `;
    return sql`
      SELECT date_trunc(${unit}, ${createdAt} AT TIME ZONE ${TIME_ZONE}) AS bucket_start, count(*) AS count
      FROM ${source} CROSS JOIN bounds b
      WHERE ${and(condition, window)}
      GROUP BY 1
    `;
  };
  const leadCounts = selectCounts(sql`${leadsTable}`, leadsTable.createdAt, and(
    isNull(leadsTable.deletedAt), eq(leadsTable.season, season), scope.leads,
    staffId === undefined ? undefined : eq(leadsTable.assignedToId, staffId),
  ));
  const applicationCounts = selectCounts(
    staffId === undefined ? sql`${applicationsTable}` : sql`
      ${applicationsTable} LEFT JOIN ${studentsTable} ON ${studentsTable.id} = ${applicationsTable.studentId}
    `,
    applicationsTable.createdAt,
    and(
      isNull(applicationsTable.deletedAt), eq(applicationsTable.season, season), scope.applications,
      staffId === undefined ? undefined : applicationAssignedTo(staffId),
    ),
  );
  const studentCounts = includeStudents ? sql`, student_counts AS (${selectCounts(
    sql`${studentsTable}`, studentsTable.createdAt,
    and(isNull(studentsTable.deletedAt), eq(studentsTable.season, season), scope.students),
  )})` : sql``;
  const extraMonths = range === "yearly" ? sql`
    UNION SELECT bucket_start FROM lead_counts
    UNION SELECT bucket_start FROM application_counts
    ${includeStudents ? sql`UNION SELECT bucket_start FROM student_counts` : sql``}
  ` : sql``;

  return sql`
    WITH year_limits AS (
      SELECT make_date(${Number(season)}, 1, 1) AS year_start,
             make_date(${Number(season)} + 1, 1, 1) AS year_end
    ), selected_day AS (
      SELECT year_start, year_end,
             COALESCE(${date ?? null}::date, LEAST(year_end - 1,
               GREATEST(year_start, (now() AT TIME ZONE ${TIME_ZONE})::date)))::timestamp AS focus
      FROM year_limits
    ), bounds AS (
      SELECT focus, ${rangeStart} AS start_at, ${rangeEnd} AS end_at
      FROM selected_day
    ), lead_counts AS (${leadCounts}), application_counts AS (${applicationCounts})${studentCounts}, buckets AS (
      SELECT generate_series(start_at, end_at - ${step}::interval, ${step}::interval) AS start FROM bounds
      ${extraMonths}
    )
    SELECT to_char(b.focus, 'YYYY-MM-DD') AS date,
           to_char(${range === "yearly" ? sql`min(bucket.start) OVER ()` : sql`b.start_at`}, 'YYYY-MM-DD') AS "from",
           to_char(${range === "yearly" ? sql`max(bucket.start) OVER () + interval '1 month'` : sql`b.end_at`} - interval '1 day', 'YYYY-MM-DD') AS through,
           to_char(bucket.start, 'YYYY-MM-DD"T"HH24:MI:SS') AS start,
           COALESCE(l.count, 0)::text AS leads,
           ${includeStudents ? sql`COALESCE(s.count, 0)::text` : sql`'0'`} AS students,
           COALESCE(a.count, 0)::text AS applications
    FROM bounds b CROSS JOIN buckets bucket
    LEFT JOIN lead_counts l ON l.bucket_start = bucket.start
    LEFT JOIN application_counts a ON a.bucket_start = bucket.start
    ${includeStudents ? sql`LEFT JOIN student_counts s ON s.bucket_start = bucket.start` : sql``}
    ORDER BY bucket.start
  `;
}
