import test, { after } from "node:test";
import assert from "node:assert/strict";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { detachOpenStudentApplications } from "../src/lib/studentAgencyUnlink";

const target = new URL(process.env.DATABASE_URL!);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.port, "5441");
assert.equal(target.pathname, "/fasos_notification_test");
assert.equal(target.username, "notification_test_owner");
after(()=>pool.end());
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function fixture(tx: Tx) {
  const identity = await tx.execute(sql`SELECT current_database() AS name,inet_server_port() AS port`);
  assert.deepEqual(identity.rows, [{name:"fasos_notification_test",port:
    process.env.CI === "true" && process.env.NOTIFICATION_TEST_CONTAINER === "1" ? 5432 : 5441}]);
  // Connection-local synthetic tables disappear with this transaction. Existing
  // public fixture data and all long-lived databases remain untouched.
  await tx.execute(sql`CREATE TEMP TABLE students(id integer PRIMARY KEY,agent_id integer,deleted_at timestamptz) ON COMMIT DROP;
    CREATE TEMP TABLE applications(id integer PRIMARY KEY,student_id integer,agent_id integer,stage text,deleted_at timestamptz,updated_at timestamptz,origin text) ON COMMIT DROP;
    CREATE TEMP TABLE pipeline_stages(entity_type text,key text,is_case_close boolean,variant text) ON COMMIT DROP;
    CREATE TEMP TABLE audit_logs(id serial,user_id integer,action text,resource text,resource_id integer,ip_address text,changes text,created_at timestamptz DEFAULT now()) ON COMMIT DROP;
    CREATE TEMP TABLE preserved_history(kind text,data jsonb) ON COMMIT DROP;
    INSERT INTO students VALUES(12,6,NULL),(13,6,NULL);
    INSERT INTO pipeline_stages VALUES('application','final_acceptance',false,NULL),('application','custom-open',false,NULL),
      ('application','enrolled',false,'won'),('application','rejected',false,'lost'),('application','custom-closed',true,NULL),('student','unknown',false,NULL);
    INSERT INTO applications VALUES(8,12,6,'final_acceptance',NULL,NULL,'agency-acquisition'),(9,12,7,'custom-open',NULL,NULL,'other-agency'),
      (10,12,6,'enrolled',NULL,NULL,'history'),(11,12,6,'rejected',NULL,NULL,'history'),(12,12,6,'custom-closed',NULL,NULL,'history'),
      (13,12,6,'unknown',NULL,NULL,'unknown'),(14,12,6,'custom-open',now(),NULL,'deleted'),(15,13,6,'custom-open',NULL,NULL,'other-student');
    ALTER TABLE students ADD COLUMN branch_id integer DEFAULT 3;
    ALTER TABLE applications ADD COLUMN branch_id integer DEFAULT 3;
    INSERT INTO preserved_history VALUES('report','{"snapshotHash":"TEST-frozen","agency":6}'),('commission','{"agency":6,"paid":100}'),('document','{"hash":"TEST-document"}');`);
}

test("explicit unlink detaches only known open applications, preserves provenance/history and is idempotent", async()=>{
  await db.transaction(async tx=>{
    await fixture(tx);
    const history=(await tx.execute(sql`SELECT * FROM preserved_history ORDER BY kind`)).rows;
    await tx.execute(sql`UPDATE students SET agent_id=NULL WHERE id=12`);
    assert.deepEqual((await detachOpenStudentApplications(tx,12,1)).map(row=>row.id),[8,9]);
    const rows=(await tx.execute(sql`SELECT id,agent_id,origin FROM applications ORDER BY id`)).rows;
    assert.deepEqual(rows.map(row=>row.agent_id),[null,null,6,6,6,6,6,6]);
    assert.equal(rows[0].origin,"agency-acquisition");
    assert.deepEqual((await tx.execute(sql`SELECT * FROM preserved_history ORDER BY kind`)).rows,history);
    assert.deepEqual(await detachOpenStudentApplications(tx,12,1),[]);
    const audit=(await tx.execute(sql`SELECT changes FROM audit_logs`)).rows;
    assert.equal(audit.length,1);
    assert.equal(JSON.parse(audit[0].changes as string).branchId,3);
    assert.deepEqual(JSON.parse(audit[0].changes as string).applications,[{id:8,previous_agent_id:6},{id:9,previous_agent_id:7}]);
  });
});

test("unknown or mismatched branches block the whole detach without an audit or partial update", async()=>{
  await db.transaction(async tx=>{
    await fixture(tx);
    await tx.execute(sql`UPDATE students SET agent_id=NULL WHERE id=12`);
    for (const branch of [4, null]) {
      await tx.execute(sql`UPDATE applications SET branch_id=${branch} WHERE id=9`);
      await assert.rejects(detachOpenStudentApplications(tx,12,1),/student_agency_unlink_conflict/);
    }
    await tx.execute(sql`UPDATE students SET branch_id=NULL WHERE id=12`);
    await assert.rejects(detachOpenStudentApplications(tx,12,1),/student_agency_unlink_conflict/);
    assert.deepEqual((await tx.execute(sql`SELECT agent_id FROM applications WHERE id IN (8,9) ORDER BY id`)).rows,
      [{agent_id:6},{agent_id:7}]);
    assert.deepEqual((await tx.execute(sql`SELECT * FROM audit_logs`)).rows,[]);
  });
});

test("a concurrent re-link or deleted student cannot detach applications", async()=>{
  await db.transaction(async tx=>{
    await fixture(tx);
    await assert.rejects(detachOpenStudentApplications(tx,12,1),/student_agency_unlink_conflict/);
    assert.equal((await tx.execute(sql`SELECT agent_id FROM applications WHERE id=8`)).rows[0].agent_id,6);
    await tx.execute(sql`UPDATE students SET agent_id=NULL,deleted_at=now() WHERE id=12`);
    await assert.rejects(detachOpenStudentApplications(tx,12,1),/student_agency_unlink_conflict/);
  });
});

test("audit failure rolls student and application detachment back together", async()=>{
    // The savepoint allows inspecting the exact business rollback in-session.
    await db.transaction(async tx=>{
      await fixture(tx);
      await tx.execute(sql`SAVEPOINT unlink_test; UPDATE students SET agent_id=NULL WHERE id=12;
        ALTER TABLE audit_logs ADD CONSTRAINT test_audit_failure CHECK (false)`);
      await assert.rejects(detachOpenStudentApplications(tx,12,1),error=>(error as any).cause?.constraint==='test_audit_failure');
      await tx.execute(sql`ROLLBACK TO SAVEPOINT unlink_test`);
      assert.equal((await tx.execute(sql`SELECT agent_id FROM students WHERE id=12`)).rows[0].agent_id,6);
      assert.equal((await tx.execute(sql`SELECT agent_id FROM applications WHERE id=8`)).rows[0].agent_id,6);
      assert.equal((await tx.execute(sql`SELECT count(*)::int AS n FROM audit_logs`)).rows[0].n,0);
    });
});
