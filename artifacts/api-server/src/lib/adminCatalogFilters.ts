import { citiesTable, countriesTable, programsTable, universitiesTable } from "@workspace/db";
import { and, eq, gte, ilike, isNotNull, lte, not, sql, type SQL } from "drizzle-orm";

type Query = Record<string, unknown>;
type CatalogList = "countries" | "cities" | "universities" | "programs";

function textValue(value: unknown, max = 120) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function presence(value: unknown, condition: SQL): SQL[] {
  if (value === "present") return [condition];
  if (value === "missing") return [not(condition)];
  return [];
}

function nonBlank(column: typeof countriesTable.dialCode | typeof universitiesTable.website | typeof universitiesTable.logoUrl) {
  return sql`coalesce(length(trim(${column})), 0) > 0`;
}

function universityPeer(activeOnly: boolean) {
  return sql`exists (
    select 1 from ${universitiesTable} as peer
    where peer.id <> ${universitiesTable.id}
      and lower(trim(peer.country)) = lower(trim(${universitiesTable.country}))
      and lower(regexp_replace(trim(peer.name), '[[:space:]]+', ' ', 'g')) =
          lower(regexp_replace(trim(${universitiesTable.name}), '[[:space:]]+', ' ', 'g'))
      and lower(coalesce(trim(peer.city), '')) = lower(coalesce(trim(${universitiesTable.city}), ''))
      ${activeOnly ? sql`and peer.is_active` : sql``}
  )`;
}

function amount(value: unknown) {
  const text = textValue(value, 24);
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(text)) return undefined;
  return Number(text);
}

export function adminCatalogConditions(list: CatalogList, query: Query): SQL[] {
  const filters: SQL[] = [];
  if (list === "countries") {
    filters.push(...presence(query.dialCodeState, nonBlank(countriesTable.dialCode)));
    if (query.hero === "visible" || query.hero === "hidden") {
      filters.push(eq(countriesTable.showInHomeHero, query.hero === "visible"));
    }
  }
  if (list === "cities") {
    filters.push(...presence(query.coordinates, and(isNotNull(citiesTable.latitude), isNotNull(citiesTable.longitude))!));
    const language = textValue(query.teachingLanguage);
    if (language) filters.push(sql`exists (
      select 1 from jsonb_array_elements_text(
        case when jsonb_typeof(${citiesTable.teachingLanguages}) = 'array' then ${citiesTable.teachingLanguages} else '[]'::jsonb end
      ) as lang(value) where lower(trim(lang.value)) = lower(${language})
    )`);
  }
  if (list === "universities") {
    filters.push(...presence(query.logo, nonBlank(universitiesTable.logoUrl)));
    filters.push(...presence(query.website, nonBlank(universitiesTable.website)));
    if (query.activity === "active" || query.activity === "inactive") {
      filters.push(eq(universitiesTable.isActive, query.activity === "active"));
    }
    if (query.duplicates === "review") filters.push(universityPeer(false));
    if (query.duplicates === "primary") filters.push(sql`(${universitiesTable.isActive} or not ${universityPeer(true)})`);
  }
  if (list === "programs") {
    const country = textValue(query.country);
    if (country) filters.push(ilike(universitiesTable.country, country.replace(/[\\%_]/g, "\\$&")));
    const intake = textValue(query.intake);
    if (intake) filters.push(sql`exists (
      select 1 from regexp_split_to_table(coalesce(${programsTable.intakes}, ''), ',') as term(value)
      where lower(trim(term.value)) = lower(${intake})
    )`);
    const currency = textValue(query.currency, 8).toUpperCase();
    if (/^[A-Z]{3}$/.test(currency)) {
      filters.push(sql`upper(${programsTable.currency}) = ${currency}`);
      const minimum = amount(query.tuitionMin);
      const maximum = amount(query.tuitionMax);
      if (minimum !== undefined) filters.push(gte(programsTable.tuitionFee, minimum));
      if (maximum !== undefined) filters.push(lte(programsTable.tuitionFee, maximum));
    }
  }
  return filters;
}
