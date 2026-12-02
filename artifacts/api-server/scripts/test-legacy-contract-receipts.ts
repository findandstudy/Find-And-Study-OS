import assert from "node:assert/strict";
import test,{mock,beforeEach,after} from "node:test";
import { createHash } from "node:crypto";
process.env.DATABASE_URL="postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local";
const {pool}=await import("@workspace/db");
const {readLegacyContractDeliveryStatus}=await import("../src/lib/legacyContractDeliveryStatus");
const bytes=Buffer.from("%PDF-1.7 TEST\n%%EOF");
let present=true,row:any,queries=0;
mock.method(pool,"connect",()=>{throw Error("REAL_DATABASE_FORBIDDEN");});
mock.method(pool,"query",async(sql:string,args?:unknown[])=>{
  queries++;assert.doesNotMatch(sql,/\b(UPDATE|INSERT|DELETE|ALTER|DROP)\b/i);
  if(sql.includes("to_regclass"))return{rows:[{present}]};
  assert.match(sql,/ss\.revoked_at IS NULL/);assert.match(sql,/ss\.id=sc.signing_session_id/);assert.match(sql,/sc.agent_id=\$2/);
  assert.match(sql,/d.accepted_at>=sc.signed_at/);
  return{rows:args?.[0]===72&&(args[1]===7||args[1]===null)?[row]:[]};
});
beforeEach(()=>{process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED="true";present=true;queries=0;
  row={state:"accepted",accepted_at:new Date(),accepted_proven:true,pdf_object_key:"/objects/signed-contracts/TEST.pdf",pdf_sha256:createHash("sha256").update(bytes).digest("hex"),message_id:"<TEST@example.invalid>",receipt:{responseSha256:"a".repeat(64)}};
});
after(async()=>{delete process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED;mock.restoreAll();await pool.end();});
test("legacy reader is opt-in and optional table absence is harmless",async()=>{
  delete process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED;
  assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"unconfirmed");assert.equal(queries,0);
  process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED="true";present=false;
  assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"unconfirmed");
});
test("accepted legacy receipt requires scoped identity and exact stored PDF hash",async()=>{
  assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"sent");
  assert.equal((await readLegacyContractDeliveryStatus(72,8,async()=>bytes)).state,"unconfirmed");
  assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>Buffer.from("%PDF-different"))).state,"unconfirmed");
});
test("missing or inconsistent acceptance evidence cannot become sent",async()=>{
  for(const patch of [{accepted_proven:false},{receipt:{}},{message_id:"invalid"},{accepted_at:null},{pdf_sha256:"bad"}]){
    const base={...row};Object.assign(row,patch);assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"unconfirmed");row=base;
  }
});
test("pending, rejection and ambiguous outcomes are preserved without any writes",async()=>{
  for(const state of ["waiting_pdf","preparing","ready","sending"]){row.state=state;assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"pending");}
  for(const state of ["rejected","ambiguous","failed"]){row.state=state;assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"attention");}
  row.state="unexpected";assert.equal((await readLegacyContractDeliveryStatus(72,7,async()=>bytes)).state,"unconfirmed");
});
