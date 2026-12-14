/**
 * An expired passport may start a journey, but must hold the application
 * before any university submission. Only run on disposable staging data.
 */
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import http from "http";
import express, { type Express } from "express";
import { eq, sql } from "drizzle-orm";
import {
  db, usersTable, branchesTable, leadsTable, studentsTable, countriesTable, applicationsTable, portalSubmissionsTable,
  applicationPassportRenewalsTable as holds, applicationPassportRenewalDeliveriesTable as deliveries,
} from "@workspace/db";

before(async () => {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  const identity = await db.execute(sql`SELECT current_database() AS db, current_user AS actor, inet_server_port() AS port`);
  assert.deepEqual(identity.rows[0], {db:"fasos_apply_local",actor:"fas_migrator",port:5433});
  const [branch] = await db.insert(branchesTable).values({name:"Intake " + RUN_ID}).returning();
  process.env.PUBLIC_INTAKE_BRANCH_ID = String(branch.id);
  await db.insert(countriesTable).values({ name: "Türkiye", code: "TR" }).onConflictDoNothing();
});

import publicApplyRouter from "../src/routes/public-apply.js";

after(() => {
  setImmediate(() => process.exit(process.exitCode ?? 0));
});

const RUN_ID = `pa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

function buildApp(): Express {
  const app = express();
  app.use("/api", publicApplyRouter);
  return app;
}

const app = buildApp();

function apiReq(path: string, body: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      const payload = JSON.stringify(body);
      const reqq = http.request(
        {
          hostname: "127.0.0.1",
          port: addr.port,
          path,
          method: "POST",
          headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; }
            if (!res.headers["cache-control"]?.includes("no-store")) {
              reject(new Error("Intake responses must not be cached"));
              return;
            }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      reqq.on("error", (e) => { server.close(); reject(e); });
      reqq.write(payload);
      reqq.end();
    });
  });
}

function basePayload(emailTag: string, passportExpiry: string | undefined) {
  return {
    firstName: "Testcase",
    lastName: "Passport",
    motherName: "Mother",
    fatherName: "Father",
    email: `${RUN_ID}.${emailTag}@example.test`,
    phone: "+905551112233",
    nationality: "TR",
    applicationSubmissionKey: randomUUID(),
    universityName: "Test University",
    programName: "Test Degree",
    gender: "male",
    ...(passportExpiry !== undefined ? { passportExpiry } : {}),
  };
}

async function checkHold(tag: string, expiry: string, reason: "expired" | "needs_review") {
  const payload = {
    ...basePayload(tag, expiry),
    ...(reason === "needs_review" ? { passportNumber: "T12345678" } : {}),
  };
  const result = await apiReq("/api/public/apply", payload);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.status, "missing_documents");
  assert.deepEqual(result.body.missing, ["passport"]);
  assert.equal(result.body.passportRenewal, reason);
  const id = result.body.applicationId;
  assert.ok(Number.isSafeInteger(id));
  const replay = await apiReq("/api/public/apply", payload);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.applicationId, id);
  assert.equal(replay.body.passportRenewal, reason);
  const students = await db.select().from(studentsTable).where(eq(studentsTable.email, payload.email));
  assert.equal(students.length, 1);
  const applications = await db.select().from(applicationsTable).where(eq(applicationsTable.studentId, students[0].id));
  assert.equal(applications.length, 1);
  assert.equal(applications[0].id, id);
  assert.equal(applications[0].stage, "missing_docs");
  const [hold] = await db.select().from(holds).where(eq(holds.applicationId, id));
  assert.equal(hold.reason, reason);
  assert.equal(hold.resolvedAt, null);
  assert.deepEqual(hold.channelConsent, { email: false, whatsapp: false });
  assert.deepEqual(await db.select().from(deliveries).where(eq(deliveries.applicationId, id)), []);
  assert.deepEqual(await db.select().from(portalSubmissionsTable).where(eq(portalSubmissionsTable.applicationId, id)), []);
}

test("PA-1 expired passport (ISO) holds exactly one application", () => checkHold("pa1", "2020-01-01", "expired"));
test("PA-2 expired passport (DD.MM.YYYY) holds exactly one application", () => checkHold("pa2", "01.01.2020", "expired"));

test("PA-3 valid future expiry does not create a renewal hold", async () => {
  const input = basePayload("pa3", "2099-12-31");
  const result = await apiReq("/api/public/apply", input);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.passportRenewal, undefined);
  const [student] = await db.select().from(studentsTable).where(eq(studentsTable.email, input.email));
  const [application] = await db.select().from(applicationsTable).where(eq(applicationsTable.studentId, student.id));
  assert.deepEqual(await db.select().from(holds).where(eq(holds.applicationId, application.id)), []);
});

test("PA-4 supplied passport with unreadable expiry waits for review", () => checkHold("pa4", "garbage", "needs_review"));

test("PA-5 invalid nationality creates no partial student record", async () => {
  const input = { ...basePayload("pa5", "2020-01-01"), nationality: "not-a-country" };
  const result = await apiReq("/api/public/apply", input);
  assert.equal(result.status, 422);
  assert.equal(result.body.code, "NATIONALITY_REQUIRED");
  assert.deepEqual(await db.select().from(studentsTable).where(eq(studentsTable.email, input.email)), []);
});

const apply = (body:unknown) => apiReq("/api/public/apply", body);
const matches = (email:string) => db.select({id:usersTable.id}).from(usersTable).where(eq(usersTable.email,email));

test("the form does not distinguish mixed-case staff, archived and unlinked journeys or let the client impersonate the document fixture", async () => {
  const staff = basePayload("staff", undefined);
  const archived = basePayload("archived", undefined);
  const orphan = basePayload("unlinked", undefined);
  await db.insert(usersTable).values({email:staff.email.toUpperCase(),role:"staff"});
  const [old,active] = await db.insert(studentsTable).values([
    {firstName:"Original",lastName:"Archived",email:archived.email,deletedAt:new Date()},
    {firstName:"Original",lastName:"Own",email:orphan.email.toUpperCase()},
  ]).returning();
  const denied = await apply(staff);
  assert.equal(denied.status,409);
  assert.equal(denied.body.code,"ACCOUNT_CONFLICT");
  assert.deepEqual(await apply(archived),denied);
  assert.deepEqual(await apply({...orphan, studentId:active.id, documentReuseFixture:{studentId:active.id,email:orphan.email}}),denied);
  for (const target of [old,active]) {
    assert.deepEqual(await db.select().from(applicationsTable).where(eq(applicationsTable.studentId,target.id)), []);
  }
  for (const target of [staff,archived,orphan]) assert.deepEqual(await matches(target.email),[]);
  assert.equal((await apply({...staff,email:[staff.email]})).status,400);
});

test("two web submissions sharing a passport create one journey, even under different emails", async () => {
  const one = {...basePayload("samea","2099-12-31"), passportNumber:"QA320019"};
  const two = {...basePayload("sameb","2099-12-31"), passportNumber:"qa320019"};
  const results = await Promise.all([apply(one),apply(two)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409],JSON.stringify(results));
  assert.equal(results.find(r=>r.status===409)!.body.code,"ACCOUNT_CONFLICT");
  assert.equal((await matches(one.email)).length+(await matches(two.email)).length,1);
});

test("a simultaneous replay of the same renewal is idempotent, a changed submission is rejected", async () => {
  const input = basePayload("parallel","2020-01-01");
  const replies = await Promise.all([apply(input),apply(input)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,201],JSON.stringify(replies));
  assert.equal(replies[0].body.applicationId,replies[1].body.applicationId);
  assert.equal((await apply({...input,firstName:"Different"})).body.code,"APPLICATION_SUBMISSION_CONFLICT");
});

test("the public form cannot use a converted lead or copy a different branch's assignee", async () => {
  const current = Number(process.env.PUBLIC_INTAKE_BRANCH_ID);
  const [other] = await db.insert(branchesTable).values({name:"Other " + RUN_ID}).returning();
  const [foreign] = await db.insert(usersTable).values({role:"staff",branchId:other.id}).returning();
  for (const variant of ["converted","assignee","origin","missing"] as const) {
    const input = basePayload(variant,undefined);
    const [lead] = await db.insert(leadsTable).values({
      firstName:"Existing",lastName:"Lead",email:input.email,source:"website",
      branchId:variant==="missing"?null:current,
      assignedToId:variant==="assignee"?foreign.id:null,
      status:variant==="converted"?"converted":"new",
      originType:variant==="origin"?"agent":"direct",
    }).returning();
    assert.equal((await apply(input)).status,variant==="missing"?422:409);
    assert.deepEqual(await matches(input.email),[]);
    const [unchanged] = await db.select().from(leadsTable).where(eq(leadsTable.id,lead.id));
    assert.deepEqual(unchanged,lead);
  }
});

test("a direct lead retains its own branch and ignores an unrelated lead ID from the form",async()=>{
  const input=basePayload("direct","2099-12-31");
  const [branch] = await db.insert(branchesTable).values({name:"Destination "+RUN_ID}).returning();
  const [lead,other] = await db.insert(leadsTable).values([
    {firstName:"Direct",lastName:"Lead",email:input.email,source:"website",branchId:branch.id},
    {firstName:"Other",lastName:"Lead",email:input.email,source:"embed:fixture",branchId:Number(process.env.PUBLIC_INTAKE_BRANCH_ID)},
  ]).returning();
  const result=await apply({...input,leadId:other.id,branchId:other.branchId,role:"admin"});
  assert.equal(result.status,201,JSON.stringify(result.body));
  const [student]=await db.select().from(studentsTable).where(eq(studentsTable.email,input.email));
  const [application]=await db.select().from(applicationsTable).where(eq(applicationsTable.studentId,student.id));
  assert.equal(student.branchId,branch.id);
  assert.equal(application.branchId,branch.id);
  assert.equal(application.leadId,lead.id);
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id,student.userId!));
  assert.equal(user.role,"student");
  assert.equal(user.isActive,false);
  const [converted]=await db.select().from(leadsTable).where(eq(leadsTable.id,lead.id));
  assert.equal(converted.convertedStudentId,student.id);
  assert.deepEqual(await db.select().from(leadsTable).where(eq(leadsTable.id,other.id)),[other]);
});

test("a rejected conversion rolls back the new account, student and application", async () => {
  const input = basePayload("rollback","2099-12-31");
  const [lead] = await db.insert(leadsTable).values({
    firstName:"Unchanged",lastName:"Lead",email:input.email,source:"website",
    branchId:Number(process.env.PUBLIC_INTAKE_BRANCH_ID),
  }).returning();
  assert.ok(Number.isSafeInteger(lead.id) && lead.id > 0);
  // Inject one failure on the synthetic lead, exclusively on the disposable DB.
  const key = sql.identifier("pa_conversion_" + lead.id);
  await db.execute(sql`ALTER TABLE leads ADD CONSTRAINT ${key} CHECK (id <> ${sql.raw(String(lead.id))} OR converted_student_id IS NULL) NOT VALID`);
  try {
    const result = await apply(input);
    assert.equal(result.status,500);
    assert.deepEqual(await matches(input.email),[]);
    assert.deepEqual(await db.select().from(studentsTable).where(eq(studentsTable.email,input.email)),[]);
    assert.deepEqual(await db.select().from(applicationsTable).where(eq(applicationsTable.leadId,lead.id)),[]);
    assert.deepEqual(await db.select().from(leadsTable).where(eq(leadsTable.id,lead.id)),[lead]);
  } finally {
    await db.execute(sql`ALTER TABLE leads DROP CONSTRAINT ${key}`);
  }
});
