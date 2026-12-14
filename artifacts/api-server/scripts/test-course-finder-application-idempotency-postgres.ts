import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED,"false");

test("Course Finder command receipts survive retries and revalidate current authority",async()=>{
 const {db,pool,usersTable,branchesTable,agentBranchesTable,studentsTable,universitiesTable,programsTable,agentsTable,countriesTable}=await import("@workspace/db");
 const ident=await pool.query("SELECT current_database() name,current_user role");
 assert.deepEqual(ident.rows[0],{name:"fasos_apply_local",role:"fas_migrator"});
 const {default:app}=await import("../src/app");
 const {createSession}=await import("../src/lib/replitAuth");
 const {feedBus}=await import("../src/lib/feedBus");
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const run=randomUUID(),checks:string[]=[];
 const origin="http://127.0.0.1:"+(server.address() as any).port;
 const faultName="audit_cf_"+run.replaceAll("-","");
 let faultInstalled=false;
 try {
  const [branch, otherBranch] = await db.insert(branchesTable).values([
    {name:"TEST HOME "+run}, {name:"TEST AWAY "+run},
  ]).returning();
  async function actor(role="student") {
   const [user]=await db.insert(usersTable).values({email:`audit-retry-${randomUUID()}@findandstudy.com`,role,branchId:role==="admin"?otherBranch.id:null,firstName:"TEST",lastName:"RETRY",isActive:true,emailVerified:true}).returning();
   const sid=await createSession({access_token:"synthetic-audit",user:{...user,replitId:`local-${user.id}`,language:"en"}},user.id);
   return {user,cookie:`sid=${sid}; csrf_token=${randomUUID()}`};
  }
  await db.insert(countriesTable).values({name:"Türkiye",code:"TR"}).onConflictDoNothing();
  const owner=await actor(),other=await actor();
  const [student]=await db.insert(studentsTable).values({branchId:branch.id,userId:owner.user.id,firstName:"TEST",lastName:"RETRY",nationality:"TR",email:owner.user.email}).returning();
  const [otherStudent]=await db.insert(studentsTable).values({branchId:otherBranch.id,userId:other.user.id,firstName:"TEST",lastName:"OTHER",nationality:"TR",email:other.user.email}).returning();
  const [university]=await db.insert(universitiesTable).values({name:`TEST NO SUBMISSION ${run}`,country:"Turkey",isActive:true,status:"open",universityType:"private"}).returning();
  const [program]=await db.insert(programsTable).values({universityId:university.id,name:`TEST RETRY ${run}`,degree:"TEST-AUDIT",isActive:true,tuitionFee:1001,currency:"EUR",commissionRate:13,serviceFeeAmount:3.33}).returning();
  async function request(who=owner,key:string|undefined=randomUUID(),body:Record<string,unknown>={programId:program.id}) {
   const csrf=who.cookie.split("csrf_token=")[1];
   const r=await fetch(origin+"/api/course-finder/apply",{method:"POST",headers:{cookie:who.cookie,"x-csrf-token":csrf,"content-type":"application/json",...(key===undefined?{}:{"Idempotency-Key":key})},body:JSON.stringify(body)});
   const response=await r.json() as any;
   if (r.ok) {
    assert.equal(r.headers.get("cache-control"),"private, no-store");
    assert.deepEqual(Object.keys(response).sort(),["application","eligibilityReceipt","status"]);
    assert.deepEqual(Object.keys(response.application).sort(),[
      "branchId","id","programId","programName","season","stage","studentId","universityId","universityName",
    ]);
    assert.deepEqual(Object.keys(response.eligibilityReceipt).sort(),["contentHash","decision","id"]);
    assert.equal(response.status,response.application.stage);
   }
   return {status:r.status,body:response};
  }
  async function counts(studentId=student.id,actorId=owner.user.id) {
   return (await pool.query("SELECT (SELECT count(*)::int FROM applications WHERE student_id=$1) apps,(SELECT count(*)::int FROM commissions WHERE student_id=$1) commissions,(SELECT count(*)::int FROM service_fees WHERE student_id=$1) fees,(SELECT count(*)::int FROM application_creation_requests WHERE actor_user_id=$2) receipts,(SELECT count(*)::int FROM audit_logs WHERE user_id=$2 AND action='create_application') audits",[studentId,actorId])).rows[0];
  }
  const missing=await fetch(origin+"/api/course-finder/apply",{method:"POST",headers:{cookie:owner.cookie,"x-csrf-token":owner.cookie.split("csrf_token=")[1],"content-type":"application/json"},body:JSON.stringify({programId:program.id})});
  assert.equal(missing.status,428);assert.deepEqual(await counts(),{apps:0,commissions:0,fees:0,receipts:0,audits:0});
  assert.equal((await request(owner,"invalid key")).status,400);
  checks.push("missing-or-invalid-command-key-rejected-before-writes");
  for (const invalid of [[program.id], { id: program.id }, true, false, 1.5, "1e0", 0, -1]) {
    assert.equal((await request(owner,randomUUID(),{programId:invalid})).status,400,`invalid program shape: ${JSON.stringify(invalid)}`);
  }
  const admin=await actor("admin");
  for (const invalid of [[student.id], { id: student.id }, true, false, "1e0"]) {
    assert.equal((await request(admin,randomUUID(),{studentId:invalid,programId:program.id})).status,400);
  }
  assert.equal((await request(admin,randomUUID(),{studentId:student.id,programId:program.id})).status,403);
  assert.equal((await request(owner,randomUUID(),{programId:program.id,branchId:otherBranch.id})).status,403);
  await pool.query("UPDATE students SET branch_id=NULL WHERE id=$1",[student.id]);
  assert.equal((await request(owner)).status,403);
  await pool.query("UPDATE students SET branch_id=$1 WHERE id=$2",[branch.id,student.id]);
  assert.deepEqual(await counts(),{apps:0,commissions:0,fees:0,receipts:0,audits:0});
  checks.push("non-scalar-and-invalid-identifiers-fail-before-business-writes");
  const key=randomUUID(),first=await request(owner,key),retry=await request(owner,key);
  assert.equal(first.status,201,JSON.stringify(first.body));assert.equal(retry.status,200,JSON.stringify(retry.body));
  assert.deepEqual(retry.body,first.body);assert.deepEqual(await counts(),{apps:1,commissions:1,fees:1,receipts:1,audits:1});
  assert.equal(first.body.application.branchId,branch.id);
  await pool.query("UPDATE applications SET branch_id=$1 WHERE id=$2",[otherBranch.id,first.body.application.id]);
  assert.equal((await request(owner,key)).status,409);
  await pool.query("UPDATE students SET branch_id=$1 WHERE id=$2",[otherBranch.id,student.id]);
  assert.equal((await request(owner,key)).status,409);
  await pool.query("UPDATE students SET branch_id=$1 WHERE id=$2",[branch.id,student.id]);
  await pool.query("UPDATE applications SET branch_id=$1 WHERE id=$2",[branch.id,first.body.application.id]);
  assert.equal((await request(owner,key)).status,200);
  checks.push("command-and-replay-require-the-same-student-branch");
  checks.push("sequential-response-loss-retry-is-one-frozen-result");
  assert.equal(first.body.application.stage,"eligibility_review");
  assert.equal(first.body.eligibilityReceipt.decision,"review_required");
  const eligibilityFact=await pool.query("SELECT content_hash,snapshot FROM application_eligibility_receipts WHERE application_id=$1",[first.body.application.id]);
  assert.equal(eligibilityFact.rows.length,1);assert.equal(eligibilityFact.rows[0].content_hash,first.body.eligibilityReceipt.contentHash);
  assert.equal(eligibilityFact.rows[0].snapshot.authorizationEffect,"NONE");
  assert.equal(eligibilityFact.rows[0].snapshot.answers.nationalityCode,"TR");
  await assert.rejects(pool.query("UPDATE application_eligibility_receipts SET source='manual_review' WHERE application_id=$1",[first.body.application.id]),/immutable/);
  await assert.rejects(pool.query("DELETE FROM application_eligibility_receipts WHERE application_id=$1",[first.body.application.id]),/immutable/);
  checks.push("review-intent-has-one-immutable-subject-bound-assessment-without-authority");
  const conflict=await request(owner,key,{programId:program.id,notes:"different command"});
  assert.equal(conflict.status,409);assert.equal((await counts()).apps,1);
  checks.push("same-key-changed-request-conflicts-without-writes");
  const parallelKey=randomUUID();const parallel=await Promise.all([request(owner,parallelKey),request(owner,parallelKey)]);
  assert.deepEqual(parallel.map(x=>x.status).sort(),[200,201]);assert.deepEqual(parallel[0].body,parallel[1].body);
  assert.deepEqual(await counts(),{apps:2,commissions:2,fees:2,receipts:2,audits:2});
  assert.notEqual(parallel[0].body.application.id,first.body.application.id);
  checks.push("concurrent-same-key-is-one-commit-fresh-key-is-distinct-intent");
  await pool.query("UPDATE programs SET currency='',service_fee_amount=999 WHERE id=$1",[program.id]);
  const historical=await request(owner,key);
  assert.equal(historical.status,200);assert.deepEqual(historical.body,first.body);
  // Keep the original amounts in the internal, immutable receipt. Never send that
  // entire snapshot back to the student, even on a retry after a price change.
  const frozen=await pool.query("SELECT response FROM application_creation_requests WHERE application_id=$1",[first.body.application.id]);
  assert.equal(Number(frozen.rows[0].response.commission.universityCommissionAmount),130.13);
  assert.equal(Number(frozen.rows[0].response.serviceFee.totalAmount),3.33);
  checks.push("financial-snapshot-is-internal-on-first-concurrent-and-historical-responses");
  await pool.query("UPDATE programs SET currency='EUR',service_fee_amount=3.33 WHERE id=$1",[program.id]);
  checks.push("historical-retry-does-not-reapply-current-catalogue-validation-or-prices");
  await pool.query("UPDATE students SET nationality=null WHERE id=$1",[student.id]);
  assert.deepEqual((await request(owner,key)).body,first.body);
  const missingNationality=await request(owner,randomUUID());assert.equal(missingNationality.status,422);assert.equal(missingNationality.body.code,"NATIONALITY_REQUIRED");
  await pool.query("UPDATE students SET nationality='TR' WHERE id=$1",[student.id]);
  checks.push("historical-fact-survives-cleared-nationality-but-new-intent-requires-it");
  const otherResult=await request(other,key,{studentId:student.id,programId:program.id});
  assert.equal(otherResult.status,201);assert.equal(otherResult.body.application.studentId,otherStudent.id);
  assert.notEqual(otherResult.body.application.id,first.body.application.id);
  assert.deepEqual(await counts(),{apps:2,commissions:2,fees:2,receipts:2,audits:2});
  checks.push("actor-bound-key-never-returns-another-students-receipt");
  await pool.query("UPDATE users SET is_active=false WHERE id=$1",[owner.user.id]);
  assert.ok([401,403].includes((await request(owner,key)).status));
  await pool.query("UPDATE users SET is_active=true WHERE id=$1",[owner.user.id]);
  // Disabling an actor revokes its session. A new sign-in is required before
  // independently testing student/application archive authorization.
  const renewedSid=await createSession({access_token:"synthetic-audit",user:{...owner.user,replitId:`local-${owner.user.id}`,language:"en"}},owner.user.id);
  owner.cookie=`sid=${renewedSid}; csrf_token=${randomUUID()}`;
  await pool.query("UPDATE students SET deleted_at=now() WHERE id=$1",[student.id]);
  assert.ok([403,404,409].includes((await request(owner,key)).status));
  await pool.query("UPDATE students SET deleted_at=null WHERE id=$1",[student.id]);
  await pool.query("UPDATE applications SET deleted_at=now() WHERE id=$1",[first.body.application.id]);
  assert.equal((await request(owner,key)).status,409);
  await pool.query("UPDATE applications SET deleted_at=null WHERE id=$1",[first.body.application.id]);
  assert.equal((await counts()).apps,2);
  checks.push("disabled-actor-archived-student-or-application-cannot-replay");
  const faultKey=randomUUID(),beforeFault=await counts();
  await pool.query(`CREATE FUNCTION ${faultName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id=${owner.user.id} AND NEW.action='create_application' THEN RAISE EXCEPTION 'injected audit fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${faultName} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${faultName}();`);faultInstalled=true;
  assert.equal((await request(owner,faultKey)).status,500);assert.deepEqual(await counts(),beforeFault);
  await pool.query(`DROP TRIGGER ${faultName} ON audit_logs; DROP FUNCTION ${faultName}();`);faultInstalled=false;
  const afterFault=await request(owner,faultKey);assert.equal(afterFault.status,201);
  assert.deepEqual(await counts(),{apps:3,commissions:3,fees:3,receipts:3,audits:3});
  checks.push("audit-fault-rolls-back-application-finance-and-receipt-key-can-retry");
  const receipt=await pool.query("SELECT id FROM application_creation_requests WHERE application_id=$1",[first.body.application.id]);
  await assert.rejects(pool.query("UPDATE application_creation_requests SET response='{}'::jsonb WHERE id=$1",[receipt.rows[0].id]),/immutable/);
  await assert.rejects(pool.query("DELETE FROM application_creation_requests WHERE id=$1",[receipt.rows[0].id]),/immutable/);
  assert.equal((await request(owner,key)).status,200);
  checks.push("receipt-update-and-delete-are-rejected");
  const agentUser=await actor("agent");
  const [agency]=await db.insert(agentsTable).values({userId:agentUser.user.id,firstName:"TEST",lastName:"AGENCY",email:agentUser.user.email,status:"active",commissionRate:10}).returning();
  await db.insert(agentBranchesTable).values({agentId:agency.id,branchId:branch.id});
  await pool.query("UPDATE students SET agent_id=$1 WHERE id=$2",[agency.id,student.id]);
  const agencyKey=randomUUID(),agencyBody={studentId:student.id,programId:program.id};
  const agencyFirst=await request(agentUser,agencyKey,agencyBody);assert.equal(agencyFirst.status,201,JSON.stringify(agencyFirst.body));
  await pool.query("UPDATE agents SET status='inactive' WHERE id=$1",[agency.id]);
  assert.equal((await request(agentUser,agencyKey,agencyBody)).status,403);
  await pool.query("UPDATE agents SET status='active' WHERE id=$1",[agency.id]);
  const agencyRetry=await request(agentUser,agencyKey,agencyBody);
  assert.equal(agencyRetry.status,200);
  assert.deepEqual(agencyRetry.body,agencyFirst.body);
  await pool.query("UPDATE students SET agent_id=null WHERE id=$1",[student.id]);
  assert.equal((await request(agentUser,agencyKey,agencyBody)).status,403);
  assert.equal((await counts()).apps,4);
  checks.push("inactive-or-unlinked-agency-cannot-replay-even-with-cached-visibility");
  console.log(JSON.stringify({suite:"course-finder-application-idempotency-postgres",passed:checks.length,checks}));
 } finally {
  if(faultInstalled)await pool.query(`DROP TRIGGER ${faultName} ON audit_logs; DROP FUNCTION ${faultName}();`);
  await new Promise<void>(r=>server.close(()=>r()));await feedBus.shutdown();await pool.end();
 }
});
