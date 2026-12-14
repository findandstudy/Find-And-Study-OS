import { after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  applicationsTable, auditLogsTable, branchesTable,
  db,
  documentsTable,
  leadsTable,
  studentsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import auditRouter from "../src/routes/audit.js";


import { fixtureSession } from "./privileged-write-fixture";
import { authMiddleware } from "../src/middlewares/authMiddleware";
import cookieParser from "cookie-parser";
import { before } from "node:test";
let session: Awaited<ReturnType<typeof fixtureSession>>;
import { randomUUID } from "node:crypto";
const app = express();
app.use(cookieParser());
app.use(authMiddleware);
app.use("/api", auditRouter);
let colleague: typeof session;
let cleanup = async () => {};
before(async () => {
  const admin = await fixtureSession();
  const [branch] = await db.insert(branchesTable).values({ name: "Audit " + randomUUID() }).returning();
  const staff = await db.insert(usersTable).values([0,1].map(() => ({
    email: randomUUID()+"@example.invalid", isActive:true, role:"staff", branchId:branch.id, emailVerified:true,
  }))).returning({id:usersTable.id,role:usersTable.role});
  session = await fixtureSession(staff[0]);
  colleague = await fixtureSession(staff[1]);
  const leads = await db.insert(leadsTable).values([staff[0].id,admin.user.id].map(assignedToId => ({
    firstName:"Synthetic", lastName:"Dashboard", assignedToId, branchId:branch.id,
  }))).returning({id:leadsTable.id});
  await db.insert(auditLogsTable).values(leads.map(lead => ({
    userId:admin.user.id, resource:"lead", action:"create_lead", resourceId:lead.id,
  })));
  cleanup = async () => {
    await db.delete(auditLogsTable).where(eq(auditLogsTable.userId,admin.user.id));
    await db.delete(leadsTable).where(inArray(leadsTable.id,leads.map(row=>row.id)));
    await session.close();
    await colleague.close();
    await db.delete(usersTable).where(inArray(usersTable.id,staff.map(row=>row.id)));
    await db.delete(branchesTable).where(eq(branchesTable.id,branch.id));
    await admin.close();
  };
});
after(() => cleanup());

async function request(path: string, actor = session): Promise<{ status: number; body: any }> {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`,{headers:{cookie:"sid="+actor.cookies.sid}});
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function eventBelongsToStaff(event: any, userId: number): Promise<boolean> {
  if (event.resource === "lead") {
    const [row] = await db.select({ assignedToId: leadsTable.assignedToId })
      .from(leadsTable)
      .where(and(eq(leadsTable.id, event.resourceId), isNull(leadsTable.deletedAt)));
    return row?.assignedToId === userId;
  }
  if (event.resource === "student") {
    const [row] = await db.select({ assignedToId: studentsTable.assignedToId })
      .from(studentsTable)
      .where(and(eq(studentsTable.id, event.resourceId), isNull(studentsTable.deletedAt)));
    return row?.assignedToId === userId;
  }
  if (event.resource === "application") {
    const [row] = await db.select({ assignedToId: applicationsTable.assignedToId })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.id, event.resourceId), isNull(applicationsTable.deletedAt)));
    return row?.assignedToId === userId;
  }
  if (event.resource === "document") {
    const [document] = await db.select({
      studentId: documentsTable.studentId,
      leadId: documentsTable.leadId,
      applicationId: documentsTable.applicationId,
    }).from(documentsTable).where(and(
      eq(documentsTable.id, event.resourceId),
      isNull(documentsTable.deletedAt),
    ));
    if (!document) return false;

    const ownershipChecks: Promise<boolean>[] = [];
    if (document.studentId) ownershipChecks.push(
      db.select({ assignedToId: studentsTable.assignedToId }).from(studentsTable)
        .where(and(eq(studentsTable.id, document.studentId), isNull(studentsTable.deletedAt)))
        .then(([row]) => row?.assignedToId === userId),
    );
    if (document.leadId) ownershipChecks.push(
      db.select({ assignedToId: leadsTable.assignedToId }).from(leadsTable)
        .where(and(eq(leadsTable.id, document.leadId), isNull(leadsTable.deletedAt)))
        .then(([row]) => row?.assignedToId === userId),
    );
    if (document.applicationId) ownershipChecks.push(
      db.select({ assignedToId: applicationsTable.assignedToId }).from(applicationsTable)
        .where(and(eq(applicationsTable.id, document.applicationId), isNull(applicationsTable.deletedAt)))
        .then(([row]) => row?.assignedToId === userId),
    );
    return (await Promise.all(ownershipChecks)).some(Boolean);
  }
  return false;
}

test("staff dashboard audit returns only events for records assigned to that staff user", async () => {
  const selected = session.user;
  const response = await request("/api/audit/dashboard?limit=20");
  assert.equal(response.body.data?.length, 1);
  assert.equal(response.status, 200);
  assert.ok(response.body.data.length <= 20);
  for (const event of response.body.data) {
    assert.equal(
      await eventBelongsToStaff(event, selected.id),
      true,
      `Leaked out-of-scope event ${event.resource}#${event.resourceId}`,
    );
  }
});

test("staff identity with no assignments receives an empty feed and cannot access global audit", async () => {
  const dashboard = await request("/api/audit/dashboard?limit=20", colleague);
  assert.equal(dashboard.status, 200);
  assert.deepEqual(dashboard.body.data, []);

  const globalAudit = await request("/api/audit?limit=20&page=1", colleague);
  assert.equal(globalAudit.status, 403);
});

after(async () => { await (await import("@workspace/db")).pool.end(); });
