import test from "node:test";
import assert from "node:assert/strict";
import { resolveVisaPortalActor } from "../src/lib/visaPreparation/portalIdentity";
import {
  activateVisaCase,
  visaCaseAccess,
  consentVisaCase,
  submitVisaCase,
} from "../src/lib/visaPreparation/workflow";
import { workflowFixture } from "./visa-workflow-fixture";
import { VISA_TEST_NOTICE } from "@workspace/api-zod";

const now = "2026-11-29T12:00:00.000Z";
function fixture() {
  const { state, catalog, application } = workflowFixture();
  application.recordBinding = {
    applicationId: 6,
    studentId: 11,
    finalDocumentId: 3,
    finalDocumentHash: "a".repeat(64),
    confirmedBy: 1,
    confirmedAt: now,
  };
  const item = activateVisaCase(
    state,
    catalog,
    application,
    { id: 1, role: "admin", synthetic: false },
    now,
    true,
  );
  return { item, catalog };
}
function database(user: any, record: any, owner: any = null, visible = true) {
  const calls: string[] = [];
  return {
    calls,
    query: async (sql: string) => {
      calls.push(sql);
      if (sql.includes("FROM users")) return { rows: user ? [user] : [] };
      if (sql.includes("FROM applications"))
        return { rows: record ? [record] : [] };
      if (sql.includes('parent_agent_id AS "parentAgentId"'))
        return { rows: owner ? [owner] : [] };
      return { rows: [], rowCount: visible ? 1 : 0 };
    },
  } as any;
}
test("normal synthetic student account owns its bound case without changing frozen actor IDs", async () => {
  const { item, catalog } = fixture();
  const original = item.application.studentActorId;
  const db = database(
    { id: 42, role: "student" },
    { userId: 42, agentId: null, studentAgentId: null },
  );
  const who = await resolveVisaPortalActor(db, item, {
    id: 42,
    role: "student",
    synthetic: true,
  });
  assert.doesNotThrow(() => visaCaseAccess(item, who, "read"));
  consentVisaCase(catalog, item, who, VISA_TEST_NOTICE, now);
  submitVisaCase(catalog, item, who, now);
  assert.equal(item.consent?.actorId, 42);
  assert.equal(item.submission?.actorId, 42);
  assert.equal(item.application.studentActorId, original);
  assert.throws(
    () =>
      consentVisaCase(
        catalog,
        item,
        {
          id: original,
          role: "student",
          synthetic: true,
          simulation: true,
          recordAccess: {
            applicationId: 6,
            studentId: 11,
            student: true,
            agency: false,
          },
        },
        VISA_TEST_NOTICE,
        now,
      ),
    /forbidden/,
  );
  assert.equal(
    db.calls.every((sql: string) => sql.includes("FOR SHARE")),
    true,
  );
});
test("numeric fixture IDs and forged membership never authorize a bound record", async () => {
  const { item } = fixture();
  assert.throws(
    () =>
      visaCaseAccess(
        item,
        {
          id: item.application.studentActorId,
          role: "student",
          synthetic: true,
        },
        "read",
      ),
    /forbidden/,
  );
  for (const [user, record] of [
    [null, { userId: 42 }],
    [{ id: 42, role: "student" }, null],
    [{ id: 42, role: "student" }, { userId: 43 }],
    [{ id: 42, role: "agent" }, { userId: 42 }],
  ]) {
    const who = await resolveVisaPortalActor(database(user, record), item, {
      id: 42,
      role: "student",
      synthetic: true,
      recordAccess: {
        applicationId: 6,
        studentId: 11,
        student: true,
        agency: true,
      },
    });
    assert.throws(() => visaCaseAccess(item, who, "read"), /forbidden/);
  }
  const live = await resolveVisaPortalActor(database(null, null), item, {
    id: 42,
    role: "student",
    synthetic: false,
  });
  assert.throws(() => visaCaseAccess(item, live, "read"), /forbidden/);
});
test("agency can upload/read only within live relationship and never consents or submits", async () => {
  for (const role of ["agent", "sub_agent", "agent_staff"]) {
    const { item } = fixture();
    item.application.recordBinding!.agentId = 9;
    const user = {
      id: 44,
      role,
      managingAgentId: 9,
      permissions: ["applications", "documents"],
    };
    const record = { userId: 42, agentId: 9, studentAgentId: 9 };
    const who = await resolveVisaPortalActor(
      database(user, record, {
        id: 9,
        parentAgentId: role === "sub_agent" ? 8 : null,
      }),
      item,
      { id: 44, role, synthetic: true },
    );
    assert.doesNotThrow(() => visaCaseAccess(item, who, "document"));
    for (const operation of ["consent", "submit"] as const)
      assert.throws(() => visaCaseAccess(item, who, operation), /forbidden/);
    const revoked = await resolveVisaPortalActor(
      database(user, record, { id: 9, parentAgentId: null }, false),
      item,
      who,
    );
    assert.throws(() => visaCaseAccess(item, revoked, "read"), /forbidden/);
  }
});
test("staff requires applications permission; conflicting agency owners and unrelated agencies fail closed", async () => {
  const { item } = fixture();
  item.application.recordBinding!.agentId = 9;
  for (const [permissions, studentAgentId, visible] of [
    [[], 9, true],
    [["applications"], 10, true],
    [["applications"], 9, false],
  ] as const) {
    const who = await resolveVisaPortalActor(
      database(
        { id: 44, role: "agent_staff", permissions, managingAgentId: 9 },
        { userId: 42, agentId: 9, studentAgentId },
        { id: 9, parentAgentId: null },
        visible,
      ),
      item,
      { id: 44, role: "agent_staff", synthetic: true },
    );
    assert.throws(() => visaCaseAccess(item, who, "read"), /forbidden/);
  }
});

