import { db, websiteBlogPostsTable } from "@workspace/db";
import { and, eq, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { contentKey, contentReferenceSchema, readBlogEditorial, readLocalizedBlogEditorial, selectContentLinks, type ContentNode, type ContentReference } from "@workspace/api-zod";
import { publicCatalogPolicyCacheKey } from "./publicCatalogPolicy";
import { addPublicCatalogConditions, getPublicCatalogPolicy } from "./publicCatalogQueryPolicy";
import { parseDetailContent } from "./websiteDetailContentContract";
import { publicCatalogSlug, publicCatalogRouteKey } from "./publicCatalogRouteContract";
import { PROGRAM_SUPPORTED_LOCALES } from "./programTranslationContract";
import { readRegisteredContentLinkPaths } from './publicWebDiscoveryReadModel';
import { resolveBlogBodyLinks } from './blogAiDraft';

// The deployed CMS is single-site, like the existing public page/blog readers.
// No caller-supplied tenant/organization or private CRM tables are accepted here.
// Do not reuse this legacy adapter for the separate multi-tenant publication registry.
export function contentLinkLocale(value: unknown): string | null {
  return typeof value === "string" && (PROGRAM_SUPPORTED_LOCALES as readonly string[]).includes(value) ? value : null;
}
type RawDetail = { slug:string; template:string; snapshot:unknown; name:string|null; country:string|null; city:string|null; university_id:number|null; active:boolean; };

export async function readContentNetworkNodes(locale: string): Promise<ContentNode[]> {
  if (!contentLinkLocale(locale)) return [];
  // A published page does not grant visibility to a hidden catalogue record.
  // Apply the same database predicate to both the school and its programmes.
  const policy = await getPublicCatalogPolicy();
  const conditions: SQL[] = [];
  addPublicCatalogConditions(conditions, policy);
  // One bounded query over published CMS snapshots. Never read draft blocks or unpublished translations.
  const result = await db.execute(sql`
    WITH published AS (
      SELECT page.slug,page.template,
             jsonb_build_array(jsonb_build_object('blockType',v.blocks_snapshot->0->>'blockType','content',
               ((v.blocks_snapshot->0->'content') - 'sections' - 'templateSections') || jsonb_build_object('sections','[]'::jsonb))) AS blocks_snapshot,
             substring(page.slug from '-([0-9]+)-[a-z]+$')::integer AS entity_id,
             replace(page.template,'detail-content:','') AS kind
      FROM website_pages page
      JOIN LATERAL (SELECT blocks_snapshot FROM website_page_versions
        WHERE page_id=page.id AND published_at IS NOT NULL AND published_at<=now()
        ORDER BY version_number DESC LIMIT 1) v ON true
      WHERE page.template IN ('detail-content:destination','detail-content:city','detail-content:university','detail-content:program')
        AND page.slug ~ ${`^_detail-content-(destination|city|university|program)-[1-9][0-9]*-${locale}$`}
        AND page.status<>'archived' AND jsonb_typeof(v.blocks_snapshot)='array'
        AND jsonb_array_length(v.blocks_snapshot)=1
        AND jsonb_typeof(v.blocks_snapshot->0->'content'->'sections')='array'
        AND octet_length(v.blocks_snapshot::text)<=1048576
    )
    SELECT pub.slug,pub.template,pub.blocks_snapshot AS snapshot,
      COALESCE(country.name,city.name,uni.name,program.name) AS name,
      COALESCE(country.name,city_country.name,uni.country,program_uni.country) AS country,
      COALESCE(city.name,uni.city,program_uni.city) AS city,
      CASE WHEN pub.kind='university' THEN uni.id ELSE program.university_id END AS university_id,
      COALESCE(country.is_active,city.is_active,uni.is_active,program.is_active,false)
        AND COALESCE(city_country.is_active,program_uni.is_active,true) AS active
    FROM published pub
    LEFT JOIN countries country ON pub.kind='destination' AND country.id=pub.entity_id
    LEFT JOIN cities city ON pub.kind='city' AND city.id=pub.entity_id
    LEFT JOIN countries city_country ON city_country.id=city.country_id
    LEFT JOIN universities uni ON pub.kind='university' AND uni.id=pub.entity_id
    LEFT JOIN programs program ON pub.kind='program' AND program.id=pub.entity_id
    LEFT JOIN universities program_uni ON program_uni.id=program.university_id
    WHERE pub.kind IN ('destination','city')
       OR EXISTS (SELECT 1 FROM universities
                  WHERE universities.id=COALESCE(uni.id,program.university_id)
                    AND ${and(...conditions)})
    ORDER BY pub.slug LIMIT 2001`);
  // Fail visibly to the operator instead of silently omitting older pages at capacity.
  if (result.rows.length > 2000) throw new Error("CONTENT_NETWORK_DETAIL_CAPACITY");
  const nodes:ContentNode[] = [];
  for (const row of result.rows as unknown as RawDetail[]) {
    if (!row.active || !row.name || !Array.isArray(row.snapshot) || row.snapshot.length!==1 || row.snapshot[0]?.blockType!=="detail_content") continue;
    const detail=parseDetailContent(row.snapshot[0].content);
    const kind=row.template.replace('detail-content:','');
    if (!detail || detail.kind!==kind || detail.locale!==locale || row.slug!==`_detail-content-${kind}-${detail.entityId}-${locale}`) continue;
    const hero=detail.sections.find(section=>section.key==='hero');
    const title=hero?.title?.trim() || detail.displayTerms?.[row.name] || row.name;
    const segment=kind==='destination'?'countries':kind==='city'?'cities':kind==='university'?'universities':'programs';
    const path=`/${locale}/${segment}/${kind==='destination'?publicCatalogSlug(row.name):publicCatalogRouteKey(detail.entityId,row.name)}`;
    nodes.push({kind:kind as ContentReference['kind'],id:detail.entityId,title,canonicalPath:path,locale,country:row.country??undefined,city:row.city??undefined,universityId:row.university_id??undefined,
      keywords:detail.sections.map(section=>section.title).join(' ').slice(0,2000)});
  }
  const posts=await db.select({id:websiteBlogPostsTable.id,title:websiteBlogPostsTable.title,slug:websiteBlogPostsTable.slug,locale:websiteBlogPostsTable.locale,
    editorial:sql<unknown>`${websiteBlogPostsTable.content}->'seo'`,
    hasBody:sql<boolean>`length(trim(COALESCE(${websiteBlogPostsTable.content}->>'body','')))>0`,
    translatedTitle:sql<unknown>`${websiteBlogPostsTable.translationsJson}->${locale}->>'title'`,
    translatedEditorial:sql<unknown>`${websiteBlogPostsTable.translationsJson}->${locale}->'editorial'`,
    translatedBody:sql<boolean>`length(trim(COALESCE(${websiteBlogPostsTable.translationsJson}->${locale}->>'body','')))>0`,
  }).from(websiteBlogPostsTable).where(and(eq(websiteBlogPostsTable.status,'published'),isNotNull(websiteBlogPostsTable.publishedAt),lte(websiteBlogPostsTable.publishedAt,new Date()))).limit(2001);
  if(posts.length>2000) throw new Error("CONTENT_NETWORK_ARTICLE_CAPACITY");
  for(const post of posts){
    const source=post.locale===locale;
    const title=source?post.title:post.translatedTitle;
    if(typeof title!=='string'||!title.trim()||!(source?post.hasBody:post.translatedBody))continue;
    const raw=source?post.editorial:post.translatedEditorial;
    const editorial=source?readBlogEditorial(raw):readLocalizedBlogEditorial(post.editorial,raw);
    if((raw as Record<string,unknown>|null)?.robotsIndex===false)continue;
    nodes.push({kind:'article',id:post.id,title,canonicalPath:`/${locale}/guides/${post.slug}-${post.id}`,locale,
      keywords:[editorial.focusKeyword,editorial.relatedKeywords].filter(Boolean).join(' '),references:editorial.relatedEntities,excluded:editorial.excludedEntities,automatic:editorial.automaticLinks});
  }
  const registered=await readRegisteredContentLinkPaths(locale,nodes.map(node=>node.canonicalPath));
  // A rule may have changed while loading translations or reading the registry.
  if (publicCatalogPolicyCacheKey(policy) !== publicCatalogPolicyCacheKey(await getPublicCatalogPolicy())) return [];
  return registered?nodes.filter(node=>registered.has(node.canonicalPath)):nodes;
}

export async function readPublicContentLinks(input:{locale:string;path?:string;ref?:ContentReference}) {
  return (await readPublicContentNavigation(input)).links;
}
export async function readPublicContentNavigation(input:{locale:string;path?:string;ref?:ContentReference;body?:string;bindings?:NonNullable<import('@workspace/api-zod').BlogEditorial['linkBindings']>}) {
  const nodes=await readContentNetworkNodes(input.locale);
  const source=nodes.find(node=>input.ref?contentKey(node)===contentKey(input.ref):node.canonicalPath===input.path);
  return {links:source?selectContentLinks(source,nodes):[],body:input.body===undefined?undefined:resolveBlogBodyLinks(input.body,input.bindings??[],nodes,input.locale)};
}
export function approvedContentReferences(value:unknown,candidates:readonly ContentNode[]):ContentReference[]{
  if(!Array.isArray(value))return [];
  const allowed=new Set(candidates.map(contentKey));const seen=new Set<string>();
  return value.flatMap(raw=>{const parsed=contentReferenceSchema.safeParse(raw);if(!parsed.success)return [];const key=contentKey(parsed.data);if(!allowed.has(key)||seen.has(key))return [];seen.add(key);return [parsed.data];}).slice(0,8);
}
