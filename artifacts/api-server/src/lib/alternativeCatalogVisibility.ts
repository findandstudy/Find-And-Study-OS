import { db, settingsTable, catalogOptionsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { addPublicCatalogConditions } from "./publicCatalogQueryPolicy";
import { normaliseCountryRules, normaliseStringList, type PublicCatalogPolicy } from "./publicCatalogPolicy";
import { ApplicationEligibilityError } from "./applicationEligibilityErrors";

/** The student Course Finder uses public visibility. Offer commands read the
 * same definitions fresh under transaction locks instead of the read cache.
 * No settings secrets or unbounded option metadata are projected.
 */
export async function currentAlternativeStudentVisibility(tx: Pick<typeof db,"select">) {
  const invalid=():never=>{throw new ApplicationEligibilityError("ELIGIBILITY_CATALOG_REVIEW_REQUIRED");};
  const list=(value:unknown,max:number)=>{
    if(value===undefined)return [];
    if(!Array.isArray(value)||value.length>max||value.some(item=>typeof item!=="string"||item.trim().length>160))return invalid();
    return normaliseStringList(value);
  };
  const bounded = (column: import("drizzle-orm/pg-core").AnyPgColumn) => sql<unknown>`CASE WHEN octet_length(${column}::text)<=65536 THEN ${column} ELSE NULL END`;
  const rows=await tx.select({ countries:bounded(settingsTable.publicCatalogAllowedCountries),types:bounded(settingsTable.publicCatalogAllowedUniversityTypes),rules:bounded(settingsTable.publicCatalogCountryRules) }).from(settingsTable).limit(2).for("share");
  if(rows.length>1 || rows.some(row=>row.countries===null||row.types===null||row.rules===null))throw new ApplicationEligibilityError("ELIGIBILITY_CATALOG_REVIEW_REQUIRED");
  const options=await tx.select({value:sql<string>`left(${catalogOptionsTable.value},161)`,
    valid:sql<boolean>`${catalogOptionsTable.metadata} IS NULL OR octet_length(${catalogOptionsTable.metadata}::text)<=8192`,
    metadata:sql<Record<string,unknown>|null>`CASE WHEN octet_length(${catalogOptionsTable.metadata}::text)<=8192 THEN ${catalogOptionsTable.metadata} ELSE NULL END`})
    .from(catalogOptionsTable).where(and(eq(catalogOptionsTable.category,"university_type"),eq(catalogOptionsTable.isActive,true))).limit(501).for("share");
  if(options.length>500||options.some(option=>!option.valid||option.value.length>160))throw new ApplicationEligibilityError("ELIGIBILITY_CATALOG_REVIEW_REQUIRED");
  const row=rows[0];
  const types=list(row?.types,50), countries=list(row?.countries,500);
  if(row && (!row.rules||typeof row.rules!=="object"||Array.isArray(row.rules)||Object.keys(row.rules).length>500))return invalid();
  for(const [country,values] of Object.entries((row?.rules??{}) as Record<string,unknown>)){
    if(!country.trim()||country.length>160)return invalid();list(values,50);
  }
  const policy:PublicCatalogPolicy={allowedCountries:countries,allowedUniversityTypes:types.length?types:["Private"],countryRules:normaliseCountryRules(row?.rules),
    universityTypeAliases:Object.fromEntries(options.map(option=>[option.value,list(option.metadata?.aliases,50)]))};
  // Bound SQL expansion as well as input bytes. Country rules can otherwise
  // multiply many valid-looking type aliases into an excessive predicate.
  const groups=[policy.allowedUniversityTypes,...Object.values(policy.countryRules)];
  const terms=groups.reduce((total,group)=>total+group.reduce((count,value)=>count+1+(policy.universityTypeAliases?.[value]?.length??0)+8,0),0);
  if(terms>2000)return invalid();
  const conditions:import("drizzle-orm").SQL[]=[];addPublicCatalogConditions(conditions,policy);
  return and(...conditions)!;
}
