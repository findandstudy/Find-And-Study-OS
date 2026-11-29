import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
const raw=process.env.FAS_BLOG_FIXTURE_DATABASE_URL;
if(process.env.ALLOW_BLOG_DISPOSABLE_FIXTURE!=='true'||!raw)throw Error('Disposable fixture opt-in required');
const u=new URL(raw);
assert.equal(u.hostname,'127.0.0.1');assert.equal(u.pathname,'/fasos_apply_local');assert.equal(u.port,'5433');
const client=new pg.Client({connectionString:raw});await client.connect();
try {
  const existing=await client.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'");
  assert.equal(existing.rows[0].n,0,'Fixture must start empty');
  await client.query(`CREATE TABLE website_blog_categories(id serial PRIMARY KEY,name text NOT NULL,slug text UNIQUE NOT NULL,description text,sort_order integer NOT NULL DEFAULT 0,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());CREATE TABLE website_blog_posts(id serial PRIMARY KEY,category_id integer);`);
  await client.query(await fs.readFile(new URL('./drizzle/0150_blog_category_hierarchy.sql',import.meta.url),'utf8'));
  await client.query("INSERT INTO website_blog_categories(name,slug) VALUES('TEST Parent','test-parent'),('TEST Sibling','test-sibling')");
  await client.query("INSERT INTO website_blog_categories(name,slug,parent_id) VALUES('TEST Child','test-child',1)");
  for(const [sql,code] of [["UPDATE website_blog_categories SET parent_id=1 WHERE id=1",'23514'],["UPDATE website_blog_categories SET parent_id=3 WHERE id=1",'23514'],["DELETE FROM website_blog_categories WHERE id=1",'23503'],["UPDATE website_blog_categories SET parent_id=999 WHERE id=2",'23503']]){
    await assert.rejects(client.query(sql),e=>e.code===code);
  }
  await client.query('INSERT INTO website_blog_posts(category_id) VALUES(3)');
  await assert.rejects(client.query('DELETE FROM website_blog_categories WHERE id=3'),e=>e.code==='23503');
  await client.query("UPDATE website_blog_categories SET name='TEST Revised',parent_id=2 WHERE id=3");
  assert.equal((await client.query('SELECT parent_id FROM website_blog_categories WHERE id=3')).rows[0].parent_id,2);
  const a=new pg.Client({connectionString:raw}),b=new pg.Client({connectionString:raw});await a.connect();await b.connect();
  try {
    await a.query('BEGIN');await a.query("SELECT pg_advisory_xact_lock(hashtext('website_blog_categories_hierarchy'))");
    await a.query('UPDATE website_blog_categories SET parent_id=2 WHERE id=1');
    await b.query('BEGIN');const waiting=b.query("SELECT pg_advisory_xact_lock(hashtext('website_blog_categories_hierarchy'))");
    await a.query('COMMIT');await waiting;
    await assert.rejects(b.query('UPDATE website_blog_categories SET parent_id=1 WHERE id=2'),e=>e.code==='23514');await b.query('ROLLBACK');
  } finally {await a.end();await b.end();}
  console.log('BLOG_DB_FIXTURE_PASS: migration, parent preservation, self/ancestor cycles, invalid parent, child/post delete protection, serialized concurrent cycles');
} finally {await client.end();}
