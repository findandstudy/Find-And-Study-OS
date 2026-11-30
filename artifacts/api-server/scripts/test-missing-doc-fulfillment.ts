import {test,mock,after} from "node:test";
import assert from "node:assert/strict";
import {PgDialect} from "drizzle-orm/pg-core";
process.env.DATABASE_URL="postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local";
const {db,pool,applicationStageDocumentsTable:notes,applicationsTable:apps,pipelineStagesTable:stages}=await import("@workspace/db");
mock.method(pool,"query",()=>{throw Error("REAL_DB_FORBIDDEN")});mock.method(pool,"connect",()=>{throw Error("REAL_DB_FORBIDDEN")});
const dialect=new PgDialect(),updates:Array<{data:any;query:any}>=[],errors:unknown[]=[],locks:unknown[]=[];
mock.method(console,"error",(...args)=>errors.push(args));
mock.method(db,"transaction",async(fn:any)=>fn(db));
mock.method(db,"execute",async(q:any)=>{locks.push(dialect.sqlToQuery(q));return {rows:[]}});
mock.method(db,"select",(fields:any)=>({from:(table:any)=>({where:(where:any)=>{const q=dialect.sqlToQuery(where);let rows:any[]=[];if(table===notes&&fields.fileName)rows=[{id:11,stage:"final_acceptance",fileName:"passport",actionTargetStageKey:null},{id:12,stage:"final_acceptance",fileName:"passport",actionTargetStageKey:null},{id:13,stage:"final_acceptance",fileName:"transcript",actionTargetStageKey:null}];else if(table===apps)rows=[{stage:"inquiry"}];else if(table!==notes&&table!==stages)throw Error("UNEXPECTED_TABLE");const p=Promise.resolve(rows);return Object.assign(p,{limit:()=>p});}})}));
mock.method(db,"update",(table:any)=>{assert.equal(table,notes);return {set:(data:any)=>({where:async(where:any)=>updates.push({data,query:dialect.sqlToQuery(where)})})};});
const {handleMissingDocFulfillment}=await import("../src/lib/missingDocsFulfillment");
test("catalog matching uses bound scalar IN lists, preserves scope and records current response without approval",async()=>{
 await handleMissingDocFulfillment(7,"passport",15,43);
 assert.deepEqual(errors,[]);assert.equal(locks.length,1);const fulfilled=updates.find(v=>v.data.fulfilledAt);assert.ok(fulfilled);assert.deepEqual(fulfilled.query.params,[11,12]);assert.ok(!fulfilled.query.sql.includes("ANY"));assert.equal(fulfilled.data.respondedDocumentId,43);assert.ok(!("status" in fulfilled.data));
 const custom=updates.find(v=>!v.data.fulfilledAt);assert.ok(custom);assert.ok(custom.query.params.includes(7)&&custom.query.params.includes("final_acceptance"));assert.ok(!custom.query.sql.includes("ANY"));
});
after(async()=>{await pool.end();mock.restoreAll();});
