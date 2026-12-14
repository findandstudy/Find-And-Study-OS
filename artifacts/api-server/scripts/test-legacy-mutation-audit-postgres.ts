import { fixtureSession } from "./privileged-write-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";

assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");

test("legacy real HTTP mutations roll back their business and result audit together",async t=>{
  const {db,pool,usersTable,studentsTable,branchesTable,countriesTable,rolesTable,universitiesTable,programsTable,invoicesTable,applicationsTable,catalogOptionsTable}=await import("@workspace/db");
  const {default:express}=await import("express");
  const {operationalErrorHandler}=await import("../src/lib/operationalLog");
  const {feedBus}=await import("../src/lib/feedBus");
  const run=randomUUID(),fn=`test_audit_${run.replaceAll("-","")}`;
  const [actor]=await db.insert(usersTable).values({email:`TEST-admin-${run}@findandstudy.com`,role:"super_admin",isActive:true}).returning();
  const [targetUser]=await db.insert(usersTable).values({email:`TEST-password-${run}@findandstudy.com`,role:"student",isActive:true,passwordHash:"TEST-ORIGINAL-HASH"}).returning();
  await pool.query("INSERT INTO sessions(sid,sess,expire,user_id) VALUES($1,$2,now()+interval '1 day',$3)",[run,JSON.stringify({userId:targetUser.id}),targetUser.id]);
  const [branch]=await db.insert(branchesTable).values({name:`TEST ${run}`}).returning();
  const [emptyBranch]=await db.insert(branchesTable).values({name:`TEST empty ${run}`}).returning();
  // The admission check resolves stored nationality through the country
  // catalog. Seed it here so this test works on an empty database.
  await db.insert(countriesTable).values({name:"Türkiye",code:"TR"}).onConflictDoNothing();
  const [student]=await db.insert(studentsTable).values({firstName:"TEST",lastName:run,email:`TEST-student-${run}@findandstudy.com`,userId:targetUser.id,branchId:branch.id,passportNumber:`TEST${run.slice(0,8)}`,phone:"+12025550123",nationality:"TR"}).returning();
  const [role]=await db.insert(rolesTable).values({name:`test_${run.replaceAll("-","")}`,displayName:"TEST",isSystem:false,permissions:[]}).returning();
  const [university]=await db.insert(universitiesTable).values({name:`TEST ${run}`,country:"Turkey",isActive:true}).returning();
  const [program]=await db.insert(programsTable).values({name:"TEST",universityId:university.id,degree:"TEST",currency:"USD",isActive:true}).returning();
  const [invoice]=await db.insert(invoicesTable).values({studentId:student.id,amount:"10.00",currency:"USD",status:"draft",invoiceNumber:`TEST-${run}`}).returning();
  const [degree]=await db.insert(catalogOptionsTable).values({category:"degree",value:`TEST ${run}`}).returning();
  await db.insert(catalogOptionsTable).values({category:"documents",value:"passport",isActive:true});
  const session=await fixtureSession(actor);
  const app=express();app.use(express.json());app.use((req,_res,next)=>{req.user=actor as any;req.cookies=session.cookies;next();});
  for(const module of ["roles","branches","students","applications","finance","users","programDocumentRequirements","degreeDocumentRequirements"])
    app.use("/api",(await import(`../src/routes/${module}`)).default);
  app.use(operationalErrorHandler);
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const origin=`http://127.0.0.1:${(server.address() as any).port}`;
  const tables=["roles","branches","students","applications","commissions","service_fees","invoices","program_document_requirements","degree_document_requirements","legacy_notification_outbox","users"];
  async function snapshot(){const values=[];for(const table of tables)values.push((await pool.query(`SELECT count(*)::int n,md5(COALESCE(string_agg(md5(row_to_json(t)::text),'' ORDER BY id),'')) h FROM ${table} t`)).rows[0]);values.push((await pool.query("SELECT count(*)::int n,md5(COALESCE(string_agg(md5(row_to_json(t)::text),'' ORDER BY sid),'')) h FROM sessions t")).rows[0]);return values;}
  async function call(method:string,path:string,body?:unknown){const r=await fetch(origin+path,{method,headers:{"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.text()};}
  const cases:[string,string,string,unknown][]=[
    ["create_student","POST","/api/students",{branchId:branch.id,firstName:"TEST",lastName:run,email:`TEST-created-${run}@findandstudy.com`,phone:"+12025550124",nationality:"Turkey",passportNumber:`NEW${run.slice(0,8)}`}],
    ["set_password","POST",`/api/students/${student.id}/set-password`,{password:"TEST-Strong-Password-123!"}],
    ["auth.set_password","POST",`/api/users/${targetUser.id}/set-password`,{password:"TEST-Strong-Password-123!"}],
    ["create_role","POST","/api/roles",{name:`new_${run}`,displayName:"TEST"}],
    ["update_role","PATCH",`/api/roles/${role.id}`,{displayName:"TEST CHANGED"}],
    ["delete_role","DELETE",`/api/roles/${role.id}`,undefined],
    ["platform_config.branch.archive","POST",`/api/branches/${emptyBranch.id}/archive`,{}],
    ["platform_config.branch.unarchive","POST",`/api/branches/${emptyBranch.id}/unarchive`,{}],
    ["update_student","PATCH",`/api/students/${student.id}`,{notes:"TEST CHANGED"}],
    ["create_application","POST","/api/applications",{studentId:student.id,stage:"inquiry",universityName:"TEST",currency:"USD"}],
    ["create_commission","POST","/api/commissions",{studentId:student.id,studentName:"TEST",universityName:"TEST",currency:"USD",programFee:1000,universityCommissionRate:10}],
    ["create_invoice","POST","/api/invoices",{studentId:student.id,amount:20,currency:"USD",status:"draft"}],
    ["update_invoice","PATCH",`/api/invoices/${invoice.id}`,{notes:"TEST CHANGED"}],
    ["update_program_document_requirements","PUT",`/api/programs/${program.id}/document-requirements`,{requirements:[{documentType:"passport",mandatory:true}]}],
    ["update_degree_document_requirements","PUT",`/api/catalog-options/${degree.id}/document-requirements`,{requirements:[{documentType:"passport",mandatory:true}]}],
  ];
  try {
    for(const [action,method,path,body] of cases) await t.test(`${action}: injected audit failure preserves all business rows`,async()=>{
      const before=await snapshot();
      await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='${action}' THEN RAISE EXCEPTION 'TEST AUDIT FAULT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      try {const r=await call(method,path,body);assert.equal(r.status,500,r.body);assert.deepEqual(await snapshot(),before);}
      finally {await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`);}
    });
    await t.test("successful application commits finance, audit and both durable intents",async()=>{
      const r=await call("POST","/api/applications",{studentId:student.id,stage:"inquiry",universityName:"TEST",currency:"USD"});assert.equal(r.status,201,r.body);
      const id=JSON.parse(r.body).id;assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE action='create_application' AND resource_id=$1",[id])).rows[0].n,1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM legacy_notification_outbox WHERE actor_user_id=$1 AND (payload->'data'->>'applicationId'=$2 OR payload->>'actionUrl'=$3)",[actor.id,String(id),`/staff/applications/${id}`])).rows[0].n,2);
    });
  }finally{await new Promise<void>(r=>server.close(()=>r()));await feedBus.shutdown();await session.close();await pool.end();}
});
