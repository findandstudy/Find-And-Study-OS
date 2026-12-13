import { fixtureSession } from "./privileged-write-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import http from "node:http";
import express from "express";
assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS,"false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED,"true");
test("service fee policy: real PostgreSQL locking, history and atomic audit",{timeout:60000},async t=>{
 const {db,pool,usersTable,serviceFeesTable,commissionsTable}=await import("@workspace/db");
 assert.deepEqual((await pool.query("select current_database() name,current_user role")).rows[0],{name:"fasos_apply_local",role:"fas_migrator"});
 const [actor]=await db.insert(usersTable).values({email:`fee-policy-${randomUUID()}@findandstudy.com`,role:"super_admin",isActive:true,isEmailVerified:true}).returning();
 const session = await fixtureSession(actor);
 const feeIds:number[]=[];const commissionIds:number[]=[];const triggers:string[]=[];
 const {default:router}=await import("../src/routes/finance");
 const app=express();app.use(express.json());app.use((req,_res,next)=>{(req as any).user=actor;req.cookies=session.cookies;next();});app.use("/api",router);app.use((_e:unknown,_q:express.Request,res:express.Response,_n:express.NextFunction)=>res.status(500).json({error:"fixture"}));
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");const port=(server.address() as any).port;
 function staffPayables():Promise<any>{return new Promise((resolve,reject)=>{http.get({hostname:"127.0.0.1",port,path:"/api/finance/staff-payables"},res=>{let text="";res.on("data",c=>text+=c);res.on("end",()=>resolve(JSON.parse(text)));}).on("error",reject);});}
 function staffPayment(body:unknown):Promise<{status:number;data:any}>{return new Promise((resolve,reject)=>{const json=JSON.stringify(body);const req=http.request({hostname:"127.0.0.1",port,path:"/api/finance/staff-commission-payment",method:"POST",headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(json)}},res=>{let text="";res.on("data",c=>text+=c);res.on("end",()=>resolve({status:res.statusCode!,data:JSON.parse(text)}));});req.on("error",reject);req.end(json);});}
 function request(id:number,body:unknown):Promise<{status:number;data:any}>{return new Promise((resolve,reject)=>{const json=JSON.stringify(body);const req=http.request({hostname:"127.0.0.1",port,path:`/api/service-fees/${id}`,method:"PATCH",headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(json)}},res=>{let text="";res.on("data",c=>text+=c);res.on("end",()=>resolve({status:res.statusCode!,data:JSON.parse(text)}));});req.on("error",reject);req.end(json);});}
 async function fixture(){const [fee]=await db.insert(serviceFeesTable).values({totalAmount:"100.00",currency:"EUR",firstInstallmentAmount:"50.00",secondInstallmentAmount:"50.00"}).returning();feeIds.push(fee.id);return fee;}
 const read=async(id:number)=>(await pool.query("select * from service_fees where id=$1",[id])).rows[0];
 try{
  await t.test("unchanged zero-value history remains editable without changing amounts", async () => {
    const f = await fixture();
    await pool.query("UPDATE service_fees SET total_amount=0,first_installment_amount=0,second_installment_amount=0 WHERE id=$1", [f.id]);
    const result = await request(f.id, { totalAmount: "0", firstInstallmentAmount: "0", secondInstallmentAmount: "0", currency: "EUR", notes: "Retain historic zero" });
    assert.equal(result.status, 200);
    const row = await read(f.id);
    assert.equal(row.total_amount, "0.00");
    assert.equal(row.first_installment_amount, "0.00");
    assert.equal(row.second_installment_amount, "0.00");
    assert.equal(row.notes, "Retain historic zero");
  });
  await t.test("foreign historical payout does not consume USD staff capacity",async()=>{const [c]=await db.insert(commissionsTable).values({universityName:"FX Fixture",currency:"EUR",status:"confirmed",universityCommissionAmount:"100",staffUserId:actor.id,staffCommissionAmount:"100",staffCommissionCurrency:"USD"}).returning();commissionIds.push(c.id);await pool.query("insert into staff_commission_payouts(commission_id,staff_user_id,amount,currency,created_by) values($1,$2,40,'EUR',$2)",[c.id,actor.id]);const payables=await staffPayables();assert.equal(Number(payables.data.find((v:any)=>v.staffUserId===actor.id&&v.currency==="USD").remaining),100);assert.equal((await staffPayment({staffUserId:actor.id,currency:"USD",amount:100,transactionDate:"2026-12-04"})).status,201);const ledger=(await pool.query("select currency,sum(amount)::text total from staff_commission_payouts where commission_id=$1 group by currency order by currency",[c.id])).rows;assert.deepEqual(ledger,[{currency:"EUR",total:"40.00"},{currency:"USD",total:"100.00"}]);});
  await t.test("unpaid repricing uses exact cents, audit shares committed transaction",async()=>{const f=await fixture();assert.equal((await request(f.id,{totalAmount:"100.01"})).status,200);const row=await read(f.id);assert.equal(row.first_installment_amount,"50.01");assert.equal(row.second_installment_amount,"50.00");assert.equal((await pool.query("select count(*)::int n from audit_logs where user_id=$1 and resource='service_fee' and resource_id=$2",[actor.id,f.id])).rows[0].n,1);});
  await t.test("concurrent collection and amount edit cannot rewrite collected history", async () => {
    for (let i = 0; i < 4; i++) {
      const f = await fixture();
      const results = await Promise.all([
        request(f.id, { firstInstallmentPaidAt: "2026-12-04" }),
        request(f.id, { totalAmount: "100.01" }),
      ]);
      assert.equal(results[0].status, 200);
      assert.ok([200, 409].includes(results[1].status));
      const row = await read(f.id);
      assert.ok(row.first_installment_paid_at);
      assert.equal(row.total_amount, results[1].status === 200 ? "100.01" : "100.00");
      // Compare persisted NUMERIC amounts exactly in PostgreSQL. Converting
      // 50.01 + 50.00 to JS doubles makes this assertion depend on race order.
      const exact = await pool.query("SELECT first_installment_amount + second_installment_amount = total_amount balanced FROM service_fees WHERE id=$1", [f.id]);
      assert.equal(exact.rows[0].balanced, true);
      assert.equal((await request(f.id, { totalAmount: 99 })).status, 409);
      assert.equal((await read(f.id)).total_amount, row.total_amount);
    }
  });
  await t.test("audit insertion error rolls back total and both installments",async()=>{const f=await fixture();const name="test_fee_audit_"+randomUUID().replaceAll("-","");triggers.push(name);await pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$; CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.user_id=${actor.id} AND NEW.resource_id=${f.id} AND NEW.resource='service_fee') EXECUTE FUNCTION ${name}()`);assert.equal((await request(f.id,{totalAmount:101})).status,500);const row=await read(f.id);assert.equal(row.total_amount,"100.00");assert.equal(row.first_installment_amount,"50.00");assert.equal(row.second_installment_amount,"50.00");});
 }finally{await session.close();for(const name of triggers)await pool.query(`DROP TRIGGER IF EXISTS ${name} ON audit_logs; DROP FUNCTION IF EXISTS ${name}()`);await pool.query("delete from staff_commission_payouts where commission_id=ANY($1::int[])",[commissionIds]);await pool.query("delete from finance_mutation_requests where created_by=$1",[actor.id]);await pool.query("delete from audit_logs where user_id=$1",[actor.id]);await pool.query("delete from commissions where id=ANY($1::int[])",[commissionIds]);await pool.query("delete from service_fees where id=ANY($1::int[])",[feeIds]);await pool.query("delete from users where id=$1",[actor.id]);await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();}
});
