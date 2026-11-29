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
test("PostgreSQL microsecond version: fresh update wins exactly once, stale second update fails",{skip:process.env.VISA_VERSION_CAS_TEST!=="true"},async()=>{
  const {workPipelineEnvironmentAllowed}=await import("../src/lib/workPipelineEnvironment");
  assert.ok(workPipelineEnvironmentAllowed(process.env));
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
  const {pool}=await import("@workspace/db");const c=await pool.connect();
  try{await c.query("BEGIN");
    assert.equal((await c.query("SELECT current_database() AS name")).rows[0].name,"fasos_staging");
    const identity=(await c.query("SELECT current_user AS role,inet_server_port() AS port")).rows[0];
    assert.equal(identity.role,"fas_app");assert.equal(identity.port,5432);
    await c.query("CREATE TEMP TABLE visa_version_cas_test(id integer, updated_at timestamptz) ON COMMIT DROP");
    await c.query("INSERT INTO visa_version_cas_test VALUES(1,'2026-11-29 18:22:12.98148+00')");
    const read=async()=>(await c.query("SELECT updated_at,updated_at::text AS exact FROM visa_version_cas_test WHERE id=1")).rows[0];
    const before=await read();const expected=new Date(before.updated_at.toISOString());
    assert.equal((await c.query("UPDATE visa_version_cas_test SET updated_at='2026-11-29 18:22:13+00' WHERE updated_at=$1",[expected.toISOString()])).rowCount,0);
    const version=exactApplicationVersion(expected,before.updated_at,before.exact);
    assert.equal((await c.query("UPDATE visa_version_cas_test SET updated_at='2026-11-29 18:22:13+00' WHERE updated_at=$1::timestamptz",[version])).rowCount,1);
    const after=await read();
    assert.equal((await c.query("UPDATE visa_version_cas_test SET updated_at='2026-11-29 18:22:14+00' WHERE updated_at=$1::timestamptz",[exactApplicationVersion(expected,after.updated_at,after.exact)])).rowCount,0);
  }finally{await c.query("ROLLBACK");c.release();await pool.end();}
});