test("student self ownership survives agency unlink and transfer; historical grants do not", async () => {
  const { item } = fixture();
  item.application.recordBinding!.agentId = 9;
  const original = JSON.stringify(item);
  for (const [agentId, studentAgentId] of [[9, null], [null, null], [10, 10], [10, 9]]) {
    const record = { userId: 42, agentId, studentAgentId };
    const owner = await resolveVisaPortalActor(database({ id: 42, role: "student" }, record), item,
      { id: 42, role: "student", synthetic: true });
    for (const operation of ["read", "document", "report", "consent", "submit"] as const)
      assert.doesNotThrow(() => visaCaseAccess(item, owner, operation));
    const oldAgent = await resolveVisaPortalActor(
      database({ id: 44, role: "agent" }, record, { id: 9, parentAgentId: null }, false), item,
      { id: 44, role: "agent", synthetic: true });
    assert.throws(() => visaCaseAccess(item, oldAgent, "report"), /forbidden/);
    const stranger = await resolveVisaPortalActor(database({ id: 43, role: "student" }, record), item,
      { id: 43, role: "student", synthetic: true });
    assert.throws(() => visaCaseAccess(item, stranger, "read"), /forbidden/);
  }
  assert.equal(JSON.stringify(item), original, "authorization cannot rewrite frozen evidence/consent");
});

test("current consistent agency relationship replaces historical agency authority", async () => {
  const { item } = fixture();
  item.application.recordBinding!.agentId = 9;
  const who = await resolveVisaPortalActor(
    database({ id: 55, role: "agent" }, { userId: 42, agentId: 10, studentAgentId: 10 }, { id: 10, parentAgentId: null }),
    item, { id: 55, role: "agent", synthetic: true });
  assert.doesNotThrow(() => visaCaseAccess(item, who, "document"));
  assert.throws(() => visaCaseAccess(item, who, "consent"), /forbidden/);
  assert.throws(() => visaCaseAccess(item, who, "submit"), /forbidden/);
});

test("a bound visa case requires an explicit document grant in addition to agency visibility", () => {
  const { item } = fixture();
  const recordAccess = { applicationId: 6, studentId: 11, student: false, agency: true };
  for (const role of ["agent", "agent_staff", "sub_agent"]) {
    const actor = { id: 44, role, synthetic: true, recordAccess };
    assert.doesNotThrow(() => visaCaseAccess(item, actor, "read"));
    for (const agencyDocuments of [undefined, false]) {
      assert.throws(() => visaCaseAccess(item, {
        ...actor, recordAccess: { ...recordAccess, agencyDocuments },
      }, "document"), /forbidden/);
    }
    const granted = { ...actor, recordAccess: { ...recordAccess, agencyDocuments: true } };
    assert.doesNotThrow(() => visaCaseAccess(item, granted, "document"));
    assert.throws(() => visaCaseAccess(item, { ...granted, id: 0 }, "document"), /forbidden/);
    assert.throws(() => visaCaseAccess(item, {
      ...granted, recordAccess: { ...granted.recordAccess, studentId: 12 },
    }, "document"), /forbidden/);
  }
});
