import test, { after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { pool } from "@workspace/db";
import { matchPublicCatalogRenderPath } from "../src/lib/publicCatalogRenderContract";
import {
  getPublicCatalogRenderModel,
  invalidatePublicCatalogRenderCache,
} from "../src/lib/publicCatalogRenderReadModel";
import { publicCatalogRouteKey } from "../src/lib/publicCatalogRouteContract";

const { Client } = pg;
const ADMIN_URL = process.env.PG_PUBLIC_CATALOG_RENDER_ADMIN_URL
  ?? "postgresql://postgres@127.0.0.1:5433/fasos_apply_local";
const target = new URL(ADMIN_URL);
const databaseName = target.pathname.slice(1);
const expectedServerPort = Number(process.env.PG_PUBLIC_WEB_SERVER_PORT ?? "5433");
if (!Number.isSafeInteger(expectedServerPort) || expectedServerPort < 1 || expectedServerPort > 65_535) {
  throw new Error("Public catalogue render test requires a valid expected server port");
}
if (
  target.protocol !== "postgresql:"
  || target.hostname !== "127.0.0.1"
  || target.port !== "5433"
  || !/^(?:fasos_apply_local|fas_dev_[a-z0-9_]+)$/.test(databaseName)
  || target.username !== "postgres"
  || target.password !== ""
  || target.search !== ""
  || target.hash !== ""
) {
  throw new Error("Public catalogue render test requires the disposable local PostgreSQL 16 database");
}

after(async () => {
  await pool.end();
});

test("render read model serves bounded data and coalesces the same cold key", async () => {
  const client = new Client({
    connectionString: ADMIN_URL,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    application_name: "fasos-public-catalog-render-test",
  });
  await client.connect();
  let universityId: number | null = null;
  let programId: number | null = null;
  let destinationId: number | null = null;
  let countryId: number | null = null;
  let cityId: number | null = null;
  let articleId: number | null = null;
  let pageId: number | null = null;
  try {
    const identity = await client.query(
      "SELECT current_database() AS database_name, current_user AS user_name, inet_server_port() AS server_port",
    );
    assert.deepEqual(identity.rows[0], {
      database_name: databaseName,
      user_name: "postgres",
      server_port: expectedServerPort,
    });
    const university = await client.query<{ id: number }>(
      `INSERT INTO universities (name, country, city, university_type, is_active)
       VALUES ('Render Pilot University', 'Turkey', 'Istanbul', 'Private', true)
       RETURNING id`,
    );
    universityId = university.rows[0].id;
    const program = await client.query<{ id: number }>(
      `INSERT INTO programs (
         university_id, name, description, degree, field, language,
         duration, tuition_fee, currency, is_active
       ) VALUES ($1, 'Render Pilot Computer Science', 'A bounded synthetic pilot record.',
         'MSc', 'Computer Science', 'English', '2 years', 12000, 'USD', true)
       RETURNING id`,
      [universityId],
    );
    programId = program.rows[0].id;
    const destinationSlug = `render-pilot-destination-${process.pid}`;
    const destination = await client.query<{ id: number }>(
      `INSERT INTO destinations (name,slug,country,short_description,popular_cities,is_active)
       VALUES ('Render Pilot Destination',$1,'Turkey','A bounded synthetic destination.','Istanbul, Ankara',true)
       RETURNING id`,
      [destinationSlug],
    );
    destinationId = destination.rows[0].id;
    const country = await client.query<{ id: number }>(
      `INSERT INTO countries (name,code,is_active)
       VALUES ('Render Pilot Country','RP',true) RETURNING id`,
    );
    countryId = country.rows[0].id;
    const city = await client.query<{ id: number }>(
      `INSERT INTO cities (name,country_id,is_active)
       VALUES ('Render Pilot City',$1,true) RETURNING id`,
      [countryId],
    );
    cityId = city.rows[0].id;
    const article = await client.query<{ id: number }>(
      `INSERT INTO website_blog_posts
         (title,slug,excerpt,content,status,locale,published_at)
       VALUES ('Render Pilot Guide','render-pilot-guide','Verified guide summary',
         '{"body":"<p>Verified guide body</p>","readTime":3}'::jsonb,
         'published','en',now()) RETURNING id`,
    );
    articleId = article.rows[0].id;
    const pageSlug = `render-pilot-page-${process.pid}`;
    const page = await client.query<{ id: number }>(
      `INSERT INTO website_pages
         (title,slug,status,locale,published_at,meta_title,meta_description,translations_json)
       VALUES ('Published Snapshot Page',$1,'published','en',now(),'Snapshot SEO','Published snapshot description',
         jsonb_build_object('tr',jsonb_build_object(
           'fields',jsonb_build_object('title','Yayınlanmış Sayfa','metaTitle','Yayın SEO','metaDescription','Yayın özeti'),
           'blocks',jsonb_build_array(jsonb_build_object(
             'blockType','rich_text','content',jsonb_build_object('content','<p>Türkçe yayın gövdesi</p>'),
             'settings','{}'::jsonb,'sortOrder',0,'isVisible',true
           ))
         ))) RETURNING id`,
      [pageSlug],
    );
    pageId = page.rows[0].id;
    await client.query(
      `INSERT INTO website_page_versions
         (page_id,version_number,blocks_snapshot,meta_snapshot,published_at)
       VALUES ($1,1,$2::jsonb,$3::jsonb,now())`,
      [
        pageId,
        JSON.stringify([{ blockType: "rich_text", content: { content: "<p>Immutable published body</p>" }, settings: {}, sortOrder: 0, isVisible: true }]),
        JSON.stringify({
          title: "Published Snapshot Page",
          metaTitle: "Snapshot SEO",
          metaDescription: "Published snapshot description",
          translationsJson: {
            tr: {
              fields: { title: "Yayınlanmış Sayfa", metaTitle: "Yayın SEO", metaDescription: "Yayın özeti" },
              blocks: [{ blockType: "rich_text", content: { content: "<p>Türkçe yayın gövdesi</p>" }, settings: {}, sortOrder: 0, isVisible: true }],
            },
          },
        }),
      ],
    );
    await client.query("UPDATE website_pages SET title='Unpublished draft title' WHERE id=$1", [pageId]);

    const route = matchPublicCatalogRenderPath(
      `/en/programs/${publicCatalogRouteKey(programId, "Render Pilot Computer Science")}`,
    );
    assert.ok(route && route.kind === "program_detail");
    invalidatePublicCatalogRenderCache();
    const [first, second] = await Promise.all([
      getPublicCatalogRenderModel(route),
      getPublicCatalogRenderModel(route),
    ]);
    assert.deepEqual(new Set([first.cacheStatus, second.cacheStatus]), new Set(["MISS", "COALESCED"]));
    assert.equal(first.value.kind, "program_detail");
    assert.equal(first.value.kind === "program_detail" ? first.value.program.id : null, programId);
    assert.equal(first.value.indexable, false);
    const hit = await getPublicCatalogRenderModel(route);
    assert.equal(hit.cacheStatus, "MISS", "time-bound program facts never replay a stale model");
    assert.equal(invalidatePublicCatalogRenderCache({ detailTemplate: "city" }), 0);
    assert.equal((await getPublicCatalogRenderModel(route)).cacheStatus, "MISS");
    assert.equal(invalidatePublicCatalogRenderCache({ detailTemplate: "program" }), 0);
    assert.equal((await getPublicCatalogRenderModel(route)).cacheStatus, "MISS");

    const listRoute = matchPublicCatalogRenderPath("/en/programs");
    assert.ok(listRoute && listRoute.kind === "program_list");
    const list = await getPublicCatalogRenderModel(listRoute);
    assert.equal(list.value.kind, "program_list");
    assert.ok(list.value.kind === "program_list" && list.value.programs.length <= 12);
    assert.ok(list.value.kind === "program_list" && list.value.total >= 1);

    const universityRoute = matchPublicCatalogRenderPath(
      `/en/universities/${publicCatalogRouteKey(universityId, "Render Pilot University")}`,
    );
    assert.ok(universityRoute && universityRoute.kind === "university_detail");
    const universityDetail = await getPublicCatalogRenderModel(universityRoute);
    assert.equal(universityDetail.value.kind, "university_detail");
    assert.equal(
      universityDetail.value.kind === "university_detail"
        ? universityDetail.value.university.id
        : null,
      universityId,
    );
    assert.equal(
      universityDetail.value.kind === "university_detail"
        ? universityDetail.value.university.programs.length
        : 0,
      1,
    );
    assert.equal(universityDetail.value.indexable, false);

    const destinationRoute = matchPublicCatalogRenderPath(`/en/destinations/${destinationSlug}`);
    assert.ok(destinationRoute && destinationRoute.kind === "destination_detail");
    const destinationDetail = await getPublicCatalogRenderModel(destinationRoute);
    assert.equal(destinationDetail.value.kind, "destination_detail");
    assert.equal(
      destinationDetail.value.kind === "destination_detail"
        ? destinationDetail.value.destination.id
        : null,
      destinationId,
    );
    assert.equal(
      destinationDetail.value.kind === "destination_detail"
        ? destinationDetail.value.canonicalPath
        : null,
      `/en/destinations/${destinationSlug}`,
    );
    assert.equal(destinationDetail.value.indexable, false);

    const cityRoute = matchPublicCatalogRenderPath(
      `/en/cities/${publicCatalogRouteKey(cityId, "Render Pilot City")}`,
    );
    assert.ok(cityRoute && cityRoute.kind === "city_detail");
    const sourceCity = await getPublicCatalogRenderModel(cityRoute);
    assert.equal(sourceCity.value.kind, "city_detail", "active source-only cities are reachable without inventing a publication");
    assert.equal(sourceCity.value.indexable, false);
    assert.deepEqual(sourceCity.value.alternatePaths, {}, "source-only cities do not claim published language alternatives");
    assert.equal(sourceCity.value.kind === "city_detail" ? sourceCity.value.city.id : null, cityId);
    await client.query("UPDATE universities SET country='Render Pilot Country',city='Render Pilot City',website='javascript:alert(1)',logo_url='fixture-logo' WHERE id=$1", [universityId]);
    await client.query("UPDATE programs SET requirements='IELTS: 6.5 | Intake years: 2027 | Edvoy ref: 123' WHERE id=$1", [programId]);
    try {
      const refreshedCity = await getPublicCatalogRenderModel(cityRoute);
      assert.equal(refreshedCity.cacheStatus, "MISS", "city cards cannot replay stale admission/price facts");
      assert.equal(refreshedCity.value.kind, "city_detail");
      if (refreshedCity.value.kind !== "city_detail") throw new Error("Expected city model");
      const brief = refreshedCity.value.city.programs.find(program => program.id === programId);
      assert.ok(brief);
      assert.equal(brief.universityId, universityId);
      assert.equal(brief.universityIsActive, true);
      assert.equal(brief.isActive, true);
      assert.equal(brief.language, "English");
      assert.equal(brief.duration, "2 years");
      assert.equal(brief.requirements, "IELTS: 6.5");
      assert.equal(brief.universityWebsite, null);
      assert.equal(brief.universityLogoUrl, `/api/universities/${universityId}/logo`);
      assert.deepEqual(brief.tuition, { amount: 12000, currency: "USD", source: "legacy", verified: false, frequency: null, isFrom: false });
      for (const privateField of ["commissionRate", "serviceFeeAmount", "intakes", "tuitionFee", "discountedFee", "universityContactEmail"]) assert.equal(Object.hasOwn(brief, privateField), false);
      await client.query("UPDATE universities SET is_active=false WHERE id=$1", [universityId]);
      const closedCity = await getPublicCatalogRenderModel(cityRoute);
      assert.equal(closedCity.value.kind === "city_detail" ? closedCity.value.city.programs.length : -1, 0);
    } finally {
      await client.query("UPDATE universities SET country='Turkey',city='Istanbul',website=NULL,logo_url=NULL,is_active=true WHERE id=$1", [universityId]);
    }

    const articleRoute = matchPublicCatalogRenderPath(
      `/en/guides/${publicCatalogRouteKey(articleId, "Render Pilot Guide")}`,
    );
    assert.ok(articleRoute && articleRoute.kind === "article_detail");
    const articleDetail = await getPublicCatalogRenderModel(articleRoute);
    assert.equal(articleDetail.value.kind, "article_detail");
    assert.equal(
      articleDetail.value.kind === "article_detail" ? articleDetail.value.article.id : null,
      articleId,
    );
    assert.equal(
      articleDetail.value.kind === "article_detail" ? articleDetail.value.article.readTime : null,
      1,
      "reading time comes from the visible short body, not the stale stored readTime=3",
    );
    assert.equal(articleDetail.value.indexable, false);

    const pageRoute = matchPublicCatalogRenderPath(`/en/${pageSlug}`);
    assert.ok(pageRoute && pageRoute.kind === "page_detail");
    const pageDetail = await getPublicCatalogRenderModel(pageRoute);
    assert.equal(pageDetail.value.kind, "page_detail");
    assert.equal(pageDetail.value.kind === "page_detail" ? pageDetail.value.page.title : null, "Published Snapshot Page");
    assert.equal(pageDetail.value.kind === "page_detail" ? pageDetail.value.page.versionNumber : null, 1);
    assert.equal(pageDetail.value.kind === "page_detail" ? pageDetail.value.page.blocks[0]?.blockType : null, "rich_text");
    assert.equal(pageDetail.value.indexable, false);

    const translatedPageRoute = matchPublicCatalogRenderPath(`/tr/${pageSlug}`);
    assert.ok(translatedPageRoute && translatedPageRoute.kind === "page_detail");
    const translatedPage = await getPublicCatalogRenderModel(translatedPageRoute);
    assert.equal(translatedPage.value.kind === "page_detail" ? translatedPage.value.page.title : null, "Yayınlanmış Sayfa");
    assert.equal(translatedPage.value.kind === "page_detail" ? translatedPage.value.page.blocks.length : 0, 1);

    // Neither an invalid-only page (zero queries) nor a mixed page may pass
    // stored CMS items off as current catalogue records.
    const forgedItem = { id: -1, title: "Untrusted stored catalogue item", canonicalPath: "/en/forged" };
    const invalidBlocks = ["unknown-source", undefined].map((source, sortOrder) => ({
      blockType: "catalog_grid", content: { source, items: [forgedItem] },
      settings: {}, sortOrder, isVisible: true,
    }));
    for (const withValidSource of [false, true]) {
      const blocks = withValidSource ? [...invalidBlocks, {
        blockType: "catalog_grid",
        content: { source: "cities", country: "Render Pilot Country", items: [forgedItem] },
        settings: {}, sortOrder: 2, isVisible: true,
      }] : invalidBlocks;
      await client.query(
        "UPDATE website_page_versions SET blocks_snapshot=$2::jsonb WHERE page_id=$1 AND version_number=1",
        [pageId, JSON.stringify(blocks)],
      );
      invalidatePublicCatalogRenderCache({ entityType: "page", entityId: pageId });
      const hydratedPage = await getPublicCatalogRenderModel(pageRoute);
      assert.equal(hydratedPage.value.kind, "page_detail");
      if (hydratedPage.value.kind !== "page_detail") throw new Error("Expected published page");
      assert.deepEqual(hydratedPage.value.page.blocks[0].content.items, []);
      assert.deepEqual(hydratedPage.value.page.blocks[1].content.items, []);
      assert.ok(!JSON.stringify(hydratedPage.value).includes(forgedItem.title));
      if (withValidSource) {
        assert.deepEqual(hydratedPage.value.page.blocks[2].content.items, [{
          id: cityId, title: "Render Pilot City", description: "Render Pilot Country",
          canonicalPath: `/en/cities/${publicCatalogRouteKey(cityId, "Render Pilot City")}`,
        }]);
      }
    }
  } finally {
    invalidatePublicCatalogRenderCache();
    if (pageId !== null) {
      await client.query("DELETE FROM website_pages WHERE id = $1", [pageId]);
    }
    if (articleId !== null) {
      await client.query("DELETE FROM website_blog_posts WHERE id = $1", [articleId]);
    }
    if (destinationId !== null) {
      await client.query("DELETE FROM destinations WHERE id = $1", [destinationId]);
    }
    if (cityId !== null) {
      await client.query("DELETE FROM cities WHERE id = $1", [cityId]);
    }
    if (countryId !== null) {
      await client.query("DELETE FROM countries WHERE id = $1", [countryId]);
    }
    if (programId !== null) {
      await client.query("DELETE FROM programs WHERE id = $1", [programId]);
    }
    if (universityId !== null) {
      await client.query("DELETE FROM universities WHERE id = $1", [universityId]);
    }
    await client.end();
  }
});
