/**
 * An expired passport may start a journey, but must hold the application
 * before any university submission. Only run on disposable staging data.
 */
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import http from "http";
import express, { type Express } from "express";
import { eq } from "drizzle-orm";
import {
  db, studentsTable, countriesTable, applicationsTable, portalSubmissionsTable,
  applicationPassportRenewalsTable as holds, applicationPassportRenewalDeliveriesTable as deliveries,
} from "@workspace/db";

before(async () => {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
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
