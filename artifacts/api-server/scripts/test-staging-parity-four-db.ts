import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import http from "node:http";
import express from "express";
import { eq } from "drizzle-orm";
import { db, pool, usersTable, studentsTable, applicationsTable, documentsTable, applicationStageDocumentsTable } from "@workspace/db";
import applicationRouter from "../src/routes/applications";
import settingsRouter from "../src/routes/settings";

const target = new URL(process.env.DATABASE_URL || "postgresql://invalid/");
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.port, "5433");
assert.equal(target.pathname, "/fasos_apply_local");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
let server: http.Server, userId: number, studentId: number, applicationId: number;
let role: string | undefined = "super_admin";
const fixture = `parity_four_${Date.now()}`;
before(async () => {
  [ { id: userId } ] = await db.insert(usersTable).values({ email: `${fixture}@example.test`, role: "super_admin", isActive: true }).returning({id:usersTable.id});
  [ { id: studentId } ] = await db.insert(studentsTable).values({ firstName:"Parity", lastName:"Fixture", userId }).returning({id:studentsTable.id});
  [ { id: applicationId } ] = await db.insert(applicationsTable).values({studentId,stage:"missing_docs"}).returning({id:applicationsTable.id});
  const app=express();app.use(express.json());
  app.use((req,_res,next)=>{if(role)(req as any).user={id:userId,role,isActive:true};next();});
  app.use('/api',applicationRouter,settingsRouter);
  server=app.listen(0,'127.0.0.1'); await new Promise<void>(resolve=>server.once('listening',resolve));
});
after(async()=>{
  if(server)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  if(applicationId)await db.delete(applicationStageDocumentsTable).where(eq(applicationStageDocumentsTable.applicationId,applicationId));
  if(studentId)await db.delete(documentsTable).where(eq(documentsTable.studentId,studentId));
  if(applicationId)await db.delete(applicationsTable).where(eq(applicationsTable.id,applicationId));
  if(studentId)await db.delete(studentsTable).where(eq(studentsTable.id,studentId));
  if(userId)await db.delete(usersTable).where(eq(usersTable.id,userId));
  await pool.end();
});
async function request(path:string,method='GET',body?:object){
 const addr=server.address();assert.ok(addr&&typeof addr!=='string');
 const response=await fetch(`http://127.0.0.1:${addr.port}/api${path}`,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
 return {status:response.status,body:await response.json() as any};
}
async function counts(){const response=await request(`/applications?studentId=${studentId}&includeFacets=0&includeTotals=0`);assert.equal(response.status,200);const row=response.body.data.find((x:any)=>x.id===applicationId);assert.ok(row);assert.equal(row.stage,'missing_docs');return [row.currentStageMissingRequestCount,row.currentStageRespondedRequestCount,row.studentDocumentCount,row.studentPendingDocumentCount];}
test('actual list query counts open vs responded, ignores fulfilled/wrong-stage/deleted files and never advances stage',async()=>{
 assert.deepEqual(await counts(),[0,0,0,0]);
 await db.insert(documentsTable).values([{studentId,name:'Fixture',type:'passport',status:'pending'},{studentId,name:'Deleted',type:'passport',status:'pending',deletedAt:new Date()}]);
 await db.insert(applicationStageDocumentsTable).values([
  {applicationId,stage:'missing_docs',fileName:'Open',uploadedBy:userId,uploadedByRole:'super_admin',isMissingDocNote:true},
  {applicationId,stage:'missing_docs',fileName:'Responded',uploadedBy:userId,uploadedByRole:'super_admin',isMissingDocNote:true,respondedAt:new Date()},
  {applicationId,stage:'missing_docs',fileName:'Fulfilled',uploadedBy:userId,uploadedByRole:'super_admin',isMissingDocNote:true,fulfilledAt:new Date()},
  {applicationId,stage:'submitted',fileName:'Other stage',uploadedBy:userId,uploadedByRole:'super_admin',isMissingDocNote:true},
 ]);
 assert.deepEqual(await counts(),[2,1,1,1]);
 await db.update(documentsTable).set({status:'approved'}).where(eq(documentsTable.studentId,studentId));
 assert.deepEqual(await counts(),[2,1,1,0]);
});
test('global API writes remain denied for admin/manager/staff/agent/student and unauthenticated callers',async()=>{
 for(const candidate of ['admin','manager','staff','agent','student',undefined]){role=candidate;const r=await request('/settings','PATCH',{companyName:'MUST NOT BE SAVED'});assert.equal(r.status,candidate?403:401,candidate);}
 role='super_admin';
});
