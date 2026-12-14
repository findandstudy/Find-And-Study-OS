import assert from "node:assert/strict";
import test, { after } from "node:test";
import { and, count, eq } from "drizzle-orm";
import {
  agentsTable,
  agentBranchesTable,
  applicationsTable,
  branchesTable,
  db,
  pool,
  portalLifecycleObservationsTable,
  portalSubmissionsTable,
  studentsTable,
} from "@workspace/db";
import { syncVerifiedPortalApplicationNumber } from "../src/lib/portalApplicationReferenceSync";
import { normalizePortalLifecycleObservation } from "../src/lib/portalLifecycleObservation";
import { capturePortalStatusLease, recordPortalLifecycleObservation } from "../src/lib/portalLifecycleObservationStore";

after(async () => {
  await pool.end();
});

test("portal lifecycle observations deduplicate and stay bound to the submission application", async () => {
  const [office] = await db.insert(branchesTable).values({ name: `Portal 0 ${Date.now()}` }).returning();
  const [student] = await db
    .insert(studentsTable)
    .values({ branchId: office.id, firstName: "Lifecycle", lastName: "Fixture" })
    .returning({ id: studentsTable.id });
  assert.ok(student);

  try {
    const applications = await db
      .insert(applicationsTable)
      .values([
        { branchId: office.id, studentId: student.id, stage: "submitted" },
        { branchId: office.id, studentId: student.id, stage: "submitted" },
      ])
      .returning({ id: applicationsTable.id });
    assert.equal(applications.length, 2);

    const [submission] = await db
      .insert(portalSubmissionsTable)
      .values({
        applicationId: applications[0]!.id,
        studentId: student.id,
        universityKey: "lifecycle-fixture",
        universityName: "Lifecycle Fixture",
        adapterKey: "lifecycle-fixture",
        status: "submitted",
        externalRef: "lifecycle-ref",
        statusCheckLockedBy: "test-worker",
        statusCheckLockedAt: new Date(),
      })
      .returning();
    const lease = await capturePortalStatusLease({
      ...submission, adapterKey: submission.adapterKey!, externalRef: submission.externalRef!, workerId: "test-worker",
    });
    assert.ok(submission);

    const normalized = normalizePortalLifecycleObservation({
      submissionId: submission.id,
      applicationId: applications[0]!.id,
      adapterKey: "lifecycle-fixture",
      observedAt: new Date("2026-09-04T12:00:00.000Z"),
      result: {
        status: "Missing Documents",
        verifiedApplicationNumber: {
          value: "TEST-386", source: "matched_application_row", targetBound: true, identityBound: true, uniqueMatch: true,
        },
        identityProof: {
          source: "matched_application_row",
          sourceLabel: "Exact application row",
          identityBound: true,
          targetBound: true,
          uniqueMatch: true,
        },
        missingDocuments: [{ code: "passport", label: "Passport Copy" }],
      },
    });
    const results = await Promise.all([recordPortalLifecycleObservation(normalized, lease), recordPortalLifecycleObservation(normalized, lease)]);
    const [first, duplicate] = results.sort((a,b) => Number(b.created)-Number(a.created));
    assert.equal(first.created, true);
    assert.deepEqual(duplicate, { id: first.id, created: false });

    const [storedCount] = await db
      .select({ value: count() })
      .from(portalLifecycleObservationsTable)
      .where(
        and(
          eq(portalLifecycleObservationsTable.submissionId, submission.id),
          eq(
            portalLifecycleObservationsTable.observationHash,
            normalized.observationHash,
          ),
        ),
      );
    assert.equal(storedCount?.value, 1);

    const wrongApplication = normalizePortalLifecycleObservation({
      ...normalized,
      applicationId: applications[1]!.id,
      result: { status: "Under Review" },
    });
    await assert.rejects(
      recordPortalLifecycleObservation(wrongApplication, lease), /observation_mismatch/);
    await assert.rejects(
      db.insert(portalLifecycleObservationsTable).values({
        submissionId: submission.id, applicationId: applications[1]!.id, adapterKey: wrongApplication.adapterKey,
        observationHash: wrongApplication.observationHash, rawStatus: wrongApplication.rawStatus,
        signal: wrongApplication.signal, disposition: wrongApplication.disposition,
        identityVerified: false, missingDocuments: [], evidence: wrongApplication.evidence, observedAt: new Date(),
      }).execute(),
      (error: unknown) => {
        if (!error || typeof error !== "object") return false;
        const candidate = error as {
          code?: string;
          cause?: { code?: string };
        };
        return candidate.code === "23503" || candidate.cause?.code === "23503";
      },
    );
    const sync = {
      lease, submissionId: submission.id, applicationId: normalized.applicationId,
      observationId: first.id, observationHash: normalized.observationHash,
      verifiedApplicationNumber: normalized.verifiedApplicationNumber!,
    };
    assert.equal(await syncVerifiedPortalApplicationNumber({
      ...sync, verifiedApplicationNumber: { ...sync.verifiedApplicationNumber, value: "DIFFERENT" },
    }), "invalid");
    assert.equal(await syncVerifiedPortalApplicationNumber({ ...sync, observationHash: "9".repeat(64) }), "invalid");
    const rejectStale = async () => {
      await assert.rejects(recordPortalLifecycleObservation(normalized, lease), /LEASE_LOST/);
      await assert.rejects(syncVerifiedPortalApplicationNumber(sync), /LEASE_LOST/);
    };
    const ps = eq(portalSubmissionsTable.id, submission.id);
    await db.update(portalSubmissionsTable).set({ statusCheckLockedBy: "moved" }).where(ps);
    await rejectStale();
    await db.update(portalSubmissionsTable).set({ statusCheckLockedBy: "test-worker", statusCheckLockedAt: new Date(0) }).where(ps);
    await rejectStale();
    await db.update(portalSubmissionsTable).set({ statusCheckLockedAt: new Date(), externalRef: "different" }).where(ps);
    await rejectStale();
    await db.update(portalSubmissionsTable).set({ externalRef: submission.externalRef }).where(ps);
    await db.update(branchesTable).set({ archivedAt: new Date() }).where(eq(branchesTable.id, office.id));
    await rejectStale();
    await db.update(branchesTable).set({ archivedAt: null }).where(eq(branchesTable.id, office.id));
    const [other] = await db.insert(branchesTable).values({ name: `Moved ${Date.now()}` }).returning();
    const app = eq(applicationsTable.id, normalized.applicationId);
    await db.update(applicationsTable).set({ branchId: null }).where(app);
    await rejectStale();
    await db.update(applicationsTable).set({ branchId: other.id }).where(app);
    await rejectStale();
    await db.update(studentsTable).set({ branchId: other.id }).where(eq(studentsTable.id, student.id));
    await rejectStale();
    await db.update(studentsTable).set({ branchId: office.id }).where(eq(studentsTable.id, student.id));
    await db.update(applicationsTable).set({ branchId: office.id }).where(app);
    await db.delete(branchesTable).where(eq(branchesTable.id, other.id));
    assert.equal(await syncVerifiedPortalApplicationNumber(sync), "set");
    assert.equal(await syncVerifiedPortalApplicationNumber(sync), "unchanged");

    const [parent] = await db.insert(agentsTable).values({ firstName: "Parent", lastName: "Fixture" }).returning();
    const [partner] = await db.insert(agentsTable).values({
      firstName: "Partner", lastName: "Fixture", parentAgentId: parent.id,
    }).returning();
    await db.insert(agentBranchesTable).values([parent, partner].map(({id}) => ({agentId: id, branchId: office.id})));
    await db.update(applicationsTable).set({agentId: partner.id}).where(app);
    await rejectStale();
    await db.update(studentsTable).set({agentId: partner.id}).where(eq(studentsTable.id, student.id));
    await rejectStale();
    const current = await capturePortalStatusLease(lease);
    assert.deepEqual(await recordPortalLifecycleObservation(normalized, current), duplicate);
    await db.delete(agentBranchesTable).where(eq(agentBranchesTable.agentId, parent.id));
    await assert.rejects(recordPortalLifecycleObservation(normalized, current), /LEASE_LOST/);
    await db.delete(agentsTable).where(eq(agentsTable.id, partner.id));
    await db.delete(agentsTable).where(eq(agentsTable.id, parent.id));
  } finally {
    await db.delete(studentsTable).where(eq(studentsTable.id, student.id));
    await db.delete(branchesTable).where(eq(branchesTable.id, office.id));
  }
});
