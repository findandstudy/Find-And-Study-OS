import test from "node:test";
import assert from "node:assert/strict";
import { exactApplicationVersion } from "../src/lib/applicationVersion";
test("JSON millisecond version resolves to exact database timestamp; stale versions are never upgraded",()=>{
  const exact="2026-11-29 18:22:12.98148+00",observed=new Date(exact);
  assert.equal(exactApplicationVersion(new Date(observed.toISOString()),observed,exact),exact);
  const stale=new Date("2026-11-29T18:22:12.980Z");
  assert.equal(exactApplicationVersion(stale,observed,exact),stale.toISOString());
  assert.equal(exactApplicationVersion(stale,undefined,undefined),stale.toISOString());
});
test("read-only PostgreSQL microsecond equality accepts exact fresh version and rejects stale version",{skip:process.env.VISA_VERSION_CAS_TEST!=="true"},async()=>{
  const {workPipelineEnvironmentAllowed}=await import("../src/lib/workPipelineEnvironment");
  assert.ok(workPipelineEnvironmentAllowed(process.env));
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
  const {pool}=await import("@workspace/db");const c=await pool.connect();
  try{await c.query("BEGIN READ ONLY");
    assert.equal((await c.query("SELECT current_database() AS name")).rows[0].name,"fasos_staging");
    const identity=(await c.query("SELECT current_user AS role,inet_server_port() AS port")).rows[0];
    assert.equal(identity.role,"fas_app");assert.equal(identity.port,5432);
    const read=async(value:string)=>(await c.query("SELECT $1::timestamptz AS updated_at,($1::timestamptz)::text AS exact",[value])).rows[0];
    const matches=async(value:string,version:string)=>(await c.query("SELECT 1 WHERE $1::timestamptz=$2::timestamptz",[value,version])).rowCount;
    const before=await read('2026-11-29 18:22:12.98148+00');const expected=new Date(before.updated_at.toISOString());
    assert.equal(await matches(before.exact,expected.toISOString()),0);
    const version=exactApplicationVersion(expected,before.updated_at,before.exact);
    assert.equal(await matches(before.exact,version),1);
    const after=await read('2026-11-29 18:22:13+00');
    assert.equal(await matches(after.exact,exactApplicationVersion(expected,after.updated_at,after.exact)),0);
  }finally{await c.query("ROLLBACK");c.release();await pool.end();}
});
