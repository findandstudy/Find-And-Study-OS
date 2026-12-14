import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "drizzle-orm";

assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");

test("durable legacy intents: real rollback, crash recovery, dedup and external ambiguity",async t=>{
  const {db,pool,usersTable,studentsTable,applicationsTable,branchesTable,notificationRulesTable}=await import("@workspace/db");
  const {enqueueLegacyNotification,drainLegacyNotificationOutbox}=await import("../src/lib/legacyNotificationOutbox");
  const {writeAuditInTransaction}=await import("../src/lib/transactionAudit");
  const {dispatchNotification}=await import("../src/lib/notificationDispatcher");
  assert.deepEqual((await pool.query("SELECT current_database() db,current_user role")).rows[0],{db:"fasos_apply_local",role:"fas_migrator"});
  // Explicit fixture reset in this exact disposable DB only. Production
  // append-only receipts are not made deletable to accommodate test reruns.
  await pool.query("TRUNCATE legacy_outbox_operator_receipts,legacy_notification_delivery_claims,legacy_notification_outbox RESTART IDENTITY");
  const run=randomUUID();
  const [actor,recipient]=await db.insert(usersTable).values([
    {email:`TEST-actor-${run}@findandstudy.com`,role:"super_admin",isActive:true},
    {email:`TEST-recipient-${run}@findandstudy.com`,role:"super_admin",isActive:true},
  ]).returning();
  const [office]=await db.insert(branchesTable).values({name:"TEST OUTBOX "+run}).returning();
  const [student]=await db.insert(studentsTable).values({firstName:"TEST",lastName:run,branchId:office.id,assignedToId:actor.id}).returning();
  await db.insert(notificationRulesTable).values({event:"student.created",name:"TEST",channels:["in_app"],recipientType:"specific",isActive:true})
    .onConflictDoUpdate({target:notificationRulesTable.event,set:{channels:["in_app"],isActive:true}});
  const ctx={actorUserId:actor.id,event:"student.created",title:"TEST",body:"TEST",actionUrl:`/staff/students/${student.id}`,data:{studentId:student.id},recipientUserIds:[recipient.id]};
  const job=()=>db.transaction(tx=>enqueueLegacyNotification(tx,ctx));
  const fn=`test_legacy_${run.replaceAll("-","")}`;
  try {
    await t.test("audit and outbox insertion faults roll back the complete business write",async()=>{
      for(const table of ["audit_logs","legacy_notification_outbox"]){
        await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST ATOMIC FAULT'; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
        try {
          await assert.rejects(db.transaction(async tx=>{
            await tx.execute(sql`UPDATE students SET notes='TEST NOT COMMITTED' WHERE id=${student.id}`);
            await writeAuditInTransaction(tx,actor.id,"legacy_test","student",student.id,{});
            await enqueueLegacyNotification(tx,ctx);
          }));
          assert.equal((await pool.query("SELECT notes FROM students WHERE id=$1",[student.id])).rows[0].notes,null);
          assert.equal((await pool.query("SELECT count(*)::int n FROM legacy_notification_outbox WHERE actor_user_id=$1",[actor.id])).rows[0].n,0);
          assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE action='legacy_test' AND user_id=$1",[actor.id])).rows[0].n,0);
        } finally {await pool.query(`DROP TRIGGER ${fn} ON ${table}; DROP FUNCTION ${fn}()`);}
      }
    });
    await t.test("crash after notification insert retries without duplicate records",async()=>{
      const id=await job();
      await drainLegacyNotificationOutbox({limit:1,dispatch:async(c,e)=>{await dispatchNotification(c,e);throw Error("TEST CRASH AFTER INSERT");}});
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"queued");
      await pool.query("UPDATE legacy_notification_outbox SET next_attempt_at=now() WHERE id=$1",[id]);
      await drainLegacyNotificationOutbox({limit:1});
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"done");
      assert.equal((await pool.query("SELECT count(*)::int n FROM notifications WHERE data->>'legacyOutboxId'=$1",[id])).rows[0].n,1);
    });
    await t.test("expired process lease is recovered and current recipients are revalidated",async()=>{
      const id=await job();
      await pool.query("UPDATE legacy_notification_outbox SET status='running',claim_token=$2,lease_until=now()-interval '1 minute' WHERE id=$1",[id,randomUUID()]);
      await drainLegacyNotificationOutbox({limit:1});
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"done");
      assert.equal((await pool.query("SELECT count(*)::int n FROM notifications WHERE data->>'legacyOutboxId'=$1",[id])).rows[0].n,1);
    });
    await t.test("uncertain external result is never automatically sent twice",async()=>{
      const id=await job(); let sends=0;
      const send=async(_c:any,e:any)=>{if(await e.durable.claimExternal(recipient.id,"email",recipient.email)){sends++;throw Error("TEST PROCESS LOST AFTER PROVIDER ACCEPTANCE");}};
      await drainLegacyNotificationOutbox({limit:1,dispatch:send});
      await pool.query("UPDATE legacy_notification_outbox SET next_attempt_at=now() WHERE id=$1",[id]);
      await drainLegacyNotificationOutbox({limit:1,dispatch:send});
      assert.equal(sends,1);
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"review");
    });
    await t.test("revoked actor is cancelled before any delivery",async()=>{
      const id=await job();await pool.query("UPDATE users SET is_active=false WHERE id=$1",[actor.id]);
      let calls=0; await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{calls++;}});
      assert.equal(calls,0);assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"cancelled");
      await pool.query("UPDATE users SET is_active=true WHERE id=$1",[actor.id]);
    });
    await t.test("role downgrade cancels a queued command before delivery",async()=>{
      const id=await job(); await pool.query("UPDATE users SET role='student' WHERE id=$1",[actor.id]);
      let calls=0; await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{calls++;}});
      assert.equal(calls,0);assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"cancelled");
      await pool.query("UPDATE users SET role='super_admin' WHERE id=$1",[actor.id]);
    });
    await t.test("branch transfer invalidates a queued staff intent",async()=>{
      const [one,two]=await db.insert(branchesTable).values([{name:`TEST-A-${run}`},{name:`TEST-B-${run}`}]).returning();
      await pool.query("UPDATE users SET role='staff',branch_id=$2 WHERE id=$1",[actor.id,one.id]);
      await pool.query("UPDATE students SET branch_id=$2 WHERE id=$1",[student.id,one.id]);
      const id=await job();await pool.query("UPDATE students SET branch_id=$2 WHERE id=$1",[student.id,two.id]);
      let calls=0;await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{calls++;}});
      assert.equal(calls,0);assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"cancelled");
      await pool.query("UPDATE users SET role='super_admin',branch_id=NULL WHERE id=$1",[actor.id]);
      await pool.query("UPDATE students SET branch_id=$2 WHERE id=$1",[student.id,office.id]);
    });
    await t.test("recipient revoked after enqueue receives no in-app record",async()=>{
      const id=await job();await pool.query("UPDATE users SET is_active=false WHERE id=$1",[recipient.id]);
      await drainLegacyNotificationOutbox({limit:1});
      assert.equal((await pool.query("SELECT count(*)::int n FROM notifications WHERE data->>'legacyOutboxId'=$1",[id])).rows[0].n,0);
      await pool.query("UPDATE users SET is_active=true WHERE id=$1",[recipient.id]);
    });
    await t.test("a change of the initiating office cancels the original job",async()=>{
      const id=await job();let calls=0;
      await pool.query("UPDATE users SET branch_id=$2 WHERE id=$1",[actor.id,office.id]);
      try {await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{calls++;}});}
      finally {await pool.query("UPDATE users SET branch_id=NULL WHERE id=$1",[actor.id]);}
      assert.equal(calls,0);
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"cancelled");
    });
    await t.test("a different student's application cannot be substituted in a notice",async()=>{
      const [app]=await db.insert(applicationsTable).values({studentId:student.id,branchId:office.id}).returning();
      const id=await db.transaction(tx=>enqueueLegacyNotification(tx,{...ctx, event:"application.created",
        actionUrl:"/staff/applications/"+app.id,data:{applicationId:app.id,studentId:student.id+1}}));
      let calls=0;
      await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{calls++;}});
      assert.equal(calls,0);
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"cancelled");
    });
    await t.test("recheck recipient, destination, preferences and initiating actor at the last external claim",async()=>{
      const id=await job(),claims:boolean[]=[];
      try {
        await drainLegacyNotificationOutbox({limit:1,dispatch:async(_c,e)=>{
          const claim=async(address:string)=>claims.push(await e!.durable!.claimExternal(recipient.id,"email",address));
          await claim("old@example.invalid");
          await pool.query("UPDATE users SET is_active=false WHERE id=$1",[recipient.id]);
          await claim(recipient.email);
          await pool.query("UPDATE users SET is_active=true,notification_preferences=$2 WHERE id=$1",[recipient.id,{email:false}]);
          await claim(recipient.email);
          await pool.query("UPDATE users SET notification_preferences='{}' WHERE id=$1",[recipient.id]);
          await pool.query("UPDATE users SET is_active=false WHERE id=$1",[actor.id]);
          await claim(recipient.email);
        }});
      } finally {
        await pool.query("UPDATE users SET is_active=true,notification_preferences='{}' WHERE id IN ($1,$2)",[actor.id,recipient.id]);
      }
      assert.deepEqual(claims,[false,false,false,false]);
      assert.equal((await pool.query("SELECT * FROM legacy_notification_delivery_claims WHERE outbox_id=$1",[id])).rowCount,0);
    });
    await t.test("bounded retries end in dead state",async()=>{
      const id=await job(); await pool.query("UPDATE legacy_notification_outbox SET attempts=7 WHERE id=$1",[id]);
      await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{throw Error("TEST PERMANENT FAULT");}});
      assert.equal((await pool.query("SELECT status,attempts FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"dead");
    });
    await t.test("nonserializable, oversized and external-signer payloads are rejected",async()=>{
      for(const value of [{...ctx,body:"x".repeat(65_537)},{...ctx,externalEmail:"TEST@findandstudy.com"},{...ctx,templateVars:{bad:()=>{}}}])
        await assert.rejects(db.transaction(tx=>enqueueLegacyNotification(tx,value as any)));
    });
  } finally { await pool.end(); }
});
