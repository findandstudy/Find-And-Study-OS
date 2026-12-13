import assert from "node:assert/strict";
import { test, beforeEach, after, mock } from "node:test";
import express from "express";
import http from "node:http";
import { once } from "node:events";
import * as XLSX from "xlsx";
import { commissionNetByCurrency, singleCurrencyAmount } from "../../../lib/api-zod/src/financeCurrency";
process.env.DATABASE_URL = "postgres://fixture:fixture@127.0.0.1:5433/fasos_apply_local";
process.env.NODE_ENV = "test"; process.env.ALLOW_LIVE_INTEGRATIONS = "false";
const schema = await import("@workspace/db"); const { db, pool } = schema;
mock.method(pool, "connect", () => { throw Error("REAL_DATABASE_FORBIDDEN"); });
mock.method(pool, "query", () => { throw Error("REAL_DATABASE_FORBIDDEN"); });
mock.method(globalThis, "fetch", () => { throw Error("EXTERNAL_FORBIDDEN"); });
let fee: any, commissions: any[], payouts: any[], audits: any[], bonusPayouts: any[] = [], failAudit = false;
let locks = 0, rowLocks = 0;
const chain = (read: () => any[]) => {
 const result: any = { then: (resolve: any, reject: any) => Promise.resolve().then(read).then(resolve,reject) };
 for (const method of ["where","orderBy","limit","offset","groupBy"]) result[method] = () => result;
 result.for = (strength: string) => { if (strength === "update") rowLocks++; return result; }; return result;
};
mock.method(db,"select", (selection?: any) => ({ from: (table: any) => chain(() => {
 if (table === schema.usersTable) return [{ id: 1, role: "super_admin", isActive: true, branchId: null, managingAgentId: null, deletedAt: null }];
 if (table === schema.sessionsTable) return [{ userId: 1, expire: new Date(Date.now() + 60000), sess: { issued_at: Date.now(), user: { id: 1, role: "super_admin" } } }];
 if (table === schema.commissionsTable) return selection?.count ? [{count:commissions.length}] : commissions;
 if (table === schema.serviceFeesTable) return [fee];
 if (table === schema.staffCommissionPayoutsTable) return payouts;
 if (table === schema.settingsTable) return [{directStudentEnrollmentBonusRate:"100"}];
 if (table === schema.studentsTable) return [{id:7}];
 if (table === schema.staffCommissionsTable) return bonusPayouts;
 throw Error("UNEXPECTED_SELECT");
}) }));
mock.method(db,"execute", async () => { locks++; return []; });
mock.method(db,"update", () => ({ set: (updates: any) => ({where: () => ({ returning: async () => {fee={...fee,...updates};return [fee];} }) }) }));
mock.method(db,"insert", (table: any) => ({values: async (data: any) => {assert.equal(table,schema.auditLogsTable);if(failAudit)throw Error("AUDIT_FAIL");audits.push(data);} }));
mock.method(db,"transaction", async (callback: any) => {const snapshot={...fee},oldAudit=[...audits];try{return await callback(db);}catch(e){fee=snapshot;audits=oldAudit;throw e;} });
const {default: router}=await import("../src/routes/finance");
const app=express();app.use(express.json());app.use((req,_res,next)=>{(req as any).user={id:1,role:"super_admin",isActive:true};req.cookies={sid:"fee-fixture"};next();});app.use("/api",router);
app.use((_e: unknown,_q: express.Request,r: express.Response,_n: express.NextFunction)=>r.status(500).json({error:"fixture"}));
const server=app.listen(0,"127.0.0.1");await once(server,"listening");const port=(server.address() as any).port;
function request(method:string,path:string,body?:unknown):Promise<{status:number;data:any;bytes:Buffer}>{return new Promise((resolve,reject)=>{const data=body===undefined?undefined:JSON.stringify(body);const req=http.request({hostname:"127.0.0.1",port,method,path:"/api"+path,headers:{"Content-Type":"application/json",...(data?{"Content-Length":Buffer.byteLength(data)}:{})}},res=>{const chunks:Buffer[]=[];res.on("data",c=>chunks.push(c));res.on("end",()=>{const bytes=Buffer.concat(chunks);resolve({status:res.statusCode!,bytes,data:String(res.headers["content-type"]).includes("json")?JSON.parse(bytes.toString()):null});});});req.on("error",reject);if(data)req.write(data);req.end();});}
beforeEach(()=>{fee={id:1,totalAmount:"100.00",firstInstallmentAmount:"50.00",secondInstallmentAmount:"50.00",firstInstallmentPaidAt:null,secondInstallmentPaidAt:null,currency:"EUR",financeStatus:"confirmed",status:"pending"};commissions=[{id:1,universityName:"Fixture",status:"confirmed",currency:"EUR",staffCommissionCurrency:"USD",universityCommissionAmount:"100",universityCollected:"10",agentCommissionAmount:"0",subAgentCommissionAmount:"0",staffCommissionAmount:"20"}];payouts=[];bonusPayouts=[];audits=[];failAudit=false;locks=0;rowLocks=0;});
after(async()=>{await new Promise<void>(r=>server.close(()=>r()));await pool.end();mock.restoreAll();});
test("literal mixed-currency ledger preserves EUR100 and USD-20, without invented FX",()=>{const amounts=commissionNetByCurrency(commissions[0]);assert.deepEqual(amounts,{EUR:100,USD:-20});assert.equal(singleCurrencyAmount(amounts),null);});
test("same currency and legacy missing staff currency remain unchanged",()=>{assert.deepEqual(commissionNetByCurrency({...commissions[0],staffCommissionCurrency:"EUR"}),{EUR:80});assert.deepEqual(commissionNetByCurrency({...commissions[0],staffCommissionCurrency:null}),{EUR:80});});
test("actual finance summary includes cost-only and payout-only currency buckets",async()=>{payouts=[{currency:"GBP",total:"5"}];const r=await request("GET","/finance/summary");assert.equal(r.status,200);assert.equal(r.data.commissions.byCurrency.EUR.totalNetAgency,100);assert.equal(r.data.commissions.byCurrency.USD.totalNetAgency,-20);assert.equal(r.data.commissions.byCurrency.GBP.totalStaffPayouts,5);assert.equal(r.data.commissions.totalNetAgency,null);assert.deepEqual(r.data.commissions.totalNetAgencyByCurrency,{EUR:100,USD:-20});});
test("actual university summary keeps each net and staff payout denomination",async()=>{payouts=[{commissionId:1,currency:"USD",total:"5"}];const r=await request("GET","/finance/university-breakdown");assert.equal(r.status,200);assert.equal(r.data.breakdown[0].netIncome,null);assert.deepEqual(r.data.breakdown[0].netIncomeByCurrency,{EUR:100,USD:-20});assert.deepEqual(r.data.breakdown[0].staffPaidByCurrency,{USD:5});assert.equal(r.data.totalsByCurrency.EUR.totalNetIncome,100);assert.equal(r.data.totalsByCurrency.USD.totalNetIncome,-20);assert.equal(r.data.totalsByCurrency.USD.staffPayable,15);});
test("actual Excel commission and university exports keep labelled ledger values",async()=>{for(const path of ["/finance/export/commissions","/finance/export/university-breakdown"]){const r=await request("GET",path);assert.equal(r.status,200);const workbook=XLSX.read(r.bytes,{type:"buffer"});const rows:any[]=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);assert.equal(rows[0]["Net Income"],"EUR 100.00; USD -20.00");if(path.endsWith("university-breakdown")){const ledger:any[]=XLSX.utils.sheet_to_json(workbook.Sheets["Net by Currency"]);assert.equal(ledger.find(v=>v["Net Currency"]==="USD")["Net Income"],-20);}}});
test("uncollected odd-cent total atomically recomputes installments and audit",async()=>{const r=await request("PATCH","/service-fees/1",{totalAmount:"100.01"});assert.equal(r.status,200);assert.equal(fee.firstInstallmentAmount,"50.01");assert.equal(fee.secondInstallmentAmount,"50.00");assert.equal(audits.length,1);assert.equal(locks,1);assert.equal(rowLocks,1);});
test("collected total/currency/installment cannot be rewritten or hidden by clearing markers",async()=>{fee.firstInstallmentPaidAt=new Date();for(const body of [{totalAmount:90},{currency:"USD"},{firstInstallmentAmount:40},{firstInstallmentPaidAt:null,totalAmount:90}]){const r=await request("PATCH","/service-fees/1",body);assert.equal(r.status,409);assert.equal(fee.totalAmount,"100.00");assert.equal(audits.length,0);}});
test("same request cannot record collection and reprice total",async()=>{const r=await request("PATCH","/service-fees/1",{totalAmount:120,firstInstallmentPaidAt:"2026-12-04"});assert.equal(r.status,409);assert.equal(fee.firstInstallmentPaidAt,null);});
test("invalid or sub-cent total denied without writes",async()=>{for(const totalAmount of [0,-1,1.001,"12oops",null,""]){assert.equal((await request("PATCH","/service-fees/1",{totalAmount})).status,400);assert.equal(fee.totalAmount,"100.00");assert.equal(audits.length,0);}});
test("unchanged historical zero fee permits a full-form note edit without repricing", async () => {
  for (const paid of [false, true]) {
    fee = { ...fee, totalAmount: "0.00", firstInstallmentAmount: "0.00", secondInstallmentAmount: "0.00",
      firstInstallmentPaidAt: paid ? new Date("2026-12-01T00:00:00Z") : null };
    const result = await request("PATCH", "/service-fees/1", { totalAmount: "0", firstInstallmentAmount: "0", secondInstallmentAmount: "0", currency: "EUR", notes: "Retain historic zero" });
    assert.equal(result.status, 200);
    assert.equal(fee.totalAmount, "0.00");
    assert.equal(fee.firstInstallmentAmount, "0.00");
    assert.equal(fee.secondInstallmentAmount, "0.00");
    assert.equal(Boolean(fee.firstInstallmentPaidAt), paid);
    assert.equal(fee.notes, "Retain historic zero");
  }
});
test("audit failure rolls schedule and total back",async()=>{failAudit=true;assert.equal((await request("PATCH","/service-fees/1",{totalAmount:101})).status,500);assert.equal(fee.totalAmount,"100.00");assert.equal(fee.firstInstallmentAmount,"50.00");});

