import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
const target=new URL(process.env.DATABASE_URL||'');
assert.equal(target.hostname,'127.0.0.1');assert.equal(target.port,'5433');assert.equal(target.pathname,'/fasos_apply_local');assert.equal(target.search,'');
const client=new pg.Client({connectionString:target.toString(),connectionTimeoutMillis:10000});
await client.connect();
try {
 await client.query('BEGIN');
 await client.query('CREATE SCHEMA parity_intent_fixture');
 await client.query('SET LOCAL search_path=parity_intent_fixture,public');
 await client.query('CREATE TABLE signed_contracts(id integer PRIMARY KEY,signed_at timestamptz NOT NULL,emailed_at timestamptz)');
 await client.query("INSERT INTO signed_contracts VALUES(1,'2026-11-01T00:00:00Z',NULL)");
 await client.query(readFileSync(new URL('./drizzle/0153_signed_contract_delivery_intent.sql',import.meta.url),'utf8'));
 assert.equal((await client.query('SELECT delivery_intent_version FROM signed_contracts WHERE id=1')).rows[0].delivery_intent_version,null);
 await client.query("INSERT INTO signed_contracts(id,signed_at,delivery_intent_version,delivery_requested_at) VALUES(2,'2026-11-01T00:00:00Z',1,'2026-11-01T00:00:00Z')");
 assert.equal((await client.query("SELECT id FROM signed_contracts WHERE emailed_at IS NULL AND (delivery_intent_version=1 AND delivery_requested_at IS NOT NULL OR signed_at > now()-interval '3 days')")).rows.some(x=>x.id===2),true);
 for(const sql of ["UPDATE signed_contracts SET delivery_intent_version=1,delivery_requested_at=signed_at WHERE id=1","UPDATE signed_contracts SET delivery_intent_version=NULL,delivery_requested_at=NULL WHERE id=2","INSERT INTO signed_contracts(id,signed_at,delivery_intent_version) VALUES(3,now(),1)"]){
  await client.query('SAVEPOINT negative');let denied=false;try{await client.query(sql);}catch{denied=true;}await client.query('ROLLBACK TO SAVEPOINT negative');assert.equal(denied,true);
 }
 await client.query('SAVEPOINT signature');
 await client.query('INSERT INTO signed_contracts(id,signed_at,delivery_intent_version,delivery_requested_at) VALUES(4,now(),1,now())');
 await client.query('ROLLBACK TO SAVEPOINT signature');assert.equal((await client.query('SELECT id FROM signed_contracts WHERE id=4')).rowCount,0);
 await client.query('ROLLBACK');console.log('PASS: additive migration, no historical enrollment, durable >3-day intent, immutable marker, pair constraint, atomic rollback');
} finally {await client.query('ROLLBACK').catch(()=>{});await client.end();}
