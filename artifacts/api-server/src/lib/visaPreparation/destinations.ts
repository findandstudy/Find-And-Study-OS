import type { PoolClient } from "pg";
import type { VisaCatalogDestination } from "@workspace/api-zod";
import { countryMatches } from "../websiteCatalogFilters";

/** Catalog flags are availability, not visa readiness. Unknown calendar dates
 * remain unknown. Reuse canonical catalog country aliases, never fuzzy-match.
 * This read runs inside the guarded visa transaction; no catalog writes. */
export async function readVisaCatalogDestinations(
  client: PoolClient,
): Promise<VisaCatalogDestination[]> {
  const countries = (
    await client.query<{ name: string; code: string }>(
      "SELECT name, code FROM countries WHERE is_active = true ORDER BY name, code",
    )
  ).rows;
  const institutions = (
    await client.query<{ country: string; programs: number }>(`
    SELECT u.id, u.country, count(p.id)::integer AS programs
    FROM universities u JOIN programs p ON p.university_id = u.id
    WHERE u.is_active = true AND lower(trim(u.status)) = 'open'
      AND p.is_active = true AND (p.quota IS NULL OR p.quota > 0)
    GROUP BY u.id, u.country
  `)
  ).rows;
  return countries
    .filter((row) => /^[A-Z]{2}$/.test(row.code.trim().toUpperCase()))
    .flatMap((row) => {
      const matching = institutions.filter((institution) =>
        countryMatches(institution.country, row),
      );
      return matching.length
        ? [
            {
              country: row.code.trim().toUpperCase(),
              name: row.name,
              institutions: matching.length,
              programs: matching.reduce((n, item) => n + item.programs, 0),
            },
          ]
        : [];
    });
}