test("bonus actual payments keep foreign currency and do not invent pending FX",async()=>{bonusPayouts=[{currency:"EUR",total:"20"},{currency:"USD",total:"5"}];const r=await request("GET","/finance/staff-bonuses");assert.equal(r.status,200);assert.deepEqual(r.data.paidByCurrency,{EUR:20,USD:5});assert.equal(r.data.totalPaid,null);assert.equal(r.data.totalPending,null);assert.equal(r.data.denominationReviewRequired,true);});
test("zero second installment on one-cent total can be preserved",async()=>{fee.totalAmount="0.01";fee.firstInstallmentAmount="0.01";fee.secondInstallmentAmount="0.00";assert.equal((await request("PATCH","/service-fees/1",{firstInstallmentAmount:"0.01",secondInstallmentAmount:"0.00"})).status,200);});

test("currency requires string input, never coerces boolean/object to a code",async()=>{for(const currency of [false,true,{},null,123]){assert.equal((await request("PATCH","/service-fees/1",{currency})).status,400);assert.equal(fee.currency,"EUR");}});

test("gross footer buckets preserve potential and confirmed amounts separately from actual net",async()=>{commissions[0].programFee="1000";commissions.push({...commissions[0],id:2,status:"potential",currency:"GBP",staffCommissionCurrency:"EUR",universityCommissionAmount:"30",agentCommissionAmount:"2",subAgentCommissionAmount:"1",staffCommissionAmount:"4",programFee:"300"});const r=await request("GET","/commissions");assert.equal(r.status,200);assert.equal(r.data.summary.byCurrency.EUR.allUniversityCommission,100);assert.equal(r.data.summary.byCurrency.GBP.allUniversityCommission,30);assert.equal(r.data.summary.byCurrency.GBP.allProgramFees,300);assert.equal(r.data.summary.byCurrency.GBP.allAgentCommission,2);assert.equal(r.data.summary.byCurrency.GBP.allSubAgentCommission,1);assert.equal(r.data.summary.byCurrency.EUR.allStaffCommission,4);assert.equal(r.data.summary.byCurrency.GBP.totalNetAgency,0);});
