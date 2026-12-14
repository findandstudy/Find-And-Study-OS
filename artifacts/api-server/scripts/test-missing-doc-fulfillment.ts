import {test,mock,after} from "node:test";
import assert from "node:assert/strict";
import {PgDialect} from "drizzle-orm/pg-core";
process.env.DATABASE_URL="postgres://fixture:fixture@127.0.0.1:1/fasos_apply_local";
const {db,pool,applicationStageDocumentsTable:notes,applicationsTable:apps,documentsTable:docs,
  applicationPassportRenewalsTable:renewals,auditLogsTable:audit}=await import("@workspace/db");
mock.method(pool,"query",()=>{throw Error("REAL_DB_FORBIDDEN")});
mock.method(pool,"connect",()=>{throw Error("REAL_DB_FORBIDDEN")});
const dialect = new PgDialect();
const {handleMissingDocFulfillment}=await import("../src/lib/missingDocsFulfillment");

for (const approved of [false,true]) {
  test("only the locked approved document can fulfill matching requests, approved="+approved,async()=>{
    const updates:Array<{data:any;query:any}>=[],audits:any[]=[];
    const tx={
      select:(fields:any)=>({from:(table:any)=>({where:(where:any)=>{
        const query=dialect.sqlToQuery(where);
        let rows:any[]=[];
        if(table===apps) rows=[{stage:"inquiry",branchId:4}];
        else if(table===docs) {
          assert.match(query.sql,/deleted_at.*is null/i);
          assert.match(query.sql,/reviewed_by/);
          for(const p of [7,15,43,29,"approved"]) assert.ok(query.params.includes(p));
          rows=approved?[{type:"passport"}]:[];
        } else if(table===notes&&fields.fileName) {
          assert.ok(query.params.includes(7));
          rows=[11,12,13,14,15].map(id=>({id,stage:"final_acceptance",fileName:id===13?"transcript":"passport",
            actionTargetStageKey:null,isCustom:id===14,response:id===15?1000:null}));
        } else if(table===notes) rows=[{id:13}];
        else assert.equal(table,renewals);
        const result=Promise.resolve(rows);
        return Object.assign(result,{limit:()=>result,orderBy:()=>result,for:()=>result});
      }})}),
      update:(table:any)=>{assert.equal(table,notes);return {set:(data:any)=>({where:async(where:any)=>updates.push({data,query:dialect.sqlToQuery(where)})})};},
      insert:(table:any)=>{assert.equal(table,audit);return {values:async(data:any)=>audits.push(data)};},
    };
    await handleMissingDocFulfillment(tx as any,7,29,43,15);
    assert.equal(updates.length,Number(approved));assert.equal(audits.length,Number(approved));
    if (!approved) return;
    const [fulfilled]=updates;
    assert.deepEqual(fulfilled.query.params,[7,11,12]);assert.ok(!fulfilled.query.sql.includes("ANY"));
    assert.ok(fulfilled.data.fulfilledAt);assert.equal(fulfilled.data.respondedDocumentId,43);assert.ok(!("status" in fulfilled.data));
    assert.equal(audits[0].userId,15);assert.equal(audits[0].resourceId,7);
  });
}
after(async()=>{await pool.end();mock.restoreAll();});
