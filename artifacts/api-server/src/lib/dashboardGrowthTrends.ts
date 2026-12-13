import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";

const TIME_ZONE = "Europe/Istanbul";

export const dashboardGrowthQuerySchema = z.object({
  season: z.string().regex(/^[1-9]\d{3}$/),
  range: z.enum(["daily", "weekly", "monthly", "yearly"]).default("monthly"),
  date: z.string().date().optional(),
  staffId: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number)
    .pipe(z.number().int().max(2_147_483_647)).optional(),
}).refine(({ date, season }) => !date || date.slice(0, 4) === season, {
  path: ["date"],
  message: "The date must be in the selected year",
});

type GrowthFilters = z.infer<typeof dashboardGrowthQuerySchema>;

export type DashboardGrowthRow = {
  date: string;
  from: string;
  through: string;
  start: string;
  leads: string;
  applications: string;
};

export function dashboardGrowthQuery({ season, range, date, staffId }: GrowthFilters, scopedStaffId?: number) {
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
  const assignmentFilter = (assignment: SQL) => {
    if (scopedStaffId !== undefined) return sql`AND (${assignment} = ${scopedStaffId} OR ${assignment} IS NULL)`;
    if (staffId !== undefined) return sql`AND ${assignment} = ${staffId}`;
    return sql``;
  };
  const applicationAssignment = scopedStaffId === undefined
    ? sql`COALESCE(a.assigned_to_id, s.assigned_to_id)`
    : sql`a.assigned_to_id`;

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
      SELECT focus, GREATEST(year_start, ${rangeStart}) AS start_at, LEAST(year_end, ${rangeEnd}) AS end_at
      FROM selected_day
    ), lead_counts AS (
      SELECT date_trunc(${unit}, l.created_at AT TIME ZONE ${TIME_ZONE}) AS bucket_start, count(*) AS count
      FROM leads l CROSS JOIN bounds b
      WHERE l.deleted_at IS NULL
        AND l.created_at >= b.start_at AT TIME ZONE ${TIME_ZONE}
        AND l.created_at < b.end_at AT TIME ZONE ${TIME_ZONE}
        ${assignmentFilter(sql`l.assigned_to_id`)}
      GROUP BY 1
    ), application_counts AS (
      SELECT date_trunc(${unit}, a.created_at AT TIME ZONE ${TIME_ZONE}) AS bucket_start, count(*) AS count
      FROM applications a
      LEFT JOIN students s ON s.id = a.student_id
      CROSS JOIN bounds b
      WHERE a.deleted_at IS NULL
        AND a.created_at >= b.start_at AT TIME ZONE ${TIME_ZONE}
        AND a.created_at < b.end_at AT TIME ZONE ${TIME_ZONE}
        ${assignmentFilter(applicationAssignment)}
      GROUP BY 1
    )
    SELECT to_char(b.focus, 'YYYY-MM-DD') AS date,
           to_char(b.start_at, 'YYYY-MM-DD') AS "from",
           to_char(b.end_at - interval '1 day', 'YYYY-MM-DD') AS through,
           to_char(bucket.start, 'YYYY-MM-DD"T"HH24:MI:SS') AS start,
           COALESCE(l.count, 0)::text AS leads,
           COALESCE(a.count, 0)::text AS applications
    FROM bounds b
    CROSS JOIN LATERAL generate_series(b.start_at, b.end_at - ${step}::interval, ${step}::interval) AS bucket(start)
    LEFT JOIN lead_counts l ON l.bucket_start = bucket.start
    LEFT JOIN application_counts a ON a.bucket_start = bucket.start
    ORDER BY bucket.start
  `;
}
